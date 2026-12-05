"""Загрузка seed-данных в Supabase (PLAN.md §6.3, §10 фаза 2).

Идемпотентно по slug: ингредиенты и рецепты — upsert по slug,
recipe_ingredients — delete+insert по recipe_id. Стор (lenta/vkusvill) — upsert по slug.

Ключи из окружения (не в коде!):
    SUPABASE_URL          — Project URL (https://xxxx.supabase.co)
    SUPABASE_SERVICE_KEY  — service_role key (секрет; RLS не действует)

Запуск: python seed.py   (перед этим — validate_seed.py, без сети он не нужен, но полезен)
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from compute_recipe_kbju import compute_recipe_kbju, load_seed

# Папка фото блюд (PLAN5.md §Б.1): файлы кладёт кураторская сессия.
# Есть файл frontend/public/recipes/<slug>.jpg → в БД пишется '/recipes/<slug>.jpg'.
PUBLIC_RECIPES_DIR = Path(__file__).resolve().parent.parent / "frontend" / "public" / "recipes"

BATCH = 200  # строк на запрос (совет из §5.1)
STORES = [
    {"slug": "lenta", "name": "Лента", "city": "Ростов-на-Дону", "is_active": True},
    {"slug": "vkusvill", "name": "ВкусВилл", "city": "Ростов-на-Дону", "is_active": True},
]


def log(msg: str) -> None:
    print(f"{datetime.now().isoformat(timespec='seconds')} {msg}")


def rest_request(
    base_url: str, service_key: str, method: str, path: str, body=None, prefer: str | None = None
) -> list | dict:
    """Один REST-запрос к Supabase PostgREST."""
    url = f"{base_url}/rest/v1/{path}"
    headers = {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
    }
    if prefer:
        headers["Prefer"] = prefer
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    last_exc: Exception | None = None
    for attempt in range(1, 4):  # 3 попытки, экспоненциальная пауза (§5.1)
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                payload = resp.read().decode("utf-8")
                return json.loads(payload) if payload else []
        except urllib.error.HTTPError as e:
            raise RuntimeError(f"Supabase {method} {path}: HTTP {e.code} {e.read().decode('utf-8', 'replace')}") from e
        except (urllib.error.URLError, TimeoutError) as e:
            last_exc = e
            log(f"попытка {attempt}: сетевая ошибка, повтор через {2 ** attempt} с ({e})")
            import time

            time.sleep(2**attempt)
    raise RuntimeError(f"Supabase {method} {path}: сеть недоступна после 3 попыток") from last_exc


def chunked(seq: list, size: int):
    for i in range(0, len(seq), size):
        yield seq[i : i + size]


def upsert(table: str, rows: list[dict], on_conflict: str, base_url: str, key: str) -> None:
    for chunk in chunked(rows, BATCH):
        rest_request(
            base_url,
            key,
            "POST",
            f"{table}?on_conflict={on_conflict}",
            body=chunk,
            # Расхождение с ранним ТЗ (§5.1: merge-differences): hosted PostgREST этого
            # проекта merge-differences игнорирует (тихий голый INSERT → 409).
            # merge-duplicates обновляет все колонки — мы всегда шлём полные строки.
            prefer="resolution=merge-duplicates,return=minimal",
        )


def select_ids(table: str, columns: str, base_url: str, key: str) -> dict[str, str]:
    """slug → id (таблицы ingredients/recipes; обе имеют колонку slug)."""
    out: dict[str, str] = {}
    offset = 0
    while True:
        url = f"{table}?select={columns}&offset={offset}"
        rows = rest_request(base_url, key, "GET", url)
        if not rows:
            break
        for row in rows:
            out[row["slug"]] = row["id"]
        if len(rows) < BATCH:
            break
        offset += BATCH
    return out


def main() -> int:
    base_url = os.environ.get("SUPABASE_URL", "").rstrip("/")
    service_key = os.environ.get("SUPABASE_SERVICE_KEY", "")
    if not base_url or not service_key:
        print("ERROR: задайте SUPABASE_URL и SUPABASE_SERVICE_KEY (окружение или scrapers/.env-стиль)")
        return 2

    ingredients_by_slug, recipes = load_seed()
    log(f"seed: ингредиентов {len(ingredients_by_slug)}, рецептов {len(recipes)}")

    # 1. stores
    upsert("stores", STORES, "slug", base_url, service_key)
    log("stores: upsert ok")

    # 2. ingredients (КБЖУ и правила как в seed)
    ing_rows = []
    for ing in ingredients_by_slug.values():
        ing_rows.append(
            {
                "slug": ing["slug"],
                "name": ing["name"],
                "category": ing["category"],
                "kcal": ing["per100"]["kcal"],
                "protein": ing["per100"]["protein"],
                "fat": ing["per100"]["fat"],
                "carbs": ing["per100"]["carbs"],
                "queries": ing.get("queries", []),
                "match_rules": ing.get("match_rules", {}),
            }
        )
    upsert("ingredients", ing_rows, "slug", base_url, service_key)
    log(f"ingredients: upsert {len(ing_rows)} строк")

    # 3. recipes (КБЖУ считает compute_recipe_kbju.py) + recipe_ingredients (delete+insert).
    # image_url: колонка есть в БД после миграции 007; ключ пишется ВСЕМ строкам
    # (с фото — путь, без — null): PostgREST требует одинаковый набор ключей в массиве upsert.
    recipe_rows = []
    ri_by_slug: dict[str, list[dict]] = {}
    photos_found = 0
    for recipe in recipes:
        kbju = compute_recipe_kbju(recipe, ingredients_by_slug)
        photo_path = PUBLIC_RECIPES_DIR / f"{recipe['slug']}.jpg"
        has_photo = photo_path.is_file()
        if has_photo:
            photos_found += 1
        row = {
            "slug": recipe["slug"],
            "title": recipe["title"],
            "meal_types": recipe["meal_types"],
            "equipment": recipe.get("equipment", []),
            "servings": recipe["servings"],
            "minutes": recipe.get("minutes"),
            "kcal": kbju["kcal"],
            "protein": kbju["protein"],
            "fat": kbju["fat"],
            "carbs": kbju["carbs"],
            "steps": recipe["steps"],
            "is_public": True,
            "image_url": f"/recipes/{recipe['slug']}.jpg" if has_photo else None,
        }
        recipe_rows.append(row)
        ri_by_slug[recipe["slug"]] = recipe["ingredients"]
    if photos_found > 0:
        log(
            f"photos: найдено файлов {photos_found}/{len(recipes)} — image_url проставлен только им"
        )
    else:
        log("photos: файлов нет — все рецепты идут с image_url = null (эмодзи-фолбэк)")
    upsert("recipes", recipe_rows, "slug", base_url, service_key)
    log(f"recipes: upsert {len(recipe_rows)} строк")

    # Sanity долей тегов инвентаря (PLAN4.md §4): ожидаем единицы-десятки oven,
    # stove у большинства горячих; oven=0 и blender=0 одновременно — тегирование сломано
    dist: dict[str, int] = {"stove": 0, "oven": 0, "blender": 0, "пусто": 0}
    for r in recipes:
        tags = set(r.get("equipment") or [])
        if not tags:
            dist["пусто"] += 1
        else:
            for t in ("stove", "oven", "blender"):
                if t in tags:
                    dist[t] += 1
    log(
        "Санity тегов инвентаря: "
        + ", ".join(f"{k}={v}" for k, v in dist.items())
    )
    if dist["oven"] == 0 and dist["blender"] == 0:
        log("WARNING: oven=0 и blender=0 — тегирование подозрительно")

    recipe_ids = select_ids("recipes", "id,slug", base_url, service_key)
    ingredient_ids = select_ids("ingredients", "id,slug", base_url, service_key)

    missing_ingredients: set[str] = set()
    for rslug, items in ri_by_slug.items():
        recipe_id = recipe_ids.get(rslug)
        if not recipe_id:
            log(f"WARNING: рецепт {rslug} не найден в базе после upsert — пропущен")
            continue
        rest_request(
            base_url, service_key, "DELETE", f"recipe_ingredients?recipe_id=eq.{recipe_id}"
        )
        rows = []
        for item in items:
            ing_id = ingredient_ids.get(item["slug"])
            if not ing_id:
                missing_ingredients.add(item["slug"])
                continue
            rows.append({"recipe_id": recipe_id, "ingredient_id": ing_id, "amount_g": item["amount_g"]})
        upsert("recipe_ingredients", rows, "recipe_id,ingredient_id", base_url, service_key)
    if missing_ingredients:
        log(f"WARNING: нет id для ингредиентов: {sorted(missing_ingredients)}")

    log("recipes + recipe_ingredients: ok")
    log("Сводка: seed загружен, идемпотентно по slug.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
