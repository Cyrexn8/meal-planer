// Страница «Лента» /swipe (PLAN2.md §5): свайп-карточки рецептов, оценки в БД,
// влияют на генерацию плана. Данные/состояние здесь, механика — в SwipeDeck,
// визуал карточки — в RecipeCardView.
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { fetchRecipes, fetchIngredientNames, fetchRecipeRatings, saveRecipeRating, deleteRecipeRating, type RecipeBundle } from '../lib/planData'
import type { Recipe, RecipeRating } from '../lib/planner'
import SwipeDeck from '../components/SwipeDeck'
import { errMsg } from '../lib/errMsg'

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

interface Decision {
  recipe: Recipe
  rating: RecipeRating
}

export default function Swipe() {
  const navigate = useNavigate()
  const [bundle, setBundle] = useState<RecipeBundle | null>(null)
  const [ingredientNames, setIngredientNames] = useState<Record<string, string>>({})
  const [deck, setDeck] = useState<Recipe[]>([])
  const [total, setTotal] = useState(0) // размер колоды на старте (для «N из M»)
  const [history, setHistory] = useState<Decision[]>([])
  const [resetSignal, setResetSignal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    // StrictMode вызывает эффект дважды (dev): без флага колода перемешалась бы
    // дважды и тихо сменилась уже после первого рендера — гонка со свайпом
    let ignore = false
    ;(async () => {
      const { data } = await supabase.auth.getSession()
      if (!data.session) {
        if (!ignore) navigate('/login')
        return
      }
      const [b, names, ratings] = await Promise.all([
        fetchRecipes(),
        fetchIngredientNames(),
        // оценки не должны блокировать ленту: нет таблицы (миграция 003 не применена) →
        // работаем без них, сохранение свайпа честно покажет ошибку
        fetchRecipeRatings().catch(() => null),
      ])
      if (ignore) return
      setBundle(b)
      setIngredientNames(names)
      if (ratings === null) {
        setError('Оценки недоступны: таблица recipe_ratings не найдена. Примените миграцию 003_swipe_storeless.sql в Supabase SQL Editor.')
      }
      // колода = рецепты без оценки, перемешанные
      const free = shuffle(b.recipes.filter((r) => !(ratings ?? {})[r.id]))
      setDeck(free)
      setTotal(free.length)
      setLoading(false)
    })().catch((e) => {
      if (ignore) return
      setError(errMsg(e))
      setLoading(false)
    })
    return () => {
      ignore = true
    }
  }, [navigate])

  async function handleDecide(recipe: Recipe, rating: RecipeRating) {
    try {
      await saveRecipeRating(recipe.id, rating) // сразу в БД — перезагрузка ничего не теряет
    } catch (e) {
      setError(errMsg(e))
      setResetSignal((s) => s + 1) // вернуть карточку на место
      return
    }
    setRatingsInHistory(recipe, rating)
    setDeck((prev) => prev.filter((r) => r.id !== recipe.id))
  }

  function setRatingsInHistory(recipe: Recipe, rating: RecipeRating) {
    setHistory((prev) => [...prev, { recipe, rating }])
  }

  async function handleUndo() {
    const last = history[history.length - 1]
    if (!last) return
    try {
      await deleteRecipeRating(last.recipe.id)
    } catch (e) {
      setError(errMsg(e))
      return
    }
    setHistory((prev) => prev.slice(0, -1))
    setDeck((prev) => [last.recipe, ...prev]) // вернуть карточку в начало колоды
  }

  function restart() {
    if (!bundle) return
    // колода = все рецепты заново; повторное решение перезапишет оценку (upsert)
    setDeck(shuffle(bundle.recipes))
    setTotal(bundle.recipes.length)
  }

  if (loading) return <div className="card"><p className="muted">Загрузка…</p></div>

  const likes = history.filter((d) => d.rating === 'like').length
  const dislikes = history.length - likes
  const done = deck.length === 0

  return (
    <>
      {error && <div className="card"><p className="error-text">{error}</p></div>}
      <div className="swipe-stats">
        <span>Оценено {history.length} из {total}</span>
        <span className="chip chip-protein">♥ {likes}</span>
        <span className="chip chip-fat">✗ {dislikes}</span>
      </div>
      {done ? (
        <div className="card" style={{ textAlign: 'center' }}>
          <h1>Всё оценено 🎉</h1>
          <p className="muted">Оценено {history.length} · ♥ {likes} · ✗ {dislikes}</p>
          <p>Оценки повлияют на следующую генерацию: дизлайки исключаются, лайки будут попадаться чаще.</p>
          <p>
            <Link className="btn" to="/plan/new">Сгенерировать план</Link>{' '}
            {bundle && (
              <button className="btn ghost" onClick={restart}>Смотреть заново</button>
            )}
          </p>
        </div>
      ) : (
        <SwipeDeck
          recipes={deck}
          amountsByRecipe={bundle?.recipeIngredients ?? {}}
          ingredientNames={ingredientNames}
          stampRight="Нравится ♥"
          stampLeft="Не это ✗"
          onSwipe={(recipe, dir) => void handleDecide(recipe, dir === 'right' ? 'like' : 'dislike')}
          undo={{ onUndo: () => void handleUndo(), canUndo: history.length > 0 }}
          resetSignal={resetSignal}
        />
      )}
      <p className="muted" style={{ textAlign: 'center' }}>
        Свайп вправо или → — нравится, влево или ← — не это. Оценки сохраняются сразу.
      </p>
    </>
  )
}
