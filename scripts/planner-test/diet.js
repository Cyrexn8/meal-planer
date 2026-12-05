"use strict";
// Тип питания (PLAN3.md §2.2): автоматическое исключение продуктов по категории
// ингредиентов из seed/ingredients.json. Правила:
//   pescatarian/vegetarian/vegan — без «Мясо и птица»
//   vegetarian/vegan — без «Рыба и морепродукты»
//   vegan — без «Яйца и молочные» + продукты животного происхождения вне трёх
//     категорий по slug (мёд; майонез — яйца в составе; желатина в базе нет)
Object.defineProperty(exports, "__esModule", { value: true });
exports.SUGGESTED_DISLIKED_SLUGS = exports.DIET_LABELS = void 0;
exports.dietExcludedIngredientIds = dietExcludedIngredientIds;
exports.DIET_LABELS = {
    omnivore: 'Всеядное',
    pescatarian: 'Пескетарианство',
    vegetarian: 'Вегетарианство',
    vegan: 'Веганство',
};
// Точные имена категорий — из seed/ingredients.json (сверено с фактом)
const MEAT = 'Мясо и птица';
const FISH = 'Рыба и морепродукты';
const DAIRY_EGGS = 'Яйца и молочные';
const CATEGORY_RULES = [
    { diet: 'pescatarian', category: MEAT },
    { diet: 'vegetarian', category: MEAT },
    { diet: 'vegan', category: MEAT },
    { diet: 'vegetarian', category: FISH },
    { diet: 'vegan', category: FISH },
    { diet: 'vegan', category: DAIRY_EGGS },
];
// Животное происхождение вне трёх категорий (пройден весь ingredients.json):
// мёд — «Масла, соусы, специи, базовое»; майонез — яйца в составе
const VEGAN_EXCLUDED_SLUGS = ['med', 'mayonez'];
// Предложенные «нелюбимые» (онбординг шаг 2 и профиль) — реальные slug'и из
// seed/ingredients.json, популярные кандидаты в нелюбимые
exports.SUGGESTED_DISLIKED_SLUGS = [
    'luk-repsky',
    'chesnok',
    'kapusta-brokkoli',
    'kapusta-cvetnaya',
    'svekla',
    'kukuruza-konserv',
    'goroshek-zamorozen',
    'chechevitsa',
    'fasol-suhaya',
    'perlovka',
    'psheno',
    'tvorog-5',
    'kefir-1',
    'krevetki',
    'pechen-kurinaya',
    'orehi-gretskie',
];
/** ingredientId, исключаемые типом питания. omnivore → []. */
function dietExcludedIngredientIds(ingredients, diet) {
    if (diet === 'omnivore')
        return [];
    const categories = new Set(CATEGORY_RULES.filter((r) => r.diet === diet).map((r) => r.category));
    const slugs = diet === 'vegan' ? new Set(VEGAN_EXCLUDED_SLUGS) : undefined;
    return ingredients
        .filter((ing) => categories.has(ing.category) || slugs?.has(ing.slug))
        .map((ing) => ing.id);
}
