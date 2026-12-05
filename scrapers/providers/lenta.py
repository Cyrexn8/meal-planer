"""Провайдер Лента (PLAN.md §5.2).

Официальный открытый REST API без авторизации. Эндпоинты и параметры сверены
с официальной документацией https://lenta.com/llms.txt (расхождение с ранним ТЗ:
в GET /v1/stores город лежит в поле `cityName`, а не `city` — комментарий ниже).

Особенности, учтённые по ТЗ:
- цены в копейках (prices.price / priceRegular) — делим на 100;
- вес: weight.package — строка вида "900г"/"1000мл"/"10шт" (net/gross — числа,
  у части товаров net=0), парсим строку, fallback на gross;
- наличие: count > 0 → available (isWeight — весовой товар, помечаем комментарием);
- URL товара: https://lenta.com/product/{slug}; фото cdn.api.lenta.com (pathPreview).
"""

from __future__ import annotations

import json
import re
import time
from datetime import datetime, timezone
from typing import Any

import httpx

from common import config
from common.ratelimit import TokenBucket, wait_retry_after
from common.supabase_client import SupabaseClient

BASE_URL = "https://integration.api.lenta.com"
CHANNEL = "lo"  # доставка (§5.2); cc — самовывоз
RETAIL_BRAND = "lo"
SEARCH_LIMIT = 20
# Для канала доставки `lo` каталог работает по ID ХАБА (см. /v1/stores/nearest/hub),
# а не по ID ТК из /v1/stores: с ТК-id поиск отдаёт посторонний ассортимент
# («молоко» → растительные напитки и конфеты). Сверено с llms.txt и живым API.
GROCERY_SHOP_TYPES_EXCLUDE = {"ZO"}  # ZO — зоомагазин
ROSTOV_COORDS = (47.2357, 39.7015)  # центр Ростова-на-Дону

_RAW_LOGGED = 0  # первые 2–3 ответа логируем целиком (§5.2)


def _log_raw_response(payload: Any, where: str) -> None:
    global _RAW_LOGGED
    if _RAW_LOGGED < 3:
        config.log(f"[raw #{_RAW_LOGGED + 1} {where}] {json.dumps(payload, ensure_ascii=False)[:4000]}")
        _RAW_LOGGED += 1


