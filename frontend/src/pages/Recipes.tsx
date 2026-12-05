// Каталог рецептов /recipes (PLAN2.md §6): та же карточка, что в ленте (RecipeCardView),
// поиск по названию + чип-фильтр по типу приёма; кнопки ♥/✗ синхронизированы с лентой
// (единое состояние оценок; повторное нажатие снимает оценку → deleteRecipeRating).
import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import {
  fetchRecipes,
  fetchIngredientNames,
  fetchRecipeRatings,
  saveRecipeRating,
  deleteRecipeRating,
} from '../lib/planData'
import { errMsg } from '../lib/errMsg'
import RecipeCardView from '../components/RecipeCardView'
import type { MealType, Recipe, RecipeRating } from '../lib/planner'

const FILTERS: Array<{ key: MealType | 'all'; label: string }> = [
  { key: 'all', label: 'Все' },
  { key: 'breakfast', label: 'Завтрак' },
  { key: 'lunch', label: 'Обед' },
  { key: 'dinner', label: 'Ужин' },
  { key: 'snack', label: 'Перекус' },
]

export default function Recipes() {
  const [recipes, setRecipes] = useState<Recipe[] | null>(null)
  const [amountsByRecipe, setAmountsByRecipe] = useState<Record<string, Record<string, number>>>({})
  const [ingredientNames, setIngredientNames] = useState<Record<string, string>>({})
  const [ratings, setRatings] = useState<Record<string, RecipeRating>>({})
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<MealType | 'all'>('all')
  const [error, setError] = useState('')

  useEffect(() => {
    ;(async () => {
      const { data } = await supabase.auth.getSession()
      if (!data.session) return
      const [b, names, rates] = await Promise.all([
        fetchRecipes(),
        fetchIngredientNames(),
        fetchRecipeRatings().catch(() => ({} as Record<string, RecipeRating>)),
      ])
      setRecipes(b.recipes)
      setAmountsByRecipe(b.recipeIngredients)
      setIngredientNames(names)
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

  const q = query.trim().toLowerCase()
  const visible = (recipes ?? []).filter(
    (r) =>
      (filter === 'all' || r.meal_types.includes(filter)) &&
      (q === '' || r.title.toLowerCase().includes(q)),
  )

  const rated = Object.keys(ratings).length
  const likes = Object.values(ratings).filter((v) => v === 'like').length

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
            </button>
          ))}
        </div>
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
        {visible.map((r) => (
          <RecipeCardView
            key={r.id}
            recipe={r}
            amounts={amountsByRecipe[r.id] ?? {}}
            ingredientNames={ingredientNames}
            rating={ratings[r.id] ?? null}
            onRate={(rt) => void toggleRate(r, rt)}
          />
        ))}
      </div>
    </>
  )
}
