// Визуальная карточка рецепта (PLAN2.md §5; PLAN4.md §5.4; фото PLAN5.md §Б):
// блок обложки — фото image_url или эмодзи-фолбэк (null в БД ИЛИ ошибка загрузки
// → эмодзи), title, бейджи типов, ⏱ минуты, эмодзи требуемого инвентаря
// (тултип «Нужны: …»), чипы КБЖУ на порцию, ингредиенты «Название · N г», шаги.
// Используется в свайп-ленте (variant="deck" — без собственной рамки, её даёт .swipe-card)
// и в каталоге /recipes (variant="grid" — самодостаточная карточка сетки);
// в плане карточки наследуют фото и масштаб порций (scale, PLAN5.md §В.3).
import { useState, type ReactNode } from 'react'
import { recipeEmoji } from '../lib/recipeEmoji'
import { MEAL_TYPE_LABELS } from '../lib/planData'
import { EQUIPMENT_LABELS, equipmentEmojis } from '../lib/equipment'
import { BASE_URL } from '../lib/baseUrl'
import type { Recipe, RecipeRating } from '../lib/planner'

/** «1 порция / 2 порции / 5 порций» — для подписи масштабированных порций */
function pluralServings(n: number): string {
  if (n === 1) return 'порция'
  return n < 5 ? 'порции' : 'порций'
}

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
  /** Масштаб порций внутри плана (PLAN5.md §В.3): граммовки × totalServings/perRecipeServings,
   *  подпись «{totalServings} порций (по {perPerson} на человека)» при people > 1.
   *  Без scale — рецепт «как в книге» (лента, каталог). */
  scale?: { perRecipeServings: number; totalServings: number }
  /** человек в плане — только для подписи порций при scale (default 1) */
  people?: number
  /** бейдж «Мой» в каталоге — рецепт текущего пользователя (PLAN6.md §3.1) */
  mine?: boolean
  /** дополнительные действия карточки в каталоге (Изменить/Удалить своих рецептов) */
  actions?: ReactNode
}

export default function RecipeCardView({
  recipe,
  amounts,
  ingredientNames,
  rating = null,
  onRate,
  variant = 'grid',
  scale,
  people = 1,
  mine = false,
  actions,
}: RecipeCardViewProps) {
  const servings = recipe.servings || 1
  const shownRating = rating ?? null
  // фото: id рецепта, у которого картинка не загрузилась (битый URL/файл) —
  // для этого рецепта показываем эмодзи; по recipe.id, чтобы state корректно
  // вёл себя при переиспользовании экземпляра компонента другим рецептом
  const [brokenPhotoFor, setBrokenPhotoFor] = useState<string | null>(null)
  const photoSrc = recipe.image_url ? `${BASE_URL}${recipe.image_url}` : null
  const showPhoto = photoSrc !== null && brokenPhotoFor !== recipe.id
  // масштаб граммовок: amount_g — на ВСЕ порции рецепта; в плане item занимает
  // totalServings порций, граммовка на порцию × totalServings (округление до целых г)
  const portionsNote =
    scale && people > 1
      ? `${scale.totalServings} ${pluralServings(scale.totalServings)} (по ${scale.totalServings / people} на человека)`
      : null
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
      <div className={showPhoto ? 'recipe-emoji-block has-photo' : 'recipe-emoji-block'} aria-hidden="true">
        {showPhoto ? (
          <img
            className="recipe-photo"
            src={photoSrc}
            alt={recipe.title}
            loading="lazy"
            onLoad={(e) => e.currentTarget.classList.add('is-loaded')}
            onError={() => setBrokenPhotoFor(recipe.id)}
          />
        ) : (
          recipeEmoji(recipe)
        )}
      </div>
      <div className="recipe-card-title">
        {recipe.title}
        {mine && <span className="badge badge-active" style={{ marginLeft: 8 }}>Мой</span>}
      </div>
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
      {portionsNote && <div className="recipe-portions-note">{portionsNote}</div>}
      {Object.keys(amounts).length > 0 && (
        <ul className="recipe-ings">
          {Object.entries(amounts).map(([ingId, g]) => (
            <li key={ingId}>
              {ingredientNames[ingId] ?? 'Ингредиент'} ·{' '}
              {Math.round(scale ? (g / scale.perRecipeServings) * scale.totalServings : g / servings)} г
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
      {actions && (
        <div className="recipe-card-actions">{actions}</div>
      )}
    </>
  )

  if (variant === 'deck') return body
  return <article className="recipe-card">{body}</article>
}
