// Генератор рациона (PLAN.md §8 + PLAN2.md §2): чистая функция, без сети — данные подаются на вход.
// (1) фильтрация рецептов по meal_type/exclusions/доступности (доступность и цены —
//     только в режиме с магазином; карты не переданы = режим «без магазина»);
//     дизлайк пользователя исключает рецепт, лайк повышает частоту предложения (вес 3);
// (2) жадный рандомизированный выбор по слотам (взвешенный по оценкам);
// (3) локальный поиск: до 2000 случайных замен одного слота при улучшении скора.
// ГПСЧ mulberry32 — план воспроизводим, «Перегенерировать» = новый сид.

import type { Targets } from './nutrition'
import { EQUIPMENT_LABELS } from './equipment'

export type MealType = 'breakfast' | 'lunch' | 'dinner' | 'snack'

export interface Recipe {
  id: string
  slug: string
  title: string
  meal_types: MealType[]
  servings: number
  minutes: number | null
  kcal: number
  protein: number
  fat: number
  carbs: number
  steps: string[]
  /** Требуемый инвентарь (подмножество Equipment); []/undefined = ничего не требует */
  equipment?: string[]
  /** Фото блюда (миграция 007): относительный путь '/recipes/<slug>.jpg'; null = нет фото
   *  (эмодзи-фолбэк). Фронт префиксует import.meta.env.BASE_URL (GitHub Pages в подпапке). */
  image_url?: string | null
  /** Автор (свои рецепты, PLAN6.md §3): is_public=false и author_id = uid владельца;
   *  у общих рецептов author_id null. */
  author_id?: string | null
}

export interface PlanItem {
  day: number
  slot: number
  recipe: Recipe
  servings: number
}

export interface PlanRequest {
  recipes: Recipe[]
  /** ingredientId → цена за 100 г в выбранном магазине (лучший матч), руб.
   *  undefined (карта не передана) = режим «без магазина» — цены не считаются вовсе. */
  ingredientPricePer100g?: Record<string, number | undefined>
  /** ingredientId → доступен ли в магазине (score>=0.5, available).
   *  undefined = режим «без магазина» — доступность ингредиентов не проверяется. */
  ingredientAvailable?: Record<string, boolean>
  excludedIngredientIds: string[]
  /** Инвентарь пользователя. undefined или [] = фильтр по инвентарю НЕ применяется
   *  (легаси-пользователи этапов 1–3 и «снял всё» не теряют планы). */
  equipment?: string[]
  /** recipeId → ingredientId → amount_g (на все порции рецепта) */
  recipeIngredients: Record<string, Record<string, number>>
  recipeServings: Record<string, number>
  days: number
  mealsPerDay: 3 | 4 | 5
  /** Порядок приёмов пищи; если не задан — из mealsPerDay (слоты 3/4/5 как сейчас) */
  slots?: MealType[]
  /** Человек в плане; оптимизация ведётся «на человека», servings в конце ×people */
  people?: number
  targets: Targets
  budgetPerDay?: number
  seed?: number
  /** ингредиент → грамм на 1 шт (покупки штучных товаров; яйца С1 ≈ 55 г/шт) */
  ingredientGramsPerPiece?: Record<string, number>
  /** ingredientId → название (для понятных сообщений о блокерах) */
  ingredientNames?: Record<string, string>
  /** recipeId → оценка пользователя; dislike исключает рецепт, like повышает частоту */
  recipeRatings?: Record<string, 'like' | 'dislike'>
  /** Жёсткий кап повторов: сколько раз ОДНО блюдо может встретиться во всём плане
   *  (undefined = без ограничения — работает только мягкий штраф за повторы из
   *  ≤3 предыдущих дней). Если для слота все кандидаты на капе, кап для этого слота
   *  смягчается, а в warning добавляется «Повторы превышены…» — план обязан собраться. */
  maxRepeats?: number
  /** Скорость готовки (PLAN6.md §Г); undefined ≡ 'any' — фильтр не применяется.
   *  minutes null → не fast, не slow, но normal-да. */
  speedMode?: SpeedMode
}

