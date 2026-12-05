// Модал ручной замены блюда (PLAN5.md §В.2): скролл-список с поиском вместо
// свайп-деки. Строка: thumbnail (фото/эмодзи), title, чипы КБЖУ на порцию,
// время, эмодзи инвентаря, кнопка «Выбрать» (или клик по строке).
// Фильтры (диета/нелюбимые/инвентарь/meal_type/не дизлайк/не текущий) применяет
// страница (PlanView.deckFor) — сюда приходит уже отфильтрованный список.
// Поиск — по title (lowercase, ё→е), сортировка |Δkcal| к текущему, лимит 50.
import { useMemo, useState } from 'react'
import type { Recipe } from '../lib/planner'
import { EQUIPMENT_LABELS, equipmentEmojis } from '../lib/equipment'
import { recipeEmoji } from '../lib/recipeEmoji'
import { BASE_URL } from '../lib/baseUrl'

const LIMIT = 50

/** lowercase + ё→е — чтобы «чёрный» находился по запросу «черн» */
function normalize(s: string): string {
  return s.toLowerCase().replace(/ё/g, 'е')
}

interface RecipePickerProps {
  /** заголовок оверлея: «Заменить · День 1 · Завтрак» */
  title: string
  /** подходящие рецепты (уже без текущего, дизлайков и вне диеты/инвентаря) */
  recipes: Recipe[]
  currentRecipeId: string
  /** порции слота в плане — подпись масштаба (PLAN5.md §В.3, при people > 1) */
  slotServings?: number
  people?: number
  onSelect: (recipe: Recipe) => void
  onClose: () => void
}

export default function RecipePicker({
  title,
  recipes,
  currentRecipeId,
  slotServings,
  people = 1,
  onSelect,
  onClose,
}: RecipePickerProps) {
  const [query, setQuery] = useState('')

  const list = useMemo(() => {
    const current = recipes.find((r) => r.id === currentRecipeId)
    const targetKcal = current?.kcal ?? 0
    const q = normalize(query.trim())
    const filtered = q === '' ? recipes : recipes.filter((r) => normalize(r.title).includes(q))
    return filtered
      .slice()
      .sort((a, b) => Math.abs(a.kcal - targetKcal) - Math.abs(b.kcal - targetKcal))
      .slice(0, LIMIT)
  }, [query, recipes, currentRecipeId])

  const totalFound = useMemo(() => {
    const q = normalize(query.trim())
    return q === '' ? recipes.length : recipes.filter((r) => normalize(r.title).includes(q)).length
  }, [query, recipes])

  const truncated = totalFound > list.length
  const portionsNote =
    slotServings !== undefined && people > 1
      ? `В плане: ${slotServings} порций (по ${slotServings / people} на человека)`
      : null

  return (
    <div className="picker-overlay">
      <div className="picker-head">
        <strong>{title}</strong>
        <button className="btn small ghost" onClick={onClose}>Закрыть</button>
      </div>
      <div className="picker-panel">
        <input
          className="picker-search"
          type="search"
          placeholder="Поиск по названию…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus
          aria-label="Поиск рецепта по названию"
        />
        {portionsNote && <div className="recipe-portions-note" style={{ padding: '0 12px' }}>{portionsNote}</div>}
        {list.length === 0 ? (
          <p className="muted" style={{ padding: '18px 12px', textAlign: 'center' }}>
            Ничего не нашлось — измените поиск.
          </p>
        ) : (
          <div className="picker-list">
            {list.map((r) => (
              <div key={r.id} className="picker-row" role="button" tabIndex={0}
                onClick={() => onSelect(r)}
                onKeyDown={(e) => { if (e.key === 'Enter') onSelect(r) }}
              >
                {/* фото появляется, когда куратор доложит файлы и применена миграция 007 */}
                {r.image_url ? (
                  <img
                    className="picker-thumb picker-thumb-photo"
                    src={`${BASE_URL}${r.image_url}`}
                    alt=""
                    loading="lazy"
                    onError={(e) => { e.currentTarget.style.display = 'none' }}
                  />
                ) : (
                  <div className="picker-thumb" aria-hidden="true">{recipeEmoji(r)}</div>
                )}
                <div className="picker-main">
                  <div className="picker-row-title">{r.title}</div>
                  <div className="recipe-card-meta">
                    <span className="chip chip-kcal">{Math.round(r.kcal)} ккал</span>
                    <span className="chip chip-protein">Б {Math.round(r.protein)} г</span>
                    <span className="chip chip-fat">Ж {Math.round(r.fat)} г</span>
                    <span className="chip chip-carbs">У {Math.round(r.carbs)} г</span>
                    {r.minutes !== null && r.minutes > 0 && <span className="chip">⏱ {r.minutes} мин</span>}
                    {equipmentEmojis(r.equipment) && (
                      <span
                        className="chip"
                        title={`Нужны: ${(r.equipment ?? [])
                          .map((e) => EQUIPMENT_LABELS[e as keyof typeof EQUIPMENT_LABELS] ?? e)
                          .join(', ')}`}
                      >
                        {equipmentEmojis(r.equipment)}
                      </span>
                    )}
                  </div>
                </div>
                <button
                  className="btn small"
                  onClick={(e) => { e.stopPropagation(); onSelect(r) }}
                >
                  Выбрать
                </button>
              </div>
            ))}
            {truncated && (
              <p className="muted" style={{ padding: '10px 12px', textAlign: 'center' }}>
                Показаны первые {LIMIT} из {totalFound} — уточните поиск.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
