"""Оффлайн-проверка seed-данных (PLAN.md §6.3, §10 фаза 1).

Проверяет (работает без сети, запускать до seed.py):
  - структуру обоих JSON: обязательные поля, уникальные slug;
  - рецепты ссылаются только на существующие slug ингредиентов;
  - граммовки положительные;
  - КБЖУ ингредиентов в санитарных диапазонах (ккал 10..900;
    заведомо некалорийные позиции — только предупреждение);
  - у каждого meal_type достаточно рецептов (>= 10);
  - КБЖУ порции рецепта в диапазоне своего meal_type;
  - steps 3–6 шагов; meal_types из допустимого множества;
  - у каждого ингредиента есть queries для lenta/vkusvill и непустой include.

Выход: код 0, если ошибок нет; код 1 и список ошибок иначе.
"""

from __future__ import annotations

import re
import sys

from compute_recipe_kbju import compute_recipe_kbju, load_seed

VALID_MEAL_TYPES = {"breakfast", "lunch", "dinner", "snack"}
VALID_STORES = {"lenta", "vkusvill"}
# Канонические значения инвентаря — зеркалят EQUIPMENT_VALUES из
# frontend/src/lib/equipment.ts (PLAN4.md §4). Синхронизировать при изменении.
VALID_EQUIPMENT = {"stove", "oven", "microwave", "multicooker", "airfryer", "blender", "steamer", "grill_pan"}
MIN_RECIPES_PER_TYPE = 10
KCAL_RANGE = (10.0, 900.0)
# Позиции, чья калорийность в готовом блюде пренебрежимо мала
# (некалорийные ввиду крошечного расхода): warning вместо error.
NON_CALORIC_OK = {"sol", "uksus", "lavr", "oregano", "chay", "kofe-molotyy", "perec-cherny"}
# Диапазон ккал на порцию по типам приёмов (PLAN.md §6.2)
KCAL_BY_MEAL_TYPE = {
    "breakfast": (300.0, 550.0),
    "lunch": (450.0, 750.0),
    "dinner": (350.0, 650.0),
    "snack": (120.0, 350.0),
}

errors: list[str] = []
warnings: list[str] = []


def err(msg: str) -> None:
    errors.append(msg)


def warn(msg: str) -> None:
    warnings.append(msg)


def validate_ingredients(ingredients: list[dict]) -> None:
    slugs: set[str] = set()
    for ing in ingredients:
        slug = ing.get("slug", "")
        if not slug:
            err(f"ингредиент без slug: {ing.get('name')}")
            continue
        if slug in slugs:
            err(f"дубликат slug ингредиента: {slug}")
        slugs.add(slug)

        for field in ("name", "category"):
            if not ing.get(field):
                err(f"{slug}: нет поля {field}")
        per100 = ing.get("per100") or {}
        for k in ("kcal", "protein", "fat", "carbs"):
            if k not in per100 or float(per100[k]) < 0:
                err(f"{slug}: нет или отрицательное per100.{k}")
        if per100:
            kcal = float(per100.get("kcal", 0))
            if kcal < KCAL_RANGE[0] or kcal > KCAL_RANGE[1]:
                if slug in NON_CALORIC_OK:
                    warn(f"{slug}: ккал={kcal} вне {KCAL_RANGE} (разрешено: некалорийная позиция)")
                else:
                    err(f"{slug}: ккал={kcal} вне санитарного диапазона {KCAL_RANGE}")

        queries = ing.get("queries") or []
        if not queries:
            err(f"{slug}: нет queries")
        stores = {q.get("store") for q in queries}
        for store in VALID_STORES:
            if store not in stores:
                err(f"{slug}: нет queries для {store}")
        for q in queries:
            if q.get("store") not in VALID_STORES:
                err(f"{slug}: неизвестный store в queries: {q.get('store')}")
            if not (q.get("q") or "").strip():
                err(f"{slug}: пустая строка поиска в queries")

        rules = ing.get("match_rules") or {}
        include = rules.get("include") or []
        if not include:
            err(f"{slug}: пустой match_rules.include")
        else:
            for pattern in include:
                try:
                    re.compile(pattern)
                except re.error as e:
                    err(f"{slug}: некорректный regex include '{pattern}': {e}")
        for pattern in rules.get("exclude") or []:
            try:
                re.compile(pattern)
            except re.error as e:
                err(f"{slug}: некорректный regex exclude '{pattern}': {e}")
        p100 = rules.get("price_per_100g")
        if p100 is not None and (len(p100) != 2 or float(p100[0]) > float(p100[1])):
            err(f"{slug}: price_per_100g должен быть [min, max] с min<=max")
    return None