export type RecipeRating = 'like' | 'dislike'

/** Скорость готовки рациона (PLAN6.md §Г): fast ≤ 15 мин, normal ≤ 45 мин
 *  (рецепты без minutes считаются обычными), slow > 45 мин, any — без фильтра. */
export type SpeedMode = 'fast' | 'normal' | 'any' | 'slow'

export interface PlanResult {
  items: PlanItem[]
  warning?: string
}

/** Слоты по числу приёмов: 3 → завтрак/обед/ужин; 4 → + перекус после обеда; 5 → + перекус после ужина. */
export function slotsFor(mealsPerDay: 3 | 4 | 5): MealType[] {
  switch (mealsPerDay) {
    case 3:
      return ['breakfast', 'lunch', 'dinner']
    case 4:
      return ['breakfast', 'lunch', 'snack', 'dinner']
    case 5:
      return ['breakfast', 'lunch', 'snack', 'dinner', 'snack']
  }
}

// ГПСЧ с сидом (mulberry32) — план воспроизводим
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Стоимость порции рецепта в магазине: Σ amount_g/100 × цена за 100 г.
 *  Без карты цен (режим «без магазина») — всегда null. */
export function recipeCost(
  recipeId: string,
  req: PlanRequest,
  servings: number,
): number | null {
  if (req.ingredientPricePer100g === undefined) return null // режим без магазина — без цен
  const ings = req.recipeIngredients[recipeId]
  if (!ings) return null
  let total = 0
  for (const [ingId, amountG] of Object.entries(ings)) {
    const p100 = req.ingredientPricePer100g[ingId]
    if (p100 === undefined) return null // непокрытый ингредиент → рецепт не для этого магазина
    total += (amountG / 100) * p100
  }
  const servingsCount = req.recipeServings[recipeId] ?? 1
  return total / servingsCount * servings
}

/** Кандидаты слота: нужный meal_type, без исключённых ингредиентов, без дизлайков,
 *  инвентарь рецепта ⊆ инвентарь пользователя (если фильтр включён — req.equipment
 *  задан и непуст; иначе не проверяется), скорость готовки (req.speedMode — PLAN6.md §Г).
 *  Доступность в магазине проверяется только когда передана карта доступности
 *  (режим с магазином); без неё кандидат — каждый подходящий рецепт. */
export function filterCandidates(
  mealType: MealType,
  req: PlanRequest,
): Recipe[] {
  const excluded = new Set(req.excludedIngredientIds)
  const equipmentFilter = req.equipment !== undefined && req.equipment.length > 0
    ? new Set(req.equipment)
    : null
  const speed = req.speedMode ?? 'any'
  return req.recipes.filter((r) => {
    if (!r.meal_types.includes(mealType)) return false
    if (req.recipeRatings?.[r.id] === 'dislike') return false
    if (equipmentFilter && !(r.equipment ?? []).every((e) => equipmentFilter.has(e))) return false
    // speed-фильтр последним: «minutes null → не fast, не slow, но normal-да»
    if (speed !== 'any') {
      const m = r.minutes
      if (speed === 'fast' && !(m != null && m <= 15)) return false
      if (speed === 'normal' && !(m == null || m <= 45)) return false
      if (speed === 'slow' && !(m != null && m > 45)) return false
    }
    const ings = req.recipeIngredients[r.id]
    if (!ings) return false
    for (const ingId of Object.keys(ings)) {
      if (excluded.has(ingId)) return false
      if (req.ingredientAvailable !== undefined && !req.ingredientAvailable[ingId]) return false
    }
    return true
  })
}

/** Случайный выбор кандидата с весами: like = 3, прочие = 1.
 *  КБЖУ-скор остаётся главным критерием — веса влияют только на частоту
 *  предложения кандидата (жадная инициализация и замены локального поиска). */