class LentaApi:
    def __init__(self, bucket: TokenBucket | None = None):
        self.bucket = bucket or TokenBucket(config.LENTA_RPS, capacity=1)
        self._http = httpx.Client(timeout=30.0, headers={"Accept": "application/json"})

    def close(self) -> None:
        self._http.close()

    def get(self, path: str, params: dict[str, str]) -> Any:
        last_err: Exception | None = None
        for attempt in range(1, config.DEFAULT_RETRIES + 1):
            self.bucket.acquire()
            try:
                resp = self._http.get(f"{BASE_URL}{path}", params=params)
            except (httpx.TimeoutException, httpx.TransportError) as e:
                last_err = e
                config.log(f"lenta: попытка {attempt}: сетевая ошибка {e!r}")
                time.sleep(2**attempt)
                continue
            if resp.status_code in (429, 503):
                wait_s = wait_retry_after(resp.status_code, resp.headers.get("Retry-After"))
                config.log(f"lenta: HTTP {resp.status_code}, ждём {wait_s:.0f} с")
                time.sleep(wait_s)
                continue
            if resp.status_code >= 500:
                last_err = RuntimeError(f"HTTP {resp.status_code}: {resp.text[:200]}")
                time.sleep(2**attempt)
                continue
            if resp.status_code >= 400:
                raise RuntimeError(f"lenta {path} {params}: HTTP {resp.status_code}: {resp.text[:300]}")
            return resp.json()
        raise RuntimeError(f"lenta {path}: не удалось после {config.DEFAULT_RETRIES} попыток") from last_err

    def get_rostov_store(self) -> dict:
        """Хаб доставки Лента-Онлайн в Ростове-на-Дону (канал `lo`).

        Сверено с llms.txt и живым API: для `lo` в catalog-запросах нужен id хаба
        из /v1/stores/nearest/hub (поле `city` тут есть, в отличие от /v1/stores,
        где город — `cityName`). Хабы уже отсортированы по расстоянию.
        """
        data = self.get(
            "/v1/stores/nearest/hub",
            {"latitude": str(ROSTOV_COORDS[0]), "longitude": str(ROSTOV_COORDS[1]), "retailBrand": RETAIL_BRAND},
        )
        _log_raw_response({"hubs_total": len(data.get("hubs", []))}, "hub")
        hubs = data.get("hubs", [])
        candidates = [
            h
            for h in hubs
            if (h.get("city") or "").lower() == config.CITY.lower()
            and h.get("shopType") not in GROCERY_SHOP_TYPES_EXCLUDE
        ]
        if not candidates:
            raise RuntimeError(
                f"lenta: не найден продуктовый хаб доставки в {config.CITY} "
                f"(хабов в ответе: {len(hubs)})"
            )
        store = candidates[0]
        config.log(
            f"lenta: выбран хаб доставки id={store.get('id')} ({store.get('shopType')}) "
            f"{store.get('name')} {store.get('address')}, расстояние {store.get('distance')} м"
        )
        return store

    def search(self, store_id: str, query: str) -> list[dict]:
        params = {
            "stores": str(store_id),
            "channel": CHANNEL,
            "retailBrand": RETAIL_BRAND,
            "query": query,
            "limit": str(SEARCH_LIMIT),
            "offset": "0",
        }
        data = self.get("/catalog/v1/items", params)
        return data.get("items", []) or []


# Единицы обязательны: голое число без единицы в package — не вес
# (живой пример Ленты: package бывает с латиницей "0.97L" / "2.11L").
_WEIGHT_RE = re.compile(r"(\d+(?:[.,]\d+)?)\s*(кг|г|мл|л|l|kg)\b")
_PIECE_RE = re.compile(r"(\d+(?:[.,]\d+)?)\s*шт(?:[ук]?)\b")


def parse_weight(item: dict) -> tuple[float, str] | None:
    """(weight_g, unit) из weight.package строки; fallback weight.gross/net.

    Приоритет — весовые единицы (г/кг/мл/л, включая латинские L/kg); если их нет,
    но есть «шт» — штуки; иначе gross/net.
    """
    weight = item.get("weight") or {}
    package = (weight.get("package") or "").lower()

    for m in _WEIGHT_RE.finditer(package):
        val = float(m.group(1).replace(",", "."))
        unit = m.group(2)
        if unit in ("кг", "kg"):
            val, unit = val * 1000.0, "г"
        elif unit in ("л", "l"):
            val, unit = val * 1000.0, "мл"
        return (val, unit)

    m = _PIECE_RE.search(package)
    if m:
        return (float(m.group(1).replace(",", ".")), "шт")

    gross = weight.get("gross") or 0
    net = weight.get("net") or 0
    if isinstance(gross, (int, float)) and gross > 0:
        return float(gross), "г"
    if isinstance(net, (int, float)) and net > 0:
        return float(net), "г"
    return None


