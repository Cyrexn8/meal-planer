// Просмотр плана (PLAN.md §8; люди/свайпы PLAN3.md §8): КБЖУ и цели — на человека,
// стоимость — на всех; «Заменить» и «Проверить свайпом» — свайп-деки в оверлее
// (механика в SwipeDeck). Оценки recipe_ratings здесь НЕ пишутся.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { slotsFor, type MealType, type PlanItem, type Recipe, type SpeedMode } from '../lib/planner'
import { MEAL_TYPE_LABELS, fetchIngredientNames, fetchAllIngredients, rebuildShoppingList, regeneratePlan, SPEED_MODE_LABELS, type StoreSlug } from '../lib/planData'
import type { RecipeRating } from '../lib/planner'
import { fetchRecipeRatings } from '../lib/planData'
import { dietExcludedIngredientIds, type DietType } from '../lib/diet'
import { recipeEmoji } from '../lib/recipeEmoji'
import { errMsg } from '../lib/errMsg'
import type { Targets } from '../lib/nutrition'
import SwipeDeck, { type SwipeDir } from '../components/SwipeDeck'
import RecipePicker from '../components/RecipePicker'

interface PlanRow {
  id: string
  days: number
  meals_per_day: number
  /** человек в плане (миграция 004; у легаси-планов колонка есть с default 1) */
  people: number
  /** порядок слотов; null у легаси-планов → slotsFor(meals_per_day) */
  plan_slots: MealType[] | null
  /** жёсткий кап повторов (миграция 008); null = без ограничения (легаси/дефолт) */
  max_repeats: number | null
  /** скорость готовки (миграция 009); null ≡ 'any' (легаси/дефолт «Смешанный») */
  speed_mode: SpeedMode | null
  store_id: string | null
  targets: Targets & { budget?: number | null }
}

const DAY_LABELS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']

/** ingredientId → цена за 100 г в магазине (лучший матч score>=0.5, дешевле за 100 г). */
async function fetchPriceMap(storeSlug: StoreSlug): Promise<Record<string, number | undefined>> {
  const { data: stores } = await supabase.from('stores').select('id').eq('slug', storeSlug).limit(1)
  const storeId = stores?.[0]?.id
  if (!storeId) return {}
  const { data: products } = await supabase
    .from('products')
    .select('id,price,weight_g')
    .eq('store_id', storeId)
  const { data: links } = await supabase
    .from('ingredient_products')
    .select('ingredient_id,product_id,score')
    .gte('score', 0.5)
  const byId = new Map<string, { price: number; weight_g: number | null }>()
  for (const p of products ?? []) {
    byId.set(p.id, { price: Number(p.price), weight_g: p.weight_g === null ? null : Number(p.weight_g) })
  }
  const map: Record<string, number | undefined> = {}
  for (const l of links ?? []) {
    const p = byId.get(l.product_id)
    if (!p || !p.weight_g || p.weight_g <= 0) continue
    const p100 = (p.price / p.weight_g) * 100
    if (map[l.ingredient_id] === undefined || p100 < (map[l.ingredient_id] ?? Infinity)) {
      map[l.ingredient_id] = p100
    }
  }
  return map
}

/** recipeId → ingredientId → amount_g для ВСЕХ рецептов (и для расчёта стоимости
 *  пунктов плана, и для фильтра альтернатив «Заменить» по диете/исключениям). */
async function fetchRecipeIngredients(): Promise<Record<string, Record<string, number>>> {
  const { data, error } = await supabase
    .from('recipe_ingredients')
    .select('recipe_id,ingredient_id,amount_g')
  if (error) return {}
  const out: Record<string, Record<string, number>> = {}
  for (const l of data ?? []) {
    ;(out[l.recipe_id] ??= {})[l.ingredient_id] = Number(l.amount_g)
  }
  return out
}