function pickWeighted(
  pool: Recipe[],
  ratings: Record<string, RecipeRating> | undefined,
  rand: () => number,
): Recipe {
  if (!ratings) return pool[Math.floor(rand() * pool.length)]
  const weights = pool.map((r) => (ratings[r.id] === 'like' ? 3 : 1))
  const total = weights.reduce((s, w) => s + w, 0)
  let x = rand() * total
  for (let i = 0; i < pool.length; i++) {
    x -= weights[i]
    if (x <= 0) return pool[i]
  }
  return pool[pool.length - 1]
}

/** Отклонение дня от целей (§8): взвешенная сумма |Δ| + жёсткий штраф за выход макроса за ±15%. */
function dayNutritionScore(dayItems: PlanItem[], req: PlanRequest): number {
  const targets = req.targets
  const totals = { kcal: 0, protein: 0, fat: 0, carbs: 0 }
  for (const it of dayItems) {
    totals.kcal += it.recipe.kcal * it.servings
    totals.protein += it.recipe.protein * it.servings
    totals.fat += it.recipe.fat * it.servings
    totals.carbs += it.recipe.carbs * it.servings
  }
  const deltas = [
    Math.abs(totals.kcal - targets.kcal) / Math.max(1, targets.kcal),
    Math.abs(totals.protein - targets.protein) / Math.max(1, targets.protein),
    Math.abs(totals.fat - targets.fat) / Math.max(1, targets.fat),
    Math.abs(totals.carbs - targets.carbs) / Math.max(1, targets.carbs),
  ]
  let score = 0.4 * deltas[0] + 0.2 * deltas[1] + 0.2 * deltas[2] + 0.2 * deltas[3]
  // цель — каждый макрос в ±15%: штраф за каждый вылезший макрос доминирует над мелкими улучшениями
  for (const d of deltas) {
    if (d > 0.15) score += 1.0 + (d - 0.15)
  }
  return score
}

function dayCost(dayItems: PlanItem[], req: PlanRequest): number {
  return dayItems.reduce((sum, it) => sum + (recipeCost(it.recipe.id, req, it.servings) ?? 0), 0)
}

/** score плана: Σ дневных отклонений КБЖУ + бюджетные превышения (§8). */
function planScore(items: PlanItem[], req: PlanRequest): number {
  const slots = req.slots ?? slotsFor(req.mealsPerDay)
  let score = 0

  for (let day = 0; day < req.days; day++) {
    const dayItems = items.filter((it) => it.day === day)
    if (dayItems.length < slots.length) score += 10 * (slots.length - dayItems.length) // пустые слоты
    score += dayNutritionScore(dayItems, req)

    // бюджет учитываем только когда есть цены (режим с магазином); без цен бюджет игнорируется
    if (req.budgetPerDay && req.ingredientPricePer100g !== undefined) {
      const cost = dayCost(dayItems, req)
      if (cost > req.budgetPerDay) score += (cost - req.budgetPerDay) / req.budgetPerDay
    }
  }
  return score
}

/** Список покупок: агрегация граммовок + лучший товар + упаковки (§8). */
/** Агрегация need_g по ингредиентам плана (граммовка на все порции рецепта × фактор порций).
 *  Общая основа списка покупок: с магазином — плюс лучший товар и упаковки, без магазина — сама по себе. */
export function buildIngredientNeeds(
  items: PlanItem[],
  req: Pick<PlanRequest, 'recipeIngredients' | 'recipeServings'>,
): Map<string, number> {
  const need = new Map<string, number>()
  for (const it of items) {
    const ings = req.recipeIngredients[it.recipe.id]
    if (!ings) continue
    const factor = it.servings / (req.recipeServings[it.recipe.id] ?? 1)
    for (const [ingId, amountG] of Object.entries(ings)) {
      need.set(ingId, (need.get(ingId) ?? 0) + amountG * factor)
    }
  }
  return need
}

