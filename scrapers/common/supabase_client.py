"""Минимальный REST-клиент Supabase для скраперов (service key, PLAN.md §5.1).

- httpx.Client с таймаутом 30 с;
- ретраи на 5xx/сетевые ошибки (3 попытки, экспоненциальная пауза);
- при 429/503 — пауза по Retry-After (или 60 с);
- upsert пачками до config.BATCH строк.
"""

from __future__ import annotations

import json
import time

import httpx

from . import config
from .ratelimit import wait_retry_after


class SupabaseClient:
    def __init__(self, base_url: str | None = None, service_key: str | None = None):
        url, key = base_url or config.SUPABASE_URL, service_key or config.SUPABASE_SERVICE_KEY
        if not url or not key:
            raise RuntimeError("SUPABASE_URL / SUPABASE_SERVICE_KEY не заданы (см. common/config.py)")
        self.base_url = url.rstrip("/")
        self.headers = {
            "apikey": key,
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
        }
        self._http = httpx.Client(timeout=30.0)

    def close(self) -> None:
        self._http.close()

    # --- низкий уровень ---------------------------------------------------

    def request(
        self,
        method: str,
        path: str,
        *,
        body=None,
        prefer: str | None = None,
        params: dict | None = None,
    ) -> list | dict:
        url = f"{self.base_url}/rest/v1/{path}"
        headers = dict(self.headers)
        if prefer:
            headers["Prefer"] = prefer
        data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None

        last_err: Exception | None = None
        for attempt in range(1, config.DEFAULT_RETRIES + 1):
            try:
                resp = self._http.request(method, url, headers=headers, content=data, params=params)
            except (httpx.TimeoutException, httpx.TransportError) as e:
                last_err = e
                config.log(f"попытка {attempt}: сетевая ошибка {e!r}, повтор через {2 ** attempt} с")
                time.sleep(2**attempt)
                continue

            if resp.status_code in (429, 503):
                wait_s = wait_retry_after(resp.status_code, resp.headers.get("Retry-After"))
                config.log(f"попытка {attempt}: HTTP {resp.status_code}, ждём {wait_s:.0f} с")
                time.sleep(wait_s)
                continue
            if resp.status_code >= 500:
                last_err = RuntimeError(f"HTTP {resp.status_code}: {resp.text[:300]}")
                config.log(f"попытка {attempt}: HTTP {resp.status_code}, повтор через {2 ** attempt} с")
                time.sleep(2**attempt)
                continue
            if resp.status_code >= 400:
                raise RuntimeError(f"HTTP {resp.status_code} {method} {path}: {resp.text[:500]}")
            payload = resp.text
            return json.loads(payload) if payload else []

        raise RuntimeError(f"{method} {path}: не удалось после {config.DEFAULT_RETRIES} попыток") from last_err

    # --- высокоуровневые операции ----------------------------------------

    def select(
        self,
        table: str,
        columns: str = "*",
        filters: dict[str, str] | None = None,
        order: str | None = None,
    ) -> list:
        """Выборка; filters вида {"slug": "eq.lenta"}. Автопагинация по config.BATCH."""
        rows: list = []
        offset = 0
        while True:
            # limit обязателен: PostgREST по умолчанию отдаёт до 1000 строк,
            # и без явного limit страницы с шагом BATCH будут перекрываться
            query = f"{table}?select={columns}&limit={config.BATCH}&offset={offset}"
            for col, cond in (filters or {}).items():
                query += f"&{col}={cond}"
            if order:
                query += f"&order={order}"
            chunk = self.request("GET", query)
            if not chunk:
                break
            rows.extend(chunk)
            if len(chunk) < config.BATCH:
                break
            offset += config.BATCH
        return rows

    def upsert(self, table: str, rows: list[dict], on_conflict: str) -> None:
        for i in range(0, len(rows), config.BATCH):
            chunk = rows[i : i + config.BATCH]
            self.request(
                "POST",
                f"{table}?on_conflict={on_conflict}",
                body=chunk,
                # merge-differences hosted PostgREST этого проекта не поддерживает
                # (игнорируется → 409 на конфликте); merge-duplicates обновляет все
                # колонки — провайдеры всегда шлют полные строки товаров.
                prefer="resolution=merge-duplicates,return=minimal",
            )

    def update(self, table: str, filters: dict[str, str], body: dict) -> None:
        query = f"{table}?" + "&".join(f"{col}={cond}" for col, cond in filters.items())
        self.request("PATCH", query, body=body, prefer="return=minimal")

    def delete(self, table: str, filters: dict[str, str]) -> None:
        query = f"{table}?" + "&".join(f"{col}={cond}" for col, cond in filters.items())
        self.request("DELETE", query, prefer="return=minimal")
