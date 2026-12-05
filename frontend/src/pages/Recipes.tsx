// Каталог рецептов /recipes (PLAN2.md §6): та же карточка, что в ленте (RecipeCardView),
// поиск по названию + чип-фильтры по типу приёма и «Мои»; кнопки ♥/✗ синхронизированы
// с лентой (единое состояние оценок; повторное нажатие снимает оценку).
// Свои рецепты (PLAN6.md §3): кнопка «+ Свой рецепт» → RecipeEditor (создание/правка),
// удаление с FK-ошибкой (рецепт в планах) → понятное сообщение; бейдж «Мой».
import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import {
  fetchRecipes,
  fetchIngredientNames,
  fetchIngredientsWithNutrition,
  fetchRecipeRatings,
  saveRecipeRating,
  deleteRecipeRating,
  type IngredientWithNutrition,
} from '../lib/planData'
import { errMsg } from '../lib/errMsg'
import RecipeCardView from '../components/RecipeCardView'
import RecipeEditor from '../components/RecipeEditor'
import type { MealType, Recipe, RecipeRating } from '../lib/planner'

const FILTERS: Array<{ key: MealType | 'all' | 'mine'; label: string }> = [
  { key: 'all', label: 'Все' },
  { key: 'mine', label: 'Мои' },
  { key: 'breakfast', label: 'Завтрак' },
  { key: 'lunch', label: 'Обед' },
  { key: 'dinner', label: 'Ужин' },
  { key: 'snack', label: 'Перекус' },
]

