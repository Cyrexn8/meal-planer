// Механика свайп-колоды (PLAN2.md §5; генерализация PLAN3.md §8.2): pointer events
// (мышь + тач одним кодом), улетание карточки при |dx| ≥ 110, штампы по мере наклона,
// кнопки →/← и клавиши →/←. Общий для ленты /swipe (оценки), «Заменить» и
// «Проверить свайпом» в плане — тексты штампов и смысл направления задаёт страница.
// Состояние оценок/колоды живит страница: сюда приходят recipes (верх = [0]),
// onSwipe и опциональный undo.
import { useEffect, useRef } from 'react'
import RecipeCardView from './RecipeCardView'
import type { Recipe } from '../lib/planner'

export type SwipeDir = 'right' | 'left'

interface SwipeDeckProps {
  /** колода в порядке показа; верхняя карточка — recipes[0] */
  recipes: Recipe[]
  amountsByRecipe: Record<string, Record<string, number>>
  ingredientNames: Record<string, string>
  /** текст штампа при свайпе вправо */
  stampRight: string
  /** текст штампа при свайпе влево */
  stampLeft: string
  onSwipe: (recipe: Recipe, dir: SwipeDir) => void
  /** клавиши →/← (default true) */
  keyboard?: boolean
  /** кнопка ↩ отмены — опционально: лента передаёт, пикеры в плане — нет */
  undo?: { onUndo: () => void; canUndo: boolean }
  /** рост значения возвращает улетевшую карточку на место (ошибка сохранения оценки) */
  resetSignal?: number
  /** не показывать следующую карточку сзади (режим «Проверить свайпом»:
   *  правый свайп закрывает слот и перепрыгивает на новый слот — задняя
   *  карточка обещала бы «следующую», которой не будет) */
  showBehind?: boolean
  /** масштаб порций карточки внутри плана (PLAN5.md §В.3): PlanView передаёт scale
   *  только для ТЕКУЩЕГО рецепта слота (index 0), альтернативы — «как в книге» */
  scaleFor?: (recipe: Recipe, index: number) => { perRecipeServings: number; totalServings: number } | undefined
  /** человек в плане — для подписи порций при scale */
  people?: number
}

const FLY_THRESHOLD = 110 // px
const FLY_AWAY_X = 900 // улетает за экран
const DECIDE_DELAY_MS = 300 // длительность анимации улёта до колбэка

