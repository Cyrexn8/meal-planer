// Визуальная карточка рецепта (PLAN2.md §5; PLAN4.md §5.4): эмодзи-блок, title, бейджи типов,
// ⏱ минуты, эмодзи требуемого инвентаря (тултип «Нужны: …»), чипы КБЖУ на порцию,
// ингредиенты «Название · N г», шаги.
// Используется в свайп-ленте (variant="deck" — без собственной рамки, её даёт .swipe-card)
// и в каталоге /recipes (variant="grid" — самодостаточная карточка сетки).
import { recipeEmoji } from '../lib/recipeEmoji'
import { MEAL_TYPE_LABELS } from '../lib/planData'
import { EQUIPMENT_LABELS, equipmentEmojis } from '../lib/equipment'
import type { Recipe, RecipeRating } from '../lib/planner'

interface RecipeCardViewProps {
  recipe: Recipe
  /** ingredientId → amount_g на ВСЕ порции рецепта (recipeIngredients[recipe.id]) */
  amounts: Record<string, number>
  /** ingredientId → название */
  ingredientNames: Record<string, string>
  /** текущая оценка — подсвечивает кнопки ♥/✗ в каталоге */
  rating?: RecipeRating | null
  /** если задан — показать кнопки ♥/✗ (каталог); в ленте кнопки не нужны (жест + SwipeDeck) */
  onRate?: (rating: RecipeRating) => void
  variant?: 'deck' | 'grid'
}

export default function RecipeCardView({
  recipe,
  amounts,
  ingredientNames,
  rating = null,
  onRate,
  variant = 'grid',
}: RecipeCardViewProps) {
  const servings = recipe.servings || 1
  const shownRating = rating ?? null
  // Эмодзи требуемого инвентаря в мета-строке; пусто → ничего не выводим (PLAN4.md §5.4)
  const equipStr = equipmentEmojis(recipe.equipment)
  const equipTitle =
    (recipe.equipment ?? []).length > 0
      ? `Нужны: ${(recipe.equipment ?? [])
          .map((e) => EQUIPMENT_LABELS[e as keyof typeof EQUIPMENT_LABELS] ?? e)
          .join(', ')}`
      : undefined

  const body = (
    <>
      <div className="recipe-emoji-block" aria-hidden="true">
        {recipeEmoji(recipe)}
      </div>
      <div className="recipe-card-title">{recipe.title}</div>
      <div className="recipe-card-meta">
        {recipe.meal_types.map((mt) => (
          <span key={mt} className="badge">{MEAL_TYPE_LABELS[mt]}</span>
        ))}
        {recipe.minutes !== null && recipe.minutes > 0 && (
          <span className="chip">⏱ {recipe.minutes} мин</span>
        )}
        {equipStr && (
          <span className="chip" title={equipTitle} aria-label={equipTitle}>
            {equipStr}
          </span>
        )}
      </div>
      {/* КБЖУ — на порцию (в БД kcal/protein/fat/carbs уже на порцию) */}
      <div className="recipe-card-meta">
        <span className="chip chip-kcal">{Math.round(recipe.kcal)} ккал</span>
        <span className="chip chip-protein">Б {Math.round(recipe.protein)} г</span>
        <span className="chip chip-fat">Ж {Math.round(recipe.fat)} г</span>
        <span className="chip chip-carbs">У {Math.round(recipe.carbs)} г</span>
      </div>
      {Object.keys(amounts).length > 0 && (
        <ul className="recipe-ings">
          {Object.entries(amounts).map(([ingId, g]) => (
            <li key={ingId}>
              {ingredientNames[ingId] ?? 'Ингредиент'} · {Math.round(g / servings)} г
            </li>
          ))}
        </ul>
      )}
      {recipe.steps.length > 0 && (
        <ol className="recipe-steps">
          {recipe.steps.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ol>
      )}
      {onRate && (
        <div className="recipe-card-rating">
          <button
            className={`btn small ${shownRating === 'like' ? '' : 'ghost'}`}
            onClick={() => onRate('like')}
            title={shownRating === 'like' ? 'Убрать оценку' : 'Нравится'}
          >
            ♥
          </button>
          <button
            className={`btn small ${shownRating === 'dislike' ? 'danger' : 'ghost'}`}
            onClick={() => onRate('dislike')}
            title={shownRating === 'dislike' ? 'Убрать оценку' : 'Не это'}
          >
            ✗
          </button>
        </div>
      )}
    </>
  )

  if (variant === 'deck') return body
  return <article className="recipe-card">{body}</article>
}