export interface ShoppingItem {
  ingredientId: string
  product: {
    id: string
    name: string
    price: number
    weight_g: number | null
    unit: string
    url: string | null
    image_url: string | null
  }
  needG: number
  qty: number
  priceTotal: number
}

export function buildShoppingList(
  items: PlanItem[],
  req: Pick<PlanRequest, 'recipeIngredients' | 'recipeServings' | 'ingredientGramsPerPiece'>,
  matchedProducts: Record<string, Array<PlanShoppingProduct>>,
): ShoppingItem[] {
  // 1. need_g по ингредиентам (общая агрегация — используется и в режиме без магазина)
  const need = buildIngredientNeeds(items, req)

  const out: ShoppingItem[] = []
  for (const [ingId, needG] of need) {
    const matches = matchedProducts[ingId] ?? []
    // лучший товар: score>=0.5 (уже отфильтровано), дешевле за 100 г, доступен
    const best = matches
      .filter((m) => m.weight_g && m.weight_g > 0 && m.available)
      .sort((a, b) => a.price / (a.weight_g ?? 1) - b.price / (b.weight_g ?? 1))[0]
    if (!best) continue

    // штучный товар (упаковка «10 шт»): need_g пересчитываем в штуки по
    // граммовке на единицу (яйца С1 ≈ 55 г/шт), иначе ceil(грамм/штук) даёт абсурд
    const gPerPiece = req.ingredientGramsPerPiece?.[ingId]
    const qty =
      best.unit === 'шт' && gPerPiece
        ? Math.ceil(needG / gPerPiece / (best.weight_g ?? 1))
        : Math.ceil(needG / (best.weight_g ?? 1))

    out.push({
      ingredientId: ingId,
      product: {
        id: best.id,
        name: best.name,
        price: best.price,
        weight_g: best.weight_g,
        unit: best.unit,
        url: best.url,
        image_url: best.image_url,
      },
      needG,
      qty,
      priceTotal: qty * best.price,
    })
  }
  return out.sort((a, b) => b.priceTotal - a.priceTotal)
}

export interface PlanShoppingProduct {
  id: string
  name: string
  price: number
  weight_g: number | null
  unit: string
  url: string | null
  image_url: string | null
  available: boolean
  score: number
}

/**
 * Диагностика пустого слота: какие ингредиенты чаще всего исключены/недоступны
 * в рецептах этого приёма пищи + какие единицы инвентаря отсутствуют
 * (если фильтр инвентаря включён — req.equipment задан и непуст).
 */
function blockersFor(
  mealType: MealType,
  req: PlanRequest,
): { ingredients: string[]; equipment: string[] } {
  const excluded = new Set(req.excludedIngredientIds)
  const equipmentFilter = req.equipment !== undefined && req.equipment.length > 0
    ? new Set(req.equipment)
    : null
  const counts = new Map<string, number>()
  const equipCounts = new Map<string, number>()
  for (const r of req.recipes) {
    if (!r.meal_types.includes(mealType)) continue
    if (equipmentFilter) {
      // частоты отсутствующих единиц инвентаря по рецептам этого приёма
      for (const e of r.equipment ?? []) {
        if (!equipmentFilter.has(e)) equipCounts.set(e, (equipCounts.get(e) ?? 0) + 1)
      }
    }
    const ings = req.recipeIngredients[r.id]
    if (!ings) continue
    const failed = new Set<string>()
    for (const ingId of Object.keys(ings)) {
      if (excluded.has(ingId)) failed.add(ingId)
      if (req.ingredientAvailable !== undefined && !req.ingredientAvailable[ingId]) failed.add(ingId)
    }
    for (const ingId of failed) counts.set(ingId, (counts.get(ingId) ?? 0) + 1)
  }
  const names = req.ingredientNames ?? {}
  const ingredients = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([id]) => names[id] ?? id)
  const equipment = [...equipCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([e]) => EQUIPMENT_LABELS[e as keyof typeof EQUIPMENT_LABELS] ?? e)
  return { ingredients, equipment }
}