/** Все рецепты каталога (публичные + СВОИ — PLAN6.md §3.2) с фолбэком до миграции 007:
 *  колонки image_url нет → повторяем без неё (эмодзи-фолбэк), страницу не сносим. */
async function fetchAllRecipesSafe(userId: string): Promise<Recipe[]> {
  const scope = `is_public.eq.true,author_id.eq.${userId}`
  const withPhoto = await supabase
    .from('recipes')
    .select('id,slug,title,meal_types,servings,minutes,kcal,protein,fat,carbs,steps,equipment,image_url')
    .or(scope)
  if (!withPhoto.error) {
    return (withPhoto.data ?? []).map((r) => ({ ...r, equipment: r.equipment ?? [] })) as Recipe[]
  }
  const { data } = await supabase
    .from('recipes')
    .select('id,slug,title,meal_types,servings,minutes,kcal,protein,fat,carbs,steps,equipment')
    .or(scope)
  return (data ?? []).map((r) => ({ ...r, equipment: r.equipment ?? [] })) as Recipe[]
}

/** Тонкий прогресс-бар дня к цели (PLAN2.md §8): заполнение = min(100, факт/цель×100)%,
 *  цвет primary внутри коридора 85–115%, иначе янтарное предупреждение. */
function ProgressBar({ label, value, goal }: { label: string; value: number; goal: number }) {
  const ratio = goal > 0 ? value / goal : 1
  const width = Math.min(100, ratio * 100)
  const warn = ratio < 0.85 || ratio > 1.15
  return (
    <div className="progress-row">
      <span className="progress-label">{label}</span>
      <div className="progress" role="presentation">
        <div className={`progress-bar ${warn ? 'warn' : ''}`} style={{ width: `${width}%` }} />
      </div>
      <span className="progress-value">
        {Math.round(value)} / {Math.round(goal)}
      </span>
    </div>
  )
}

function servingsBadge(n: number): string {
  if (n === 1) return '×1 порция'
  return n < 5 ? `×${n} порции` : `×${n} порций`
}

/** Бейдж порций строки приёма: при people > 1 — «N порц. (по M на чел)» (PLAN5.md §В.3). */
function servingsBadgeFor(n: number, people: number): string {
  if (people > 1) {
    const perPerson = n / people
    return `${n} порц. (${perPerson} на чел)`
  }
  return servingsBadge(n)
}

interface SlotRef {
  day: number
  slot: number
}