def parse_item(item: dict) -> dict | None:
    """Нормализация товара → строка таблицы products (мягкий парсинг §5.2)."""
    try:
        external_id = str(item.get("id") or "")
        name = (item.get("name") or "").strip()
        if not external_id or not name:
            return None

        prices = item.get("prices") or {}
        price_kop = prices.get("price")
        if not isinstance(price_kop, (int, float)) or price_kop <= 0:
            return None
        price = round(price_kop / 100.0, 2)  # копейки → рубли (§5.2!)

        price_reg_kop = prices.get("priceRegular")
        price_old = None
        if isinstance(price_reg_kop, (int, float)) and price_reg_kop > price_kop:
            price_old = round(price_reg_kop / 100.0, 2)

        parsed = parse_weight(item)
        weight_g, unit = (parsed if parsed else (None, "г"))

        images = item.get("images") or []
        image_url = None
        for img in images:
            image_url = img.get("pathPreview") or img.get("pathIcon") or image_url
            if img.get("pathPreview"):
                break

        count = item.get("count")
        available = True if not isinstance(count, (int, float)) else count > 0

        slug = item.get("slug") or ""
        return {
            "external_id": external_id,
            "name": name,
            "price": price,
            "price_old": price_old,
            "weight_g": weight_g,
            "unit": unit,
            "url": f"https://lenta.com/product/{slug}" if slug else None,
            "image_url": image_url,
            "available": available,
            # КБЖУ API Ленты в выдаче поиска не отдаёт — оставляем NULL, матчится по ingredients
            "raw": item,  # сырой ответ для отладки матчится потом (§4 products.raw)
        }
    except Exception as e:  # падение одного товара не должно ронять прогон (§5.2)
        config.log(f"lenta: parse_item error: {e}")
        return None


def run(limit_queries: int | None, dry_run: bool) -> None:
    config.require_supabase_config()
    supa = SupabaseClient()
    api = LentaApi()
    try:
        ingredients = supa.select("ingredients", "id,slug,name,queries,match_rules", order="slug.asc")
        if not ingredients:
            raise RuntimeError("в базе нет ingredients — сначала запустите scripts/seed.py (§5.1)")
        config.log(f"ингредиентов в базе: {len(ingredients)}")

        store = api.get_rostov_store()
        store_id = str(store.get("id"))

        pairs: list[tuple[dict, str]] = []
        for ing in ingredients:
            for q in ing.get("queries") or []:
                if isinstance(q, dict) and q.get("store") == "lenta" and (q.get("q") or "").strip():
                    pairs.append((ing, q["q"].strip()))
        if not pairs:
            raise RuntimeError("нет queries для lenta в ingredients — проверьте seed")
        if limit_queries:
            pairs = pairs[:limit_queries]
        config.log(f"запросов к API: {len(pairs)} (dry_run={dry_run})")

        products_by_ext: dict[str, dict] = {}
        seen_pairs: set[tuple[str, str]] = set()
        for i, (ing, query) in enumerate(pairs, 1):
            try:
                items = api.search(store_id, query)
            except RuntimeError as e:
                config.log(f"lenta: запрос '{query}' пропущен: {e}")
                continue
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

        config.log(f"уникальных товаров собрано: {len(products_by_ext)}")

        if dry_run:
            from matcher import preview_matches

            preview_matches(ingredients, list(products_by_ext.values()))
            return

        # запись: магазин → external_store_id, товары → products
        supa.update("stores", {"slug": "eq.lenta"}, {"external_store_id": store_id})
        store_rows = supa.select("stores", "id,slug", filters={"slug": "eq.lenta"})
        if not store_rows:
            raise RuntimeError("в таблице stores нет строки lenta — запустите scripts/seed.py")
        store_uuid = store_rows[0]["id"]

        scraped_at = datetime.now(timezone.utc).isoformat()
        product_rows = []
        for ext_id, row in products_by_ext.items():
            product_rows.append(
                {
                    "store_id": store_uuid,
                    "external_id": ext_id,
                    "scraped_at": scraped_at,  # обновляем каждый прогон
                    **row,
                }
            )
        supa.upsert("products", product_rows, "store_id,external_id")
        config.log(f"products: upsert {len(product_rows)} строк (store=lenta)")

        ext_to_id = {
            r["external_id"]: r["id"]
            for r in supa.select("products", "id,external_id", filters={"store_id": f"eq.{store_uuid}"})
        }

        import matcher

        matcher.run(supa, ingredients, list(products_by_ext.values()), ext_to_id, seen_pairs, product_ids=list(ext_to_id.values()))
    finally:
        api.close()
        supa.close()
