"""CLI скраперов (PLAN.md §5.1).

    python run_scraper.py --provider lenta|vkusvill [--limit-queries N] [--dry-run]

--limit-queries N  — только первые N запросов (для отладки);
--dry-run          — не писать в базу, вывести примеры распарсенных товаров.

Сводка в конце: сколько запросов сделано, сколько товаров записано, покрытие матчем.
"""

from __future__ import annotations

import argparse
import sys

from common import config


def main() -> int:
    parser = argparse.ArgumentParser(description="Скраперы цен: Лента / ВкусВилл")
    parser.add_argument("--provider", required=True, choices=["lenta", "vkusvill"])
    parser.add_argument("--limit-queries", type=int, default=None, help="только первые N запросов")
    parser.add_argument("--dry-run", action="store_true", help="не писать в базу")
    args = parser.parse_args()

    config.log(f"запуск: provider={args.provider} limit_queries={args.limit_queries} dry_run={args.dry_run}")

    if args.provider == "lenta":
        from providers import lenta

        lenta.run(args.limit_queries, args.dry_run)
    else:
        from providers import vkusvill

        vkusvill.run(args.limit_queries, args.dry_run)

    return 0


if __name__ == "__main__":
    sys.exit(main())