export default function Recipes() {
  const [userId, setUserId] = useState<string | null>(null)
  const [recipes, setRecipes] = useState<Recipe[] | null>(null)
  const [amountsByRecipe, setAmountsByRecipe] = useState<Record<string, Record<string, number>>>({})
  const [ingredientNames, setIngredientNames] = useState<Record<string, string>>({})
  const [ingredients, setIngredients] = useState<IngredientWithNutrition[]>([])
  const [ratings, setRatings] = useState<Record<string, RecipeRating>>({})
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<MealType | 'all' | 'mine'>('all')
  const [error, setError] = useState('')
  // редактор своего рецепта: editingRecipe = null → создание
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingRecipe, setEditingRecipe] = useState<Recipe | null>(null)

  useEffect(() => {
    ;(async () => {
      const { data } = await supabase.auth.getSession()
      const uid = data.session?.user.id
      if (!uid) return
      setUserId(uid)
      const [b, names, rates, ings] = await Promise.all([
        fetchRecipes(uid),
        fetchIngredientNames(),
        fetchRecipeRatings().catch(() => ({} as Record<string, RecipeRating>)),
        fetchIngredientsWithNutrition(),
      ])
      setRecipes(b.recipes)
      setAmountsByRecipe(b.recipeIngredients)
      setIngredientNames(names)
      setIngredients(ings)
      setRatings(rates)
    })().catch((e) => setError(errMsg(e)))
  }, [])

  async function toggleRate(recipe: Recipe, rating: RecipeRating) {
    if (ratings[recipe.id] === rating) {
      // повторное нажатие снимает оценку
      try {
        await deleteRecipeRating(recipe.id)
      } catch (e) {
        setError(errMsg(e))
        return
      }
      setRatings((prev) => {
        const copy = { ...prev }
        delete copy[recipe.id]
        return copy
      })
    } else {
      try {
        await saveRecipeRating(recipe.id, rating)
      } catch (e) {
        setError(errMsg(e))
        return
      }
      setRatings((prev) => ({ ...prev, [recipe.id]: rating }))
    }
  }

  function openCreate() {
    setEditingRecipe(null)
    setEditorOpen(true)
  }

  function openEdit(r: Recipe) {
    setEditingRecipe(r)
    setEditorOpen(true)
  }

  function handleEditorSaved(saved: Recipe, amounts: Record<string, number>) {
    setRecipes((prev) => {
      const list = prev ?? []
      const exists = list.some((x) => x.id === saved.id)
      return exists ? list.map((x) => (x.id === saved.id ? saved : x)) : [saved, ...list]
    })
    setAmountsByRecipe((prev) => ({ ...prev, [saved.id]: amounts }))
    setEditorOpen(false)
    setEditingRecipe(null)
  }

  /** Удаление своего рецепта: FK plan_items.recipe_id (001, NO ACTION) ловится
   *  по коду 23503 → понятное сообщение (soft-delete не делаем — PLAN6.md §3.1). */
  async function removeRecipe(r: Recipe) {
    if (!window.confirm(`Удалить рецепт «${r.title}»?`)) return
    const { error: e } = await supabase.from('recipes').delete().eq('id', r.id)
    if (e) {
      if ((e as { code?: string }).code === '23503') {
        setError('Рецепт используется в планах — сначала уберите его из планов.')
      } else {
        setError(errMsg(e))
      }
      return
    }
    setRecipes((prev) => (prev ?? []).filter((x) => x.id !== r.id))
  }

  const q = query.trim().toLowerCase()
  const visible = (recipes ?? []).filter(
    (r) =>
      (filter === 'all' ||
        (filter === 'mine' ? r.author_id === userId : r.meal_types.includes(filter))) &&
      (q === '' || r.title.toLowerCase().includes(q)),
  )

  const rated = Object.keys(ratings).length
  const likes = Object.values(ratings).filter((v) => v === 'like').length
  const mineCount = userId ? (recipes ?? []).filter((r) => r.author_id === userId).length : 0

  return (
    <>
      <h1>Рецепты</h1>
      {error && <div className="card"><p className="error-text">{error}</p></div>}
      <div className="card">
        <label htmlFor="recipe-search">Поиск по названию</label>
        <input
          id="recipe-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="например, каша"
        />
        <div className="filter-chips" style={{ marginTop: 12 }}>
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              className={`filter-chip ${filter === f.key ? 'active' : ''}`}
              onClick={() => setFilter(f.key)}
            >
              {f.label}
              {f.key === 'mine' && mineCount > 0 ? ` (${mineCount})` : ''}
            </button>
          ))}
        </div>
        <p>
          <button className="btn secondary" onClick={openCreate}>+ Свой рецепт</button>
        </p>
        {recipes !== null && (
          <p className="muted" style={{ marginBottom: 0 }}>
            Показано {visible.length} из {recipes.length} · оценено {rated} (♥ {likes} · ✗ {rated - likes})
          </p>
        )}
      </div>
      {recipes === null && !error && <div className="card"><p className="muted">Загрузка…</p></div>}
      {recipes !== null && visible.length === 0 && (
        <div className="card"><p className="muted">Ничего не найдено — попробуйте другой запрос или фильтр.</p></div>
      )}
      <div className="cards-grid">
        {visible.map((r) => {
          const mine = userId !== null && r.author_id === userId
          return (
            <RecipeCardView
              key={r.id}
              recipe={r}
              amounts={amountsByRecipe[r.id] ?? {}}
              ingredientNames={ingredientNames}
              rating={ratings[r.id] ?? null}
              onRate={(rt) => void toggleRate(r, rt)}
              mine={mine}
              actions={
                mine ? (
                  <>
                    <button className="btn small secondary" onClick={() => openEdit(r)}>
                      Изменить
                    </button>
                    <button className="btn small danger" onClick={() => void removeRecipe(r)}>
                      Удалить
                    </button>
                  </>
                ) : undefined
              }
            />
          )
        })}
      </div>
      {editorOpen && userId !== null && (
        <RecipeEditor
          userId={userId}
          ingredients={ingredients}
          editing={editingRecipe}
          editingAmounts={editingRecipe ? amountsByRecipe[editingRecipe.id] : undefined}
          onSaved={handleEditorSaved}
          onClose={() => {
            setEditorOpen(false)
            setEditingRecipe(null)
          }}
        />
      )}
    </>
  )
}
