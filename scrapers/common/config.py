"""Общая конфигурация скраперов (PLAN.md §5.1).

Ключи читаются из окружения SUPABASE_URL / SUPABASE_SERVICE_KEY;
если их нет — из файла scrapers/.env (формат KEY=VALUE, в .gitignore).
Никогда не выводим значения ключей в лог.
"""

from __future__ import annotations

import os
import sys
from datetime import datetime
from pathlib import Path

SCRAPERS_DIR = Path(__file__).resolve().parent.parent
ENV_FILE = SCRAPERS_DIR / ".env"

CITY = "Ростов-на-Дону"
BATCH = 200  # строк на upsert-запрос (§5.1)

# Rate limits (§5.1)
LENTA_RPS = 2.0          # Лента: 2 запроса/сек
VKUSVILL_RPM = 50        # ВкусВилл: жёстко 50 запросов/мин (официально 55)
VKUSVILL_MAX_PARALLEL = 2
DEFAULT_RETRIES = 3
RETRY_BACKOFF_BASE = 2.0  # экспоненциальная пауза: base**attempt секунд
RETRY_AFTER_FALLBACK = 60  # нет заголовка Retry-After → ждать 60 с

INGREDIENT_MIN_QUERIES_WARN = 1


def _parse_env_file(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if not path.exists():
        return out
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        out[key.strip()] = value.strip()
    return out


def _load() -> tuple[str, str]:
    file_env = _parse_env_file(ENV_FILE)
    url = os.environ.get("SUPABASE_URL") or file_env.get("SUPABASE_URL", "")
    key = os.environ.get("SUPABASE_SERVICE_KEY") or file_env.get("SUPABASE_SERVICE_KEY", "")
    return url.rstrip("/"), key


SUPABASE_URL, SUPABASE_SERVICE_KEY = _load()


def require_supabase_config() -> tuple[str, str]:
    if not SUPABASE_URL or not SUPABASE_SERVICE_KEY:
        print(
            "ERROR: не заданы SUPABASE_URL / SUPABASE_SERVICE_KEY "
            "(переменные окружения или scrapers/.env)",
            file=sys.stderr,
        )
        raise SystemExit(2)
    return SUPABASE_URL, SUPABASE_SERVICE_KEY


def log(msg: str) -> None:
    print(f"{datetime.now().isoformat(timespec='seconds')} {msg}", flush=True)