export default function SwipeDeck({
  recipes,
  amountsByRecipe,
  ingredientNames,
  stampRight,
  stampLeft,
  onSwipe,
  keyboard = true,
  undo,
  resetSignal = 0,
  showBehind = true,
  scaleFor,
  people = 1,
}: SwipeDeckProps) {
  const top = recipes[0]
  const next = recipes[1]

  const cardRef = useRef<HTMLDivElement | null>(null)
  const rightStampRef = useRef<HTMLDivElement | null>(null)
  const leftStampRef = useRef<HTMLDivElement | null>(null)
  const startRef = useRef({ x: 0, y: 0, dy: 0 })
  const dxRef = useRef(0)
  const exitRef = useRef<SwipeDir | null>(null)
  const draggingRef = useRef(false)
  const aliveRef = useRef(true)
  // актуальные колбэки для обработчика клавиш (без перерегистрации слушателя)
  const swipeRef = useRef<(dir: SwipeDir) => void>(() => {})

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  // ошибка сохранения оценки: карточка, улетевшая на 300 мс анимации, возвращается на место
  useEffect(() => {
    if (resetSignal === 0) return
    exitRef.current = null
    draggingRef.current = false
    const card = cardRef.current
    if (card) {
      card.style.transition = 'transform 0.25s ease'
      card.style.transform = ''
      card.style.opacity = '1'
      window.setTimeout(() => {
        if (cardRef.current) cardRef.current.style.transition = ''
      }, 260)
    }
    resetStamps()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetSignal])

  function resetStamps() {
    if (rightStampRef.current) rightStampRef.current.style.opacity = '0'
    if (leftStampRef.current) leftStampRef.current.style.opacity = '0'
  }

  function flyOut(dir: SwipeDir) {
    const card = cardRef.current
    if (!card || exitRef.current) return
    exitRef.current = dir
    const dx = dir === 'right' ? 1 : -1
    resetStamps()
    card.style.transition = 'transform 0.3s ease-in, opacity 0.3s ease-in'
    card.style.transform = `translate(${dx * FLY_AWAY_X}px, ${startRef.current.dy * 0.25}px) rotate(${dx * 30}deg)`
    card.style.opacity = '0'
    window.setTimeout(() => {
      if (!aliveRef.current || !exitRef.current) return
      const recipe = top
      exitRef.current = null
      if (recipe) onSwipe(recipe, dir)
    }, DECIDE_DELAY_MS)
  }

  // для ref-паттерна клавиатуры
  swipeRef.current = (dir: SwipeDir) => {
    if (!top || exitRef.current) return
    flyOut(dir)
  }

  useEffect(() => {
    if (!keyboard) return
    function onKey(e: KeyboardEvent) {
      if (e.key === 'ArrowRight') swipeRef.current('right')
      else if (e.key === 'ArrowLeft') swipeRef.current('left')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [keyboard])

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!top || exitRef.current) return
    const card = cardRef.current
    if (!card) return
    e.currentTarget.setPointerCapture(e.pointerId)
    draggingRef.current = true
    startRef.current = { x: e.clientX, y: e.clientY, dy: 0 }
    dxRef.current = 0
    card.style.transition = 'none'
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!draggingRef.current || exitRef.current) return
    const card = cardRef.current
    if (!card) return
    const dx = e.clientX - startRef.current.x
    const dy = e.clientY - startRef.current.y
    startRef.current.dy = dy
    dxRef.current = dx
    card.style.transform = `translate(${dx}px, ${dy * 0.25}px) rotate(${dx / 24}deg)`
    const op = Math.min(1, Math.abs(dx) / FLY_THRESHOLD)
    if (rightStampRef.current) rightStampRef.current.style.opacity = dx > 0 ? String(op) : '0'
    if (leftStampRef.current) leftStampRef.current.style.opacity = dx < 0 ? String(op) : '0'
  }

  function onPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (!draggingRef.current) return
    draggingRef.current = false
    const card = cardRef.current
    if (!card) return
    const dx = dxRef.current
    if (Math.abs(dx) >= FLY_THRESHOLD) {
      flyOut(dx > 0 ? 'right' : 'left')
    } else {
      // пружина назад
      resetStamps()
      card.style.transition = 'transform 0.25s ease'
      card.style.transform = ''
      window.setTimeout(() => {
        if (cardRef.current) cardRef.current.style.transition = ''
      }, 260)
    }
    e.currentTarget.releasePointerCapture?.(e.pointerId)
  }

  if (!top) return null

  return (
    <>
      <div className="swipe-deck">
        {showBehind && next && (
          <div className="swipe-card behind" aria-hidden="true">
            <RecipeCardView
              recipe={next}
              amounts={amountsByRecipe[next.id] ?? {}}
              ingredientNames={ingredientNames}
              variant="deck"
              scale={scaleFor?.(next, 1)}
              people={people}
            />
          </div>
        )}
        <div
          key={top.id}
          ref={cardRef}
          className="swipe-card"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <div ref={rightStampRef} className="swipe-stamp stamp-like">{stampRight}</div>
          <div ref={leftStampRef} className="swipe-stamp stamp-dislike">{stampLeft}</div>
          <RecipeCardView
            recipe={top}
            amounts={amountsByRecipe[top.id] ?? {}}
            ingredientNames={ingredientNames}
            variant="deck"
            scale={scaleFor?.(top, 0)}
            people={people}
          />
        </div>
      </div>
      <div className="swipe-actions">
        <button
          className="swipe-btn dislike"
          onClick={() => swipeRef.current('left')}
          disabled={!top || exitRef.current !== null}
          title={`${stampLeft} (←)`}
        >
          ✗
        </button>
        {undo && (
          <button
            className="swipe-btn"
            onClick={undo.onUndo}
            disabled={!undo.canUndo}
            title="Отменить последнее решение"
          >
            ↩
          </button>
        )}
        <button
          className="swipe-btn like"
          onClick={() => swipeRef.current('right')}
          disabled={!top || exitRef.current !== null}
          title={`${stampRight} (→)`}
        >
          ♥
        </button>
      </div>
    </>
  )
}
