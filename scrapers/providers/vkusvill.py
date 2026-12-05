"""Провайдер ВкусВилл (официальный MCP-сервер, PLAN.md §5.3).

JSON-RPC 2.0 поверх HTTPS, без LLM:
  1. initialize (protocolVersion 2025-06-18) — сервер stateless, mcp-session-id
     НЕ выдаёт (проверено на живом сервере 2026-12); после initialize все запросы
     требуют заголовок MCP-Protocol-Version: 2025-06-18.
  2. tools/call vkusvill_products_search {q, page, limit, mode:'full'}.
     Живые ответы: price.current — уже в РУБЛЯХ (проверено: молоко 900мл = 100 ₽);
     weight {value, unit 'кг'|'г'|...}; наличие только для авторизованных →
     по ТЗ MVP available=true; КБЖУ — в properties «Пищевая и энергетическая
     ценность в 100 г» строкой «белки 3 г, жиры 2.5 г, углеводы 4.7 г; 53.3 ккал».
Лимиты: официально 55 запросов/мин → держим 50/мин, ≤2 параллельно (§5.3).
Каталог федеральный (привязка к Ростову — упрощение по ТЗ, не бороться).
"""

from __future__ import annotations

import html
import json
import re
import time
from datetime import datetime, timezone
from typing import Any

import httpx

from common import config
from common.ratelimit import TokenBucket, wait_retry_after
from common.supabase_client import SupabaseClient

BASE_URL = "https://mcp.vkusvill.ru/mcp"
PROTOCOL_VERSION = "2025-06-18"
SEARCH_LIMIT = 10  # схема tools/call ограничивает limit<=10 (в раннем ТЗ было 20 — не принято)
SEARCH_RPM = 50  # официально 55 → запас (§5.3)

_KBJU_RE = re.compile(
    r"белки\s*(\d+(?:[.,]\d+)?)\s*г\s*,\s*жиры\s*(\d+(?:[.,]\d+)?)\s*г\s*,"
    r"\s*углеводы\s*(\d+(?:[.,]\d+)?)\s*г\s*;\s*(\d+(?:[.,]\d+)?)\s*ккал"
)

_RAW_LOGGED = 0


def _log_raw_response(payload: Any, where: str) -> None:
    global _RAW_LOGGED
    if _RAW_LOGGED < 3:
        config.log(f"[raw #{_RAW_LOGGED + 1} vkusvill {where}] {json.dumps(payload, ensure_ascii=False)[:3000]}")
        _RAW_LOGGED += 1


class VkusvillMcp:
    """Минимальный MCP-клиент: initialize + tools/call. ≤2 параллельных, 50 req/min."""

    def __init__(self, bucket: TokenBucket | None = None):
        self.bucket = bucket or TokenBucket(SEARCH_RPM / 60.0, capacity=2)
        self._http = httpx.Client(timeout=30.0)
        self._session_id: str | None = None
        self._initialized = False

    def close(self) -> None:
        self._http.close()

    def _post(self, body: dict) -> httpx.Response:
        last_err: Exception | None = None
        for attempt in range(1, config.DEFAULT_RETRIES + 1):
            self.bucket.acquire()
            headers = {"Content-Type": "application/json", "Accept": "application/json"}
            if self._session_id:
                headers["mcp-session-id"] = self._session_id
            if self._initialized:
                headers["MCP-Protocol-Version"] = PROTOCOL_VERSION
            try:
                resp = self._http.post(BASE_URL, json=body, headers=headers)
            except (httpx.TimeoutException, httpx.TransportError) as e:
                last_err = e
                config.log(f"vkusvill: попытка {attempt}: сетевая ошибка {e!r}")
                time.sleep(2**attempt)
                continue
            if resp.status_code in (429, 503):
                wait_s = wait_retry_after(resp.status_code, resp.headers.get("Retry-After"))
                config.log(f"vkusvill: HTTP {resp.status_code}, ждём {wait_s:.0f} с")
                time.sleep(wait_s)
                continue
            if resp.status_code >= 500:
                last_err = RuntimeError(f"HTTP {resp.status_code}: {resp.text[:200]}")
                time.sleep(2**attempt)
                continue
            return resp  # 4xx отдаём вызывающему — RPC-ошибки разбираются там
        raise RuntimeError(f"vkusvill: не удалось после {config.DEFAULT_RETRIES} попыток") from last_err

    def initialize(self) -> None:
        resp = self._post(
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {},
                    "clientInfo": {"name": "meal-planner", "version": "0.1.0"},
                },
            }
        )
        if resp.status_code != 200:
            raise RuntimeError(f"vkusvill initialize: HTTP {resp.status_code}: {resp.text[:300]}")
        self._session_id = resp.headers.get("mcp-session-id")
        data = resp.json()
        if "error" in data:
            raise RuntimeError(f"vkusvill initialize: {data['error']}")
        self._initialized = True
        server = data.get("result", {}).get("serverInfo", {})
        config.log(
            f"vkusvill: initialize ok, server={server.get('name')} {server.get('version')}, "
            f"session_id={'есть' if self._session_id else 'нет (stateless)'}"
        )

    def call(self, name: str, arguments: dict, call_id: int) -> Any:
        resp = self._post(
            {
                "jsonrpc": "2.0",
                "id": call_id,
                "method": "tools/call",
                "params": {"name": name, "arguments": arguments},
            }
        )
        if resp.status_code != 200:
            raise RuntimeError(f"vkusvill {name}: HTTP {resp.status_code}: {resp.text[:300]}")
        data = resp.json()
        if "error" in data:
            raise RuntimeError(f"vkusvill {name}: rpc error {data['error']}")
        result = data.get("result", {})
        if result.get("isError"):
            raise RuntimeError(f"vkusvill {name}: tool error: {json.dumps(result)[:300]}")
        return result