export default function PlanView() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [uid, setUid] = useState<string | null>(null)
  const [plan, setPlan] = useState<PlanRow | null>(null)
  const [storeSlug, setStoreSlug] = useState<StoreSlug | null>(null)
  const [items, setItems] = useState<PlanItem[]>([])
  const [recipeIngredients, setRecipeIngredients] = useState<Record<string, Record<string, number>>>({})
  const [recipeServings, setRecipeServings] = useState<Record<string, number>>({})
  const [allRecipes, setAllRecipes] = useState<Recipe[]>([])
  const [ingredientNames, setIngredientNames] = useState<Record<string, string>>({})
  const [priceMap, setPriceMap] = useState<Record<string, number | undefined> | null>(null)
  const [ratings, setRatings] = useState<Record<string, RecipeRating>>({})
  // оверлей «Заменить»: RecipePicker — скролл-список с поиском (PLAN5.md §В.2)
  const [replaceSlot, setReplaceSlot] = useState<SlotRef | null>(null)
  // оверлей «Проверить свайпом»: последовательный обход всех слотов
  const [checkSlot, setCheckSlot] = useState<SlotRef | null>(null)
  const [checkDeck, setCheckDeck] = useState<Recipe[]>([])
  const [checkDone, setCheckDone] = useState<{ checked: number; replaced: number } | null>(null)
  // счётчик замен за текущий проход «Проверить свайпом» (инкремент при правых свайпах альтернатив)
  const [replacedCount, setReplacedCount] = useState(0)
  // исключения для дек альтернатив: диета профиля + ручные нелюбимые
  // (чтобы «Заменить» не предлагала блюда вне типа питания — PLAN3 §0.2/§0.4)
  const [deckExcludedIds, setDeckExcludedIds] = useState<Set<string>>(new Set())
  // инвентарь профиля для дек: пустой массив = фильтр не применяется (легаси/«снял всё»)
  const [deckEquipment, setDeckEquipment] = useState<string[]>([])
  const [error, setError] = useState('')
  // неблокирующее сообщение: блюдо заменено, но список покупок не пересчитался
  const [shopNotice, setShopNotice] = useState('')
  // актуальные позиции плана для пересчёта списка покупок: несколько замен подряд
  // могут случиться раньше ре-рендера, и state в этом случае отставал бы
  const itemsRef = useRef<PlanItem[]>([])
  // in-place «Перегенерировать» (PLAN6.md §5): busy + тост/ошибка
  const [regenBusy, setRegenBusy] = useState(false)
  const [regenNotice, setRegenNotice] = useState('')
  const [regenError, setRegenError] = useState('')
  useEffect(() => {
    itemsRef.current = items
  }, [items])

  useEffect(() => {
    if (!id) return
    let ignore = false
    ;(async () => {
      const { data: session } = await supabase.auth.getSession()
      if (!session.session) {
        if (!ignore) navigate('/login')
        return
      }
      const userId = session.session.user.id
      setUid(userId)
      // max_repeats (008) и speed_mode (009) появляются миграциями: до их применения
      // колонок нет — при ошибке селекта повторяем без них (легаси-режим), страница не сносится
      let planRow: Record<string, unknown> | null = null
      let readErr: { message: string } | null = null
      {
        const { data, error } = await supabase
          .from('plans')
          .select('id,days,meals_per_day,people,plan_slots,store_id,targets,max_repeats,speed_mode')
          .eq('id', id)
          .maybeSingle()
        if (!error) planRow = data
        else {
          const { data, error: e2 } = await supabase
            .from('plans')
            .select('id,days,meals_per_day,people,plan_slots,store_id,targets,max_repeats')
            .eq('id', id)
            .maybeSingle()
          if (!e2) planRow = data
          else {
            const { data, error: e3 } = await supabase
              .from('plans')
              .select('id,days,meals_per_day,people,plan_slots,store_id,targets')
              .eq('id', id)
              .maybeSingle()
            if (!e3) planRow = data
            else readErr = e3
          }
        }
      }
      if (readErr || !planRow) {
        if (!ignore) setError('План не найден или недоступен')
        return
      }
      if (ignore) return
      setPlan({
        ...(planRow as unknown as PlanRow),
        max_repeats: (planRow.max_repeats as number | null) ?? null,
        speed_mode: (planRow.speed_mode as SpeedMode | null) ?? null,
      })
      // план без магазина: store_id = null — «Магазин: …» не показываем и цены не тянем
      if (planRow.store_id) {
        const { data: store } = await supabase.from('stores').select('slug').eq('id', planRow.store_id).maybeSingle()
        const slug = ((store?.slug as StoreSlug) ?? 'lenta')
        setStoreSlug(slug)
        setPriceMap(await fetchPriceMap(slug))
      } else {
        setStoreSlug(null)
      }

      // recipes!inner join: image_url в join-селекте — с фолбэком до миграции 007
      const joinSelect = 'day,slot,servings,recipe_id,recipes!inner(id,slug,title,meal_types,servings,minutes,kcal,protein,fat,carbs,steps,equipment)'
      const joinSelectPhoto = 'day,slot,servings,recipe_id,recipes!inner(id,slug,title,meal_types,servings,minutes,kcal,protein,fat,carbs,steps,equipment,image_url)'
      let itemRows: Array<{ day: number; slot: number; servings: number }> | null = null
      {
        const { data, error } = await supabase
          .from('plan_items')
          .select(joinSelectPhoto)
          .eq('plan_id', id)
        if (!error) itemRows = data
        else {
          const { data, error: e2 } = await supabase
            .from('plan_items')
            .select(joinSelect)
            .eq('plan_id', id)
          if (e2) {
            if (!ignore) setError(e2.message)
            return
          }
          itemRows = data
        }
      }
      const mapped: PlanItem[] = (itemRows ?? []).map((row) => {
        const r = (row as unknown as { recipes: Recipe }).recipes
        return { day: row.day, slot: row.slot, servings: row.servings, recipe: r }
      })
      if (ignore) return
      setItems(mapped)

      const all = await fetchAllRecipesSafe(userId)
      if (ignore) return
      setAllRecipes(all)
      setRecipeServings(Object.fromEntries(all.map((r) => [r.id, r.servings ?? 1])))

      const [names, rt, allIngs, allRI, profile] = await Promise.all([
        fetchIngredientNames().catch(() => ({})),
        fetchRecipeRatings().catch(() => ({})),
        fetchAllIngredients().catch(() => []),
        fetchRecipeIngredients(),
        supabase
          .from('profiles')
          .select('diet_type,excluded_ingredient_ids,equipment')
          .eq('user_id', userId)
          .maybeSingle(),
      ])
      if (ignore) return
      setIngredientNames(names)
      setRatings(rt)
      setRecipeIngredients(allRI)
      const dietType = ((profile.data?.diet_type as DietType | undefined) ?? 'omnivore')
      setDeckExcludedIds(
        new Set([
          ...((profile.data?.excluded_ingredient_ids as string[] | undefined) ?? []),
          ...dietExcludedIngredientIds(allIngs, dietType),
        ]),
      )
      // инвентарь для дек альтернатив: [] / не задан = фильтр не применяется (PLAN4.md §5.6)
      const equipment = Array.isArray(profile.data?.equipment) ? (profile.data.equipment as string[]) : []
      setDeckEquipment(equipment)
    })().catch((e) => {
      if (!ignore) setError(errMsg(e))
    })
    return () => {
      ignore = true
    }
  }, [id, navigate])

  // слоты: план_slots из БД; у легаси-планов (null) — из meals_per_day
  const slots = useMemo(
    () => plan?.plan_slots ?? slotsFor(((plan?.meals_per_day ?? 3) as 3 | 4 | 5)),
    [plan],
  )
  const people = plan?.people ?? 1
  const totalSlots = (plan?.days ?? 0) * slots.length

  if (error) return <div className="card"><p className="error-text">{error}</p></div>
  if (!plan) return <div className="card"><p className="muted">Загрузка…</p></div>

  function portionCost(item: PlanItem): number | null {
    if (!priceMap) return null
    const ings = recipeIngredients[item.recipe.id]
    if (!ings) return null
    let total = 0
    for (const [ingId, amountG] of Object.entries(ings)) {
      const p100 = priceMap[ingId]
      if (p100 === undefined) return null
      total += (amountG / 100) * p100
    }
    const servings = recipeServings[item.recipe.id] ?? 1
    return (total / servings) * item.servings
  }

  function itemAt(day: number, slot: number): PlanItem | undefined {
    return items.find((it) => it.day === day && slot === it.slot)
  }

  /** Колода слота: альтернативы того же meal_type (не дизлайкнутые, не текущий,
   *  без ингредиентов вне диеты/исключений профиля, инвентарь ⊆ инвентаря пользователя —
   *  при непустом deckEquipment; сортировка по |Δkcal|; limit — максимум карточек,
   *  Infinity = все (RecipePicker сам обрежет до 50));
   *  prependCurrent — текущий первой карточкой (режим «Проверить свайпом»). */
  function deckFor(day: number, slot: number, prependCurrent: boolean, limit = 12): Recipe[] {
    const current = itemAt(day, slot)
    if (!current) return []
    const type = slots[slot]
    const equipmentFilter = deckEquipment.length > 0 ? new Set(deckEquipment) : null
    const alternatives = allRecipes
      .filter((r) => {
        if (r.meal_types.includes(type as MealType) === false) return false
        if (r.id === current.recipe.id) return false
        if (ratings[r.id] === 'dislike') return false // дизлайкнутые не предлагаем
        if (equipmentFilter && !(r.equipment ?? []).every((e) => equipmentFilter.has(e))) return false
        const ings = recipeIngredients[r.id]
        if (!ings) return false
        for (const ingId of Object.keys(ings)) {
          if (deckExcludedIds.has(ingId)) return false
        }
        return true
      })
      .sort((a, b) => Math.abs(a.kcal - current.recipe.kcal) - Math.abs(b.kcal - current.recipe.kcal))
      .slice(0, limit)
    if (!prependCurrent) return alternatives
    return [current.recipe, ...alternatives]
  }

  /** Запись замены в plan_items + state + пересчёт списка покупок.
   *  true = блюдо заменено в БД (ошибка пересчёта списка замену не отменяет). */
  async function applyReplaceAt(day: number, slot: number, recipe: Recipe): Promise<boolean> {
    if (!id) return false
    const { error: e } = await supabase
      .from('plan_items')
      .update({ recipe_id: recipe.id })
      .match({ plan_id: id, day, slot })
    if (e) {
      setError(e.message)
      return false
    }
    const nextItems = itemsRef.current.map((it) =>
      it.day === day && it.slot === slot ? { ...it, recipe } : it,
    )
    itemsRef.current = nextItems
    setItems(nextItems)
    // список покупок зависит от состава меню — пересчитываем целиком, сохраняя отметки «взято»
    try {
      await rebuildShoppingList(id, nextItems, { recipeIngredients, recipeServings }, storeSlug)
      setShopNotice('')
    } catch (err) {
      // меню уже заменено в БД — сообщаем отдельно, не снося страницу
      setShopNotice(
        `Блюдо заменено, но список покупок не обновился: ${errMsg(err)}. Откройте «Список покупок» и обновите страницу.`,
      )
    }
    return true
  }

  // ==== Оверлей «Заменить» (RecipePicker, PLAN5.md §В.2) ====
  function openReplace(day: number, slot: number) {
    setReplaceSlot({ day, slot })
  }

  // ==== In-place «Перегенерировать» (PLAN6.md §5): новый сид, те же параметры ====
  async function handleRegenerate() {
    if (!id || !uid || regenBusy) return
    setRegenBusy(true)
    setRegenError('')
    setRegenNotice('')
    try {
      const newItems = await regeneratePlan(id, uid)
      // regen items приходят со свежим recipes!inner-join'ом по join-селекту regeneratePlan
      itemsRef.current = newItems
      setItems(newItems)
      setRegenNotice('План пересобран — блюда и список покупок обновлены, отметки «взято» сохранены.')
    } catch (e) {
      // план не тронут — честное сообщение (warning планировщика или ошибка записи)
      setRegenError(errMsg(e))
    } finally {
      setRegenBusy(false)
    }
  }

  /** выбор строки в пикере: та же запись замены, что была у деки (applyReplaceAt
   *  пересчитывает список покупок — фикс пользователя, не трогать) */
  async function handlePickerSelect(day: number, slot: number, recipe: Recipe) {
    const ok = await applyReplaceAt(day, slot, recipe)
    if (!ok) return // ошибка уже показана; пикер остаётся открытым
    setReplaceSlot(null)
  }

  // ==== «Проверить свайпом»: последовательный обход всех слотов ====
  const checkIndex = checkSlot ? checkSlot.day * slots.length + checkSlot.slot : -1
  const checkPosition = checkIndex >= 0 ? checkIndex + 1 : 0

  function openCheck() {
    if (totalSlots === 0 || items.length === 0) return
    setCheckDone(null)
    const first = firstIncompleteSlot(0)
    if (first) {
      setCheckSlot(first)
      setCheckDeck(deckFor(first.day, first.slot, true))
    }
  }

  /** первый непустой слот с индексом >= from (день за днём, слот за слотом). */
  function firstIncompleteSlot(from: number): SlotRef | null {
    for (let i = from; i < totalSlots; i++) {
      const day = Math.floor(i / slots.length)
      const slot = i % slots.length
      if (itemAt(day, slot)) return { day, slot }
    }
    return null
  }

  function advanceCheck() {
    if (!checkSlot) return
    const nextIdx = checkSlot.day * slots.length + checkSlot.slot + 1
    const next = firstIncompleteSlot(nextIdx)
    if (next) {
      setCheckSlot(next)
      setCheckDeck(deckFor(next.day, next.slot, true))
    } else {
      setCheckSlot(null)
      setCheckDeck([])
      setCheckDone({ checked: totalSlots, replaced: replacedCount })
    }
  }

  // счётчик замен за текущий проход «Проверить свайпом» — см. useState наверху
  async function handleCheckSwipe(recipe: Recipe, dir: SwipeDir) {
    const ref = checkSlot
    if (!ref) return
    if (dir === 'left') {
      // пропустить карточку; дека кончилась → остаётся текущий, следующий слот
      if (checkDeck.length <= 1) {
        advanceCheck()
      } else {
        setCheckDeck(checkDeck.slice(1))
      }
      return
    }
    // вправо — подтвердить показанную карточку
    const current = itemAt(ref.day, ref.slot)
    if (current && recipe.id !== current.recipe.id) {
      const ok = await applyReplaceAt(ref.day, ref.slot, recipe)
      if (!ok) return
      setReplacedCount((n) => n + 1)
    }
    advanceCheck()
  }

  const targets = plan.targets
  // средняя стоимость дня — для сравнения с бюджетом на человека в шапке
  const dayCosts = Array.from({ length: plan.days }, (_, day) =>
    items
      .filter((it) => it.day === day)
      .reduce((s, it) => s + (portionCost(it) ?? 0), 0),
  )
  const hasAnyCost = priceMap !== null && items.length > 0 && items.every((it) => portionCost(it) !== null)
  const avgDayCost = hasAnyCost ? dayCosts.reduce((s, c) => s + c, 0) / plan.days : null

  return (
    <>
      <div className="card">
        <h1>
          План на {plan.days} дн.
          {people > 1 && <span className="badge badge-active" style={{ marginLeft: 10 }}>×{people} чел</span>}
        </h1>
        <p className="muted">
          Цель: {targets?.kcal} ккал/день на человека
          {plan.max_repeats != null && <> · повторы блюд: до {plan.max_repeats}</>}
          {/* скорость готовки (PLAN6.md §4): показываем только не-дефолт (null ≡ 'any') */}
          {plan.speed_mode != null && plan.speed_mode !== 'any' && (
            <> · скорость: {SPEED_MODE_LABELS[plan.speed_mode]}</>
          )}
          {/* бюджет и магазин имеют смысл только в режиме с магазином */}
          {storeSlug && targets?.budget
            ? people > 1 && avgDayCost !== null
              ? ` · ≈${Math.round(avgDayCost / people)} ₽/чел при бюджете ${targets.budget} ₽/день`
              : ` · Бюджет: ${targets.budget} ₽/день`
            : ''}
          {storeSlug && <> · Магазин: {storeSlug === 'vkusvill' ? 'ВкусВилл' : 'Лента'}</>}
        </p>
        <p>
          <button className="btn ghost" onClick={openCheck}>Проверить свайпом</button>{' '}
          <Link className="btn ghost" to={`/plan/${id}/list`}>Список покупок</Link>{' '}
          {/* in-place регенерация (PLAN6.md §5) вместо редиректа на /plan/new */}
          <button className="btn ghost" onClick={() => void handleRegenerate()} disabled={regenBusy}>
            {regenBusy ? 'Пересобираем…' : 'Перегенерировать'}
          </button>
        </p>
      </div>

      {shopNotice && (
        <div className="card">
          <p className="error-text" style={{ marginTop: 0 }}>{shopNotice}</p>
          <button className="btn small ghost" onClick={() => setShopNotice('')}>Понятно</button>
        </div>
      )}

      {regenNotice && (
        <div className="card">
          <p className="muted" style={{ marginTop: 0 }}>{regenNotice}</p>
          <button className="btn small ghost" onClick={() => setRegenNotice('')}>Понятно</button>
        </div>
      )}

      {regenError && (
        <div className="card">
          <p className="error-text" style={{ marginTop: 0 }}>Пересобрать не удалось (план не изменён): {regenError}</p>
          <button className="btn small ghost" onClick={() => setRegenError('')}>Понятно</button>
        </div>
      )}

      <div className="plans-grid">
        {Array.from({ length: plan.days }, (_, day) => {
          const dayItems = items.filter((it) => it.day === day)
          // КБЖУ дня — на человека (цель в targets уже на человека)
          const totals = dayItems.reduce(
            (acc, it) => ({
              kcal: acc.kcal + (it.recipe.kcal * it.servings) / people,
              protein: acc.protein + (it.recipe.protein * it.servings) / people,
              fat: acc.fat + (it.recipe.fat * it.servings) / people,
              carbs: acc.carbs + (it.recipe.carbs * it.servings) / people,
            }),
            { kcal: 0, protein: 0, fat: 0, carbs: 0 },
          )
          // стоимость — на всех (recipeCost уже включает масштабированные servings)
          const dayCost = dayItems.reduce((s, it) => s + (portionCost(it) ?? 0), 0)
          const hasCost = priceMap !== null && dayItems.length > 0 && dayItems.every((it) => portionCost(it) !== null)
          return (
            <div className="card" key={day}>
              <h2>
                День {day + 1} <span className="muted">· {DAY_LABELS[day % 7]}</span>{' '}
                <span className="muted">
                  · {Math.round(totals.kcal)} ккал
                  {hasCost ? ` · ≈${Math.round(dayCost)} ₽${people > 1 ? ' на всех' : ''}` : ''}
                </span>
              </h2>
              <ProgressBar label="ккал" value={totals.kcal} goal={targets?.kcal ?? 0} />
              <ProgressBar label="Белки" value={totals.protein} goal={targets?.protein ?? 0} />
              <ProgressBar label="Жиры" value={totals.fat} goal={targets?.fat ?? 0} />
              <ProgressBar label="Углеводы" value={totals.carbs} goal={targets?.carbs ?? 0} />
              {slots.map((slotType, slotIdx) => {
                const item = itemAt(day, slotIdx)
                if (!item) return <p key={slotIdx} className="muted">— пусто —</p>
                const cost = portionCost(item)
                const perPersonServings = item.servings / people
                return (
                  <div key={slotIdx} className="meal-row">
                    <span className="meal-emoji" aria-hidden="true">{recipeEmoji(item.recipe)}</span>
                    <div className="meal-main">
                      <div className="meal-title">
                        <span className="badge">{MEAL_TYPE_LABELS[slotType]}</span> {item.recipe.title}
                      </div>
                      <div className="meal-meta">
                        {/* чипы — КБЖУ порции на человека; множитель — бейджем при perPerson > 1 */}
                        <span className="chip chip-kcal">
                          {Math.round((item.recipe.kcal * item.servings) / people)} ккал
                        </span>
                        <span className="chip chip-protein">
                          Б {Math.round((item.recipe.protein * item.servings) / people)} г
                        </span>
                        <span className="chip chip-fat">
                          Ж {Math.round((item.recipe.fat * item.servings) / people)} г
                        </span>
                        <span className="chip chip-carbs">
                          У {Math.round((item.recipe.carbs * item.servings) / people)} г
                        </span>
                        {perPersonServings > 1 && (
                          <span className="badge badge-active">
                            {servingsBadgeFor(item.servings, people)}
                          </span>
                        )}
                        {cost !== null && (
                          <span className="chip">
                            ≈{Math.round(cost)} ₽{people > 1 ? ' на всех' : ''}
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      className="btn small ghost"
                      onClick={() => openReplace(day, slotIdx)}
                    >
                      Заменить
                    </button>
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>

      {/* Оверлей «Заменить»: RecipePicker — скролл-список с поиском (PLAN5.md §В.2) */}
      {replaceSlot && (
        <RecipePicker
          title={`Заменить · День ${replaceSlot.day + 1} · ${MEAL_TYPE_LABELS[slots[replaceSlot.slot]]}`}
          recipes={deckFor(replaceSlot.day, replaceSlot.slot, false, Infinity)}
          currentRecipeId={itemAt(replaceSlot.day, replaceSlot.slot)?.recipe.id ?? ''}
          slotServings={itemAt(replaceSlot.day, replaceSlot.slot)?.servings}
          people={people}
          onSelect={(recipe) => {
            const ref = replaceSlot
            if (!ref) return
            void handlePickerSelect(ref.day, ref.slot, recipe)
          }}
          onClose={() => setReplaceSlot(null)}
        />
      )}

      {/* Оверлей «Проверить свайпом»: день за днём, слот за слотом */}
      {checkSlot && (
        <div className="picker-overlay">
          <div className="picker-head">
            <strong>
              День {checkSlot.day + 1} · {MEAL_TYPE_LABELS[slots[checkSlot.slot]]} · {checkPosition} из {totalSlots}
            </strong>
            <button
              className="btn small ghost"
              onClick={() => {
                setCheckSlot(null)
                setCheckDeck([])
                setCheckDone({ checked: checkIndex, replaced: replacedCount })
              }}
            >
              Прервать
            </button>
          </div>
          {checkDeck.length === 0 ? (
            <div className="card" style={{ textAlign: 'center', maxWidth: 480 }}>
              <p style={{ marginTop: 0 }}>Остаётся текущее блюдо.</p>
              <button className="btn" onClick={advanceCheck}>Дальше</button>
            </div>
          ) : (
            <SwipeDeck
              recipes={checkDeck}
              amountsByRecipe={recipeIngredients}
              ingredientNames={ingredientNames}
              stampRight="Подходит ✓"
              stampLeft="Дальше ✗"
              onSwipe={(recipe, dir) => void handleCheckSwipe(recipe, dir)}
              keyboard
              showBehind={false}
              // масштаб порций — только карточка ТЕКУЩЕГО рецепта слота (PLAN5.md §В.3);
              // альтернативы показываются «как в книге» — совпадение по id, дека срезается
              scaleFor={(r) => {
                if (!checkSlot) return undefined
                const cur = itemAt(checkSlot.day, checkSlot.slot)
                return cur && r.id === cur.recipe.id
                  ? { perRecipeServings: cur.recipe.servings, totalServings: cur.servings }
                  : undefined
              }}
              people={people}
            />
          )}
        </div>
      )}

      {/* Сводка после проверки */}
      {checkDone && (
        <div className="picker-overlay">
          <div className="card" style={{ textAlign: 'center', maxWidth: 480 }}>
            <h1 style={{ marginTop: 0 }}>Проверка завершена</h1>
            <p>
              Проверено {checkDone.checked} приёмов · замен {checkDone.replaced}
            </p>
            <button
              className="btn"
              onClick={() => {
                setCheckDone(null)
                setReplacedCount(0)
              }}
            >
              Готово
            </button>
          </div>
        </div>
      )}
      {error && <div className="card"><p className="error-text">{error}</p></div>}
    </>
  )
}
