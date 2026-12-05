"""Пересчёт КБЖУ рецептов из состава ингредиентов (PLAN.md §6.3).

КБЖУ рецепта = Σ (per100 × amount_g / 100) / servings, округление до 1 знака.
Используется seed.py перед записью рецептов и validate_seed.py для проверки диапазонов.

Запуск как модуля (для импорта из других скриптов):
    from compute_recipe_kbju import load_seed, compute_recipe_kbju
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

SEED_DIR = Path(__file__).resolve().parent.parent / "seed"
KBJU_KEYS = ("kcal", "protein", "fat", "carbs")


def load_seed() -> tuple[dict[str, dict], list[dict]]:
    """Читает seed/ingredients.json и seed/recipes.json.

    Возвращает (ingredients_by_slug, recipes).
    """
    with (SEED_DIR / "ingredients.json").open(encoding="utf-8") as f:
        ingredients = json.load(f)
    with (SEED_DIR / "recipes.json").open(encoding="utf-8") as f:
        recipes = json.load(f)
    return {ing["slug"]: ing for ing in ingredients}, recipes


def compute_recipe_kbju(
    recipe: dict, ingredients_by_slug: dict[str, dict]
) -> dict[str, float]:
    """КБЖУ на порцию рецепта (округление до 1 знака)."""
    totals = {k: 0.0 for k in KBJU_KEYS}
    for item in recipe["ingredients"]:
        ing = ingredients_by_slug[item["slug"]]
        factor = float(item["amount_g"]) / 100.0
        for k in KBJU_KEYS:
            totals[k] += float(ing["per100"][k]) * factor
    servings = int(recipe.get("servings", 1))
    return {k: round(v / servings, 1) for k, v in totals.items()}


def main() -> None:
    ingredients_by_slug, recipes = load_seed()
    print(f"{'slug':<45}{'kcal':>8}{'protein':>9}{'fat':>7}{'carbs':>8}")
    for recipe in recipes:
        kbju = compute_recipe_kbju(recipe, ingredients_by_slug)
        print(
            f"{recipe['slug']:<45}"
            f"{kbju['kcal']:>8}{kbju['protein']:>9}"
            f"{kbju['fat']:>7}{kbju['carbs']:>8}"
        )


if __name__ == "__main__":
    sys.exit(main())