def clean_name(name: str) -> str:
    """&nbsp;/HTML-сущности → пробелы, сжатие (живой пример: «900&nbsp;мл»)."""
    text = html.unescape(name or "")
    return re.sub(r"\s+", " ", text).strip()


def parse_weight(item: dict) -> tuple[float | None, str]:
    """weight {value: 0.9, unit: 'кг'} → (900, 'г'); единицы кг/г/л/мл/шт.

    Живой нюанс ВкусВилла: у весовых товаров weight=None, а верхнеуровневый
    unit='кг' — цена тогда за 1 кг, приравниваем к упаковке 1000 г.
    """
    w = item.get("weight") or {}
    value, unit = w.get("value"), (w.get("unit") or "").strip().lower()
    if isinstance(value, (int, float)) and value > 0:
        if unit == "кг":
            return value * 1000.0, "г"
        if unit == "г":
            return float(value), "г"
        if unit == "л":
            return value * 1000.0, "мл"
        if unit == "мл":
            return float(value), "мл"
        if unit == "шт":
            return float(value), "шт"
    if (item.get("unit") or "").strip().lower() == "кг":
        return 1000.0, "г"  # весовой товар: цена за кг
    return None, "г"


def parse_kbju(item: dict) -> tuple[float | None, float | None, float | None, float | None]:
    """КБЖУ на 100 г из properties; формат живых данных:
    «белки 3 г, жиры 2.5 г, углеводы 4.7 г; 53.3 ккал» (иногда с поставщиками/<br>)."""
    for prop in item.get("properties") or []:
        if "ценность" not in (prop.get("name") or "").lower():
            continue
        text = (prop.get("value") or "").lower().replace("<br>", " ")
        m = _KBJU_RE.search(text)
        if m:
            protein, fat, carbs, kcal = (float(x.replace(",", ".")) for x in m.groups())
            return round(kcal, 2), round(protein, 2), round(fat, 2), round(carbs, 2)
        return None, None, None, None
    return None, None, None, None


def parse_item(item: dict) -> dict | None:
    try:
        external_id = str(item.get("id") or "")
        name = clean_name(item.get("name") or "")
        if not external_id or not name:
            return None

        price_obj = item.get("price") or {}
        price = price_obj.get("current")
        if not isinstance(price, (int, float)) or price <= 0:
            return None  # рубли на живых данных, конвертация не нужна (§5.3 — проверено)
        old = price_obj.get("old")
        price_old = float(old) if isinstance(old, (int, float)) and old > price else None

        weight_g, unit = parse_weight(item)
        kcal, protein, fat, carbs = parse_kbju(item)

        images = item.get("images") or []
        image_url = None
        if images and isinstance(images[0], dict):
            image_url = images[0].get("small") or images[0].get("medium")

        cats = item.get("category") or []
        category = cats[0].get("name") if cats and isinstance(cats[0], dict) else None

        return {
            "external_id": external_id,
            "name": name,
            "category": category,
            "price": round(float(price), 2),
            "price_old": price_old,
            "weight_g": weight_g,
            "unit": unit,
            "url": item.get("url"),
            "image_url": image_url,
            "available": True,  # наличие только для авторизованных — упрощение по ТЗ §5.3
            "kcal": kcal,
            "protein": protein,
            "fat": fat,
            "carbs": carbs,
            "raw": item,
        }
    except Exception as e:
        config.log(f"vkusvill: parse_item error: {e}")
        return None


