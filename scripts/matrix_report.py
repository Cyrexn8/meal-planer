"""Матричный отчёт этапа 5 (PLAN5.md §А.1, §А.3): кандидаты диета×приём×инвентарь
ИЗ ЗАЛИТОЙ БАЗЫ (Supabase REST), сверка с целевой матрицей §А.1.

Целевые минимумы (кандидатов на приём, после диеты; инвентарь — тегов в базе):
  vegan: завтрак/обед/ужин/перекус >= 5; vegetarian: обед/ужин >= 5;
  pescatarian: обед >= 5;
  blender >= 5, microwave/multicooker/airfryer/steamer/grill_pan >= 3.

Ключи из окружения (SUPABASE_URL, SUPABASE_SERVICE_KEY — сервисный, не печатать).
Запуск: python scripts/matrix_report.py   (или через загрузчик .env, как seed)
"""
from __future__ import annotations

import json
import os
import sys
import urllib.request

BASE = os.environ.get("SUPABASE_URL", "").rstrip("/")
KEY = os.environ.get("SUPABASE_SERVICE_KEY", "")

MEAT = "Мясо и птица"
FISH = "Рыба и морепродукты"
DAIRY = "Яйца и молочные"
VEGAN_EXTRA = {"med", "mayonez"}
MEALS = ["breakfast", "lunch", "dinner", "snack"]
MEAL_RU = {"breakfast": "завтрак", "lunch": "обед", "dinner": "ужин", "snack": "перекус"}

TARGETS = {
    ("vegan", "breakfast"): 5,
    ("vegan", "lunch"): 5,
    ("vegan", "dinner"): 5,
    ("vegan", "snack"): 5,
    ("vegetarian", "lunch"): 5,
    ("vegetarian", "dinner"): 5,
    ("pescatarian", "lunch"): 5,
    ("blender",): 5,
    ("microwave",): 3,
    ("multicooker",): 3,
    ("airfryer",): 3,
    ("steamer",): 3,
    ("grill_pan",): 3,
}


def rest(path: str) -> list:
    base_url = f"{BASE}/rest/v1/{path}"
    out: list = []
    offset = 0
    while True:
        sep = "&" if "?" in path else "?"
        req = urllib.request.Request(
            f"{base_url}{sep}limit=500&offset={offset}",
            headers={
                "apikey": KEY,
                "Authorization": f"Bearer {KEY}",
            },
        )
        with urllib.request.urlopen(req, timeout=30) as resp:
            rows = json.loads(resp.read().decode("utf-8"))
        if not rows:
            break
        out.extend(rows)
        if len(rows) < 500:
            break
        offset += 500
    return out


def main() -> int:
    if not BASE or not KEY:
        print("ERROR: нужны SUPABASE_URL и SUPABASE_SERVICE_KEY в окружении")
        return 2

    ingredients = rest("ingredients?select=id,slug,category")
    recipes = rest("recipes?select=id,slug,title,meal_types,equipment,is_public")
    links = rest("recipe_ingredients?select=recipe_id,ingredient_id")

    cat_by_ing = {i["id"]: i["category"] for i in ingredients}
    ings_by_recipe: dict[str, list[str]] = {}
    for l in links:
        ings_by_recipe.setdefault(l["recipe_id"], []).append(l["ingredient_id"])

    recipes = [r for r in recipes if r.get("is_public")]
    print(f"База: рецептов {len(recipes)}, ингредиентов {len(ingredients)}")

    def diet_ok(recipe: dict, diet: str) -> bool:
        banned_cats = {
            "vegan": {MEAT, FISH, DAIRY},
            "vegetarian": {MEAT, FISH},
            "pescatarian": {MEAT},
        }[diet]
        for ing_id in ings_by_recipe.get(recipe["id"], []):
            cat = cat_by_ing.get(ing_id, "")
            if cat in banned_cats:
                return False
            if diet == "vegan" and cat_by_ing.get(ing_id) is None and ing_id in VEGAN_EXTRA:
                return False
        return True

    # для vegan-проверки slug ингредиентов (med/mayonez вне категорий)
    slug_by_ing = {i["id"]: i["slug"] for i in ingredients}

    def vegan_ok(recipe: dict) -> bool:
        for ing_id in ings_by_recipe.get(recipe["id"], []):
            cat = cat_by_ing.get(ing_id, "")
            if cat in {MEAT, FISH, DAIRY} or slug_by_ing.get(ing_id) in VEGAN_EXTRA:
                return False
        return True

    diets = {
        "vegan": vegan_ok,
        "vegetarian": lambda r: diet_ok(r, "vegetarian"),
        "pescatarian": lambda r: diet_ok(r, "pescatarian"),
    }

    problems: list[str] = []
    print("\n=== Диета × приём (кандидаты после диеты, без инвентарного фильтра) ===")
    header = "диета".ljust(13) + "".join(MEAL_RU[m].ljust(10) for m in MEALS)
    print(header)
    for diet, ok in diets.items():
        row = {m: sum(1 for r in recipes if m in r["meal_types"] and ok(r)) for m in MEALS}
        print(diet.ljust(13) + "".join(str(row[m]).ljust(10) for m in MEALS))
        for m in MEALS:
            need = TARGETS.get((diet, m))
            if need is not None and row[m] < need:
                problems.append(f"{diet}/{MEAL_RU[m]}: {row[m]} < {need}")

    print("\n=== Инвентарь (теги по всем рецептам) ===")
    eq_count: dict[str, int] = {}
    for r in recipes:
        for tag in r.get("equipment") or []:
            eq_count[tag] = eq_count.get(tag, 0) + 1
    for tag in sorted(eq_count):
        print(f"  {tag}: {eq_count[tag]}")
    no_eq = sum(1 for r in recipes if not (r.get("equipment") or []))
    print(f"  (пусто): {no_eq}")
    for tag, need in [("blender", 5), ("microwave", 3), ("multicooker", 3), ("airfryer", 3), ("steamer", 3), ("grill_pan", 3)]:
        if eq_count.get(tag, 0) < need:
            problems.append(f"инвентарь {tag}: {eq_count.get(tag, 0)} < {need}")

    blender_only = [
        r for r in recipes
        if (r.get("equipment") or []) == ["blender"]
    ]
    print(f"\nblender-ONLY (рецепт требует только блендер): {len(blender_only)}")

    print("\n=== Сверка с целевой матрицей §А.1 ===")
    if problems:
        print(f"НЕ ДОТЯНУЛИ ({len(problems)}):")
        for p in problems:
            print(f"  - {p}")
        return 1
    print("OK: все целевые минимумы §А.1 закрыты.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