def validate_recipes(recipes: list[dict], ingredients_by_slug: dict[str, dict]) -> None:
    slugs: set[str] = set()
    per_type_count: dict[str, int] = {}
    for recipe in recipes:
        slug = recipe.get("slug", "")
        if not slug:
            err(f"рецепт без slug: {recipe.get('title')}")
            continue
        if slug in slugs:
            err(f"дубликат slug рецепта: {slug}")
        slugs.add(slug)

        if not recipe.get("title"):
            err(f"{slug}: нет title")
        meal_types = recipe.get("meal_types") or []
        if not meal_types:
            err(f"{slug}: нет meal_types")
        for mt in meal_types:
            if mt not in VALID_MEAL_TYPES:
                err(f"{slug}: неизвестный meal_type '{mt}'")
            per_type_count[mt] = per_type_count.get(mt, 0) + 1

        servings = recipe.get("servings")
        if not isinstance(servings, int) or servings < 1:
            err(f"{slug}: servings должно быть целым >= 1")

        steps = recipe.get("steps") or []
        if not (3 <= len(steps) <= 6):
            err(f"{slug}: steps должен содержать 3–6 шагов (сейчас {len(steps)})")

        # Кухонный инвентарь (PLAN4.md §4): поле есть, значения каноничны, без дублей
        equipment = recipe.get("equipment")
        if not isinstance(equipment, list):
            err(f"{slug}: нет поля equipment (должен быть список)")
        else:
            for tag in equipment:
                if tag not in VALID_EQUIPMENT:
                    err(f"{slug}: неизвестный тег инвентаря '{tag}'")
            if len(equipment) != len(set(equipment)):
                err(f"{slug}: дубликаты в equipment: {equipment}")

        ings = recipe.get("ingredients") or []
        if not ings:
            err(f"{slug}: нет ингредиентов")
        for item in ings:
            ing_slug = item.get("slug")
            amount = item.get("amount_g")
            if ing_slug not in ingredients_by_slug:
                err(f"{slug}: неизвестный ингредиент '{ing_slug}'")
                continue
            if amount is None or float(amount) <= 0:
                err(f"{slug}: amount_g <= 0 у '{ing_slug}'")

        # КБЖУ порции в диапазоне каждого из своих meal_types
        if slug and ings and meal_types and servings:
            known = [i for i in ings if i.get("slug") in ingredients_by_slug]
            if len(known) == len(ings):
                kbju = compute_recipe_kbju(recipe, ingredients_by_slug)
                for mt in meal_types:
                    lo, hi = KCAL_BY_MEAL_TYPE.get(mt, (0.0, 0.0))
                    kcal = kbju["kcal"]
                    if not (lo <= kcal <= hi):
                        err(
                            f"{slug}: ккал/порция {kcal} вне диапазона {mt} {KCAL_BY_MEAL_TYPE[mt]}"
                        )

    for mt in VALID_MEAL_TYPES:
        count = per_type_count.get(mt, 0)
        if count < MIN_RECIPES_PER_TYPE:
            err(f"meal_type '{mt}': рецептов {count} < {MIN_RECIPES_PER_TYPE}")


def main() -> int:
    ingredients_by_slug, recipes = load_seed()
    ingredients = list(ingredients_by_slug.values())
    print(f"Загружено: ингредиентов {len(ingredients)}, рецептов {len(recipes)}")

    validate_ingredients(ingredients)
    validate_recipes(recipes, ingredients_by_slug)

    for w in warnings:
        print(f"WARNING: {w}")
    if errors:
        print(f"\nОШИБОК: {len(errors)}")
        for e in errors:
            print(f"ERROR: {e}")
        return 1
    print("\nOK: ошибок нет.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
