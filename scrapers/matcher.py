"""Матчинг ингредиент → товар (PLAN.md §5.4).

Алгоритм для каждой пары (ингредиент, товар):
1. Нормализация названия: lowercase, ё→е, пунктуация → пробел, сжатие пробелов.
2. match_rules.exclude: совпал → товар отбрасывается.
3. match_rules.include: должен совпасть хотя бы один regex → базовый score 0.6,
   бонусы: +0.2 если совпадение в первых 15 символах, +0.1 за каждый дополнительный
   сработавший include-pattern; итог 0.6..1.0.
4. match_rules.price_per_100g [min,max]: цена за 100 г = price/weight_g*100;
   вне диапазона → score × 0.5 (товары без веса не матчятся).

Upsert в ingredient_products (on_conflict=ingredient_id,product_id), status='auto'.
"""

from __future__ import annotations

import re

from common import config
from common.supabase_client import SupabaseClient

_NON_ALNUM = re.compile(r"[^0-9a-zа-я .,%]+")


def normalize(text: str) -> str:
    # точку/запятую/% сохраняем: правила матчат жирность и размер («молоко 2,5%»)
    text = (text or "").lower().replace("ё", "е")
    text = _NON_ALNUM.sub(" ", text)
    return re.sub(r"\s+", " ", text).strip()


def price_per_100g(product: dict) -> float | None:
    weight = product.get("weight_g")
    price = product.get("price")
    if not weight or weight <= 0 or not price:
        return None
    return float(price) / float(weight) * 100.0


def match_ingredient(ingredient: dict, products: list[dict]) -> list[tuple[dict, float]]:
    """Товары с score (0..1) для одного ингредиента; товары отсортированы по score desc."""
    rules = ingredient.get("match_rules") or {}
    include = [p for p in (rules.get("include") or []) if p]
    exclude = [p for p in (rules.get("exclude") or []) if p]
    price_range = rules.get("price_per_100g")

    if not include:
        return []

    out: list[tuple[dict, float]] = []
    for product in products:
        name = normalize(product.get("name") or "")

        if any(re.search(p, name) for p in exclude):
            continue

        matched = [m for m in (re.search(p, name) for p in include) if m]
        if not matched:
            continue

        score = 0.6
        if min(m.start() for m in matched) < 15:
            score += 0.2
        else:
            score += 0.05
        if len(matched) > 1:
            score += 0.1

        p100 = price_per_100g(product)
        if p100 is None:
            continue  # нет веса — цену за 100 г не посчитать, не матчим
        if price_range and len(price_range) == 2:
            lo, hi = float(price_range[0]), float(price_range[1])
            if not (lo <= p100 <= hi):
                score *= 0.5

        out.append((product, round(min(1.0, score), 3)))

    out.sort(key=lambda pair: (-pair[1], pair[0].get("external_id") or ""))
    return out


def run(
    supa: SupabaseClient,
    ingredients: list[dict],
    products: list[dict],
    ext_to_id: dict[str, str],
    pairs_seen: set[tuple[str, str]] | None = None,
    product_ids: list[str] | None = None,
) -> None:
    """Матчинг по всем ингредиентам × товарам → upsert ingredient_products.

    pairs_seen ограничивает пары (ingredient, external_id) теми, что реально
    встречались в поиске текущего прогона; None — матчить каждый ингредиент
    против всех товаров магазина (используется для перематча накопленной базы,
    include/exclude-правила сами отсекают нерелевантное).

    product_ids: связки для этих товаров магазина удаляются перед upsert —
    иначе устаревшие пары от прошлых прогонов (с другими правилами) остаются в БД.
    """
    if product_ids:
        for i in range(0, len(product_ids), 50):
            chunk = product_ids[i : i + 50]
            supa.delete("ingredient_products", {"product_id": f"in.({','.join(chunk)})"})
    by_ext = {p["external_id"]: p for p in products}
    links: list[dict] = []
    covered: dict[str, list[str]] = {}
    uncovered: list[str] = []

    for ing in ingredients:
        slug = ing["slug"]
        if pairs_seen is None:
            candidate_products = list(by_ext.values())  # без дублей из пагинации
        else:
            candidate_products = [
                by_ext[ext] for (s, ext) in sorted(pairs_seen) if s == slug and ext in by_ext
            ]
        if not candidate_products:
            uncovered.append(slug)
            continue
        matches = match_ingredient(ing, candidate_products)
        ing_id = ing.get("id")
        if not ing_id:
            uncovered.append(slug)
            continue
        if not matches:
            uncovered.append(slug)  # товары были, но ни один не прошёл правила
            continue
        for product, score in matches[:10]:  # топ-10 на ингредиент достаточно
            product_id = ext_to_id.get(product["external_id"])
            if not product_id:
                continue
            links.append(
                {
                    "ingredient_id": ing_id,
                    "product_id": product_id,
                    "score": score,
                    "status": "auto",
                }
            )
            covered.setdefault(slug, []).append(f"{product['name']} ({score})")

    if links:
        supa.upsert("ingredient_products", links, "ingredient_id,product_id")
    config.log(f"ingredient_products: upsert {len(links)} связок")

    covered_slugs = sorted(covered)
    total = len(ingredients) or 1
    config.log(
        f"покрытие матчем: {len(covered_slugs)}/{len(ingredients)} "
        f"({100.0 * len(covered_slugs) / total:.1f}%)"
    )
    if uncovered:
        config.log(f"без матчей ({len(uncovered)}): {', '.join(sorted(uncovered))}")


def preview_matches(ingredients: list[dict], products: list[dict]) -> None:
    """Dry-run: показать примеры распарсенных товаров и топ-матчи (без записи)."""
    config.log(f"dry-run: товаров {len(products)}, примеры распарсенных:")
    for p in products[:5]:
        p100 = price_per_100g(p)
        config.log(
            f"  - {p['name']} | {p['price']} ₽ (старая {p.get('price_old')}) | "
            f"{p.get('weight_g')} {p.get('unit')} | {p100 and round(p100, 2)} ₽/100г | {p.get('url')}"
        )

    config.log("dry-run: топ-2 матча по первым 8 ингредиентам:")
    for ing in ingredients[:8]:
        matches = match_ingredient(ing, products)
        tops = "; ".join(f"{m[0]['name']} [{m[1]}]" for m in matches[:2]) or "— нет матчей"
        config.log(f"  {ing['slug']}: {tops}")