def run(limit_queries: int | None, dry_run: bool) -> None:
    config.require_supabase_config()
    supa = SupabaseClient()
    mcp = VkusvillMcp()
    try:
        mcp.initialize()

        ingredients = supa.select("ingredients", "id,slug,name,queries,match_rules", order="slug.asc")
        if not ingredients:
            raise RuntimeError("в базе нет ingredients — сначала запустите scripts/seed.py")
        config.log(f"ингредиентов в базе: {len(ingredients)}")

        pairs: list[tuple[dict, str]] = []
        for ing in ingredients:
            for q in ing.get("queries") or []:
                if isinstance(q, dict) and q.get("store") == "vkusvill" and (q.get("q") or "").strip():
                    pairs.append((ing, q["q"].strip()))
        if limit_queries:
            pairs = pairs[:limit_queries]
        config.log(f"запросов к API: {len(pairs)} (dry_run={dry_run})")

        products_by_ext: dict[str, dict] = {}
        seen_pairs: set[tuple[str, str]] = set()
        for i, (ing, query) in enumerate(pairs, 1):
            try:
                result = mcp.call(
                    "vkusvill_products_search",
                    {"q": query, "page": 1, "limit": SEARCH_LIMIT, "mode": "full"},
                    call_id=100 + i,
                )
            except RuntimeError as e:
                config.log(f"vkusvill: запрос '{query}' пропущен: {e}")
                continue
            text = ""
            for chunk in result.get("content") or []:
                if chunk.get("type") == "text":
                    text = chunk.get("text") or ""
                    break
            try:
                data = json.loads(text)
                items = (data.get("data") or {}).get("items") or []
            except (json.JSONDecodeError, AttributeError):
                config.log(f"vkusvill: не распарсил ответ для '{query}'")
                items = []
            if i <= 2:
                _log_raw_response({"q": query, "items": len(items)}, "search")

            added = 0
            for item in items:
                row = parse_item(item)
                if not row:
                    continue
                if row["external_id"] not in products_by_ext:
                    products_by_ext[row["external_id"]] = row
                    added += 1
                seen_pairs.add((ing["slug"], row["external_id"]))
            config.log(f"[{i}/{len(pairs)}] '{query}' ({ing['slug']}): товаров {len(items)}, новых {added}")

        with_kbju = sum(1 for r in products_by_ext.values() if r.get("kcal") is not None)
        config.log(
            f"уникальных товаров собрано: {len(products_by_ext)}, из них с КБЖУ: {with_kbju}"
        )

        if dry_run:
            from matcher import preview_matches

            preview_matches(ingredients, list(products_by_ext.values()))
            return

        store_rows = supa.select("stores", "id", filters={"slug": "eq.vkusvill"})
        if not store_rows:
            raise RuntimeError("в таблице stores нет строки vkusvill — запустите scripts/seed.py")
        store_uuid = store_rows[0]["id"]

        scraped_at = datetime.now(timezone.utc).isoformat()
        product_rows = []
        for ext_id, row in products_by_ext.items():
            product_rows.append(
                {
                    "store_id": store_uuid,
                    "external_id": ext_id,
                    "scraped_at": scraped_at,
                    **row,
                }
            )
        supa.upsert("products", product_rows, "store_id,external_id")
        config.log(f"products: upsert {len(product_rows)} строк (store=vkusvill)")

        ext_to_id = {
            r["external_id"]: r["id"]
            for r in supa.select("products", "id,external_id", filters={"store_id": f"eq.{store_uuid}"})
        }

        import matcher

        matcher.run(supa, ingredients, list(products_by_ext.values()), ext_to_id, seen_pairs, product_ids=list(ext_to_id.values()))
    finally:
        mcp.close()
        supa.close()