/**
 * Основная функция генерации плана (§8).
 * Жадный рандомизированный выбор по слотам + локальный поиск: для КАЖДОГО ДНЯ
 * отдельно (дни независимы по КБЖУ) 2000 итераций случайных замен одного слота,
 * принимаем при улучшении дневного скора (КБЖУ + бюджет дня + штраф за повтор
 * рецепта из ≤3 предыдущих дней). 8 рестартов с разными потоками ГПСЧ.
 * maxRepeats (PLAN5.md §В.1): жёсткий глобальный кап повторов одного блюда —
 * жадный выбор пропускает рецепты на капе, замены в локальном поиске отклоняются;
 * когда все кандидаты слота на капе, кап для слота смягчается + warning.
 * Воспроизводимо по seed.
 */
export function generatePlan(req: PlanRequest): PlanResult {
  const slots = req.slots ?? slotsFor(req.mealsPerDay)
  const candidatesBySlot: Recipe[][] = slots.map((slotType) => filterCandidates(slotType, req))

  for (let i = 0; i < slots.length; i++) {
    if (candidatesBySlot[i].length === 0) {
      const blockers = blockersFor(slots[i], req)
      const why =
        blockers.ingredients.length > 0
          ? ` Чаще всего не хватает: ${blockers.ingredients.join(', ')}.`
          : ''
      // инвентарные блокеры — после списка нехватки продуктов (PLAN4 §2.2)
      const equipWhy =
        blockers.equipment.length > 0 ? ` Нужный инвентарь: ${blockers.equipment.join(', ')}.` : ''
      const hint =
        req.ingredientAvailable !== undefined
          ? 'Проверьте исключения в профиле или выберите другой магазин.'
          : 'Проверьте исключения в профиле.'
      // пусто из-за speedMode (PLAN6.md §Г): до speed-фильтра кандидаты были,
      // после — 0 → честная подсказка вместо «просто нет рецептов»
      const poolBeforeSpeed = filterCandidates(slots[i], { ...req, speedMode: 'any' })
      const speedWhy =
        poolBeforeSpeed.length > 0 ? ' Скорость: попробуйте режим «Смешанный».' : ''
      return {
        items: [],
        warning: `Нет доступных рецептов для приёма «${slots[i]}». ${hint}${why}${equipWhy}${speedWhy}`,
      }
    }
  }

  const RESTARTS = 4
  const MAX_ITER_PER_DAY = 2000
  let best: PlanItem[] = []
  let bestScore = Infinity
  // слоты, где жёсткий кап пришлось смягчить (все кандидаты уже на капе)
  const repeatedExhausted = new Set<number>()

  for (let restart = 0; restart < RESTARTS; restart++) {
    const rand = mulberry32((req.seed ?? 1) + restart * 7919)
    const items: PlanItem[] = []
    // глобальный счётчик использований рецепта (на весь план, обновляется при принятой замене)
    const usage = new Map<string, number>()
    const countOf = (id: string) => usage.get(id) ?? 0
    for (let day = 0; day < req.days; day++) {
      slots.forEach((_, slotIdx) => {
        // жадный рандомизированный: взвешенный выбор из кандидатов слота (like = ×3).
        // С капом повторов: рецепты на капе из пула исключаются; все на капе → кап
        // для этого слота смягчается (деградация, warning в конце)
        const pool = candidatesBySlot[slotIdx]
        const belowCap =
          req.maxRepeats === undefined ? pool : pool.filter((r) => countOf(r.id) < req.maxRepeats!)
        let chosen = belowCap
        if (belowCap.length === 0) {
          repeatedExhausted.add(slotIdx)
          chosen = pool
        }
        const recipe = pickWeighted(chosen, req.recipeRatings, rand)
        usage.set(recipe.id, countOf(recipe.id) + 1)
        items.push({ day, slot: slotIdx, recipe, servings: 1 })
      })
    }

    // локальный поиск по дням независимо
    for (let day = 0; day < req.days; day++) {
      const recentRecipes = new Set<string>()
      for (let d = Math.max(0, day - 3); d < day; d++) {
        for (const it of items) if (it.day === d) recentRecipes.add(it.recipe.id)
      }
      const dayItems = () => items.filter((it) => it.day === day)

      const dayScore = () => {
        const di = dayItems()
        let s = dayNutritionScore(di, req)
        // повтор рецепта из ≤3 предыдущих дней
        const seen = new Set<string>()
        for (const it of di) {
          if (recentRecipes.has(it.recipe.id) && !seen.has(it.recipe.id)) {
            s += 0.5
            seen.add(it.recipe.id)
          }
        }
        // бюджет дня — только когда есть цены (режим с магазином)
        if (req.budgetPerDay && req.ingredientPricePer100g !== undefined) {
          const cost = dayCost(di, req)
          if (cost > req.budgetPerDay) s += (cost - req.budgetPerDay) / req.budgetPerDay
        }
        return s
      }

      let curScore = dayScore()
      for (let iter = 0; iter < MAX_ITER_PER_DAY; iter++) {
        const slotIdx = Math.floor(rand() * slots.length)
        const pool = candidatesBySlot[slotIdx]
        const newRecipe = pickWeighted(pool, req.recipeRatings, rand)
        const newServings = rand() < 0.85 ? 1 : 2

        const target = items.find((it) => it.day === day && it.slot === slotIdx)
        if (!target) continue
        if (target.recipe.id === newRecipe.id && target.servings === newServings) continue
        // кап повторов: счётчик нового рецепта без целевого слота; если новый рецепт
        // на капе — замена отклоняется, ЕСЛИ только для слота не на капе ВСЕ кандидаты
        // (тогда кап для этого слота смягчается — берём любой, иначе план не собрался бы)
        if (req.maxRepeats !== undefined) {
          const cap = req.maxRepeats
          const usageExcl = (id: string) => countOf(id) - (target.recipe.id === id ? 1 : 0)
          if (usageExcl(newRecipe.id) >= cap && pool.every((r) => usageExcl(r.id) >= cap)) {
            repeatedExhausted.add(slotIdx)
          } else if (usageExcl(newRecipe.id) >= cap) {
            continue
          }
        }
        const prevRecipe = target.recipe
        const prevServings = target.servings
        target.recipe = newRecipe
        target.servings = newServings
        // счётчик глобальный по всему плану — обновляем при принятой замене
        usage.set(prevRecipe.id, countOf(prevRecipe.id) - 1)
        usage.set(newRecipe.id, countOf(newRecipe.id) + 1)

        const newScore = dayScore()
        if (newScore < curScore) {
          curScore = newScore
        } else {
          target.recipe = prevRecipe
          target.servings = prevServings
          usage.set(prevRecipe.id, countOf(prevRecipe.id) + 1)
          usage.set(newRecipe.id, countOf(newRecipe.id) - 1)
        }
      }
    }

    const score = planScore(items, req)
    if (score < bestScore) {
      bestScore = score
      best = items.map((it) => ({ ...it }))
    }
  }

  // предупреждения: деградация капа повторов + неидеальный КБЖУ (могут быть вместе)
  const warningParts: string[] = []
  if (repeatedExhausted.size > 0) {
    warningParts.push('Повторы превышены: не хватает уникальных рецептов.')
  }
  if (bestScore >= 0.5 * req.days) {
    warningParts.push('Не удалось идеально попасть в цели КБЖУ — показан лучший найденный вариант.')
  }
  const warning = warningParts.length > 0 ? warningParts.join(' ') : undefined
  // Люди: оптимизация была «на человека» (servings 1|2, бюджеты ₽/день на человека),
  // в финале порции масштабируются — buildShoppingList/buildIngredientNeeds едут автоматически
  const people = req.people ?? 1
  if (people > 1) best.forEach((it) => { it.servings *= people })
  return { items: best, warning }
}
