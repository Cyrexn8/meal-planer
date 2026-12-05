// Сбор данных из Supabase для планировщика и сохранение плана (PLAN.md §7, §8; PLAN2.md §3).
// Магазин — опция: storeSlug === null = режим «без магазина» (только меню + граммовки, без цен).
import { supabase } from './supabase'
import {
  buildIngredientNeeds,
  buildShoppingList,
  generatePlan,
  slotsFor,
  type MealType,
  type PlanItem,
  type PlanShoppingProduct,
  type Recipe,
  type RecipeRating,
  type SpeedMode,
} from './planner'
import { dietExcludedIngredientIds, type DietType } from './diet'
import type { Targets } from './nutrition'

export type StoreSlug = 'lenta' | 'vkusvill'

export interface IngredientRow {
  id: string
  slug: string
  name: string
  category: string
}

export interface MatchedProduct extends PlanShoppingProduct {}

export interface StoreData {
  storeId: string
  ingredientById: Record<string, IngredientRow>
  /** ingredientId → цена лучшего матча за 100 г */
  pricePer100g: Record<string, number | undefined>
  /** ingredientId → доступность (score>=0.5 + available) */
  available: Record<string, boolean>
  /** ingredientId → все матчи score>=0.5 (для списка покупок) */
  matchedProducts: Record<string, MatchedProduct[]>
  /** ingredientId → имя лучшего товара (для UI) */
  bestProductName: Record<string, string>
}

export interface RecipeBundle {
  recipes: Recipe[]
  /** recipeId → ingredientId → amount_g */
  recipeIngredients: Record<string, Record<string, number>>
  recipeServings: Record<string, number>
}

// select рецептов с фото и без (PLAN5.md §Б.1): до применения миграции 007 колонки
// image_url в БД нет — селект с ней падает целиком, поэтому при ошибке повторяем
// без фото (эмодзи-фолбэк), а не сносим генерацию/ленту/каталог.
// author_id есть с 001 — нужен каталогу для бейджа «Мой» и фильтра «Мои».
const RECIPES_SELECT = 'id,slug,title,meal_types,servings,minutes,kcal,protein,fat,carbs,steps,equipment,author_id'
const RECIPES_SELECT_PHOTO = `${RECIPES_SELECT},image_url`

/** Область видимости рецептов: публичные + свои (PLAN6.md §3.2).
 *  RLS «read recipes» (001) разрешает то же самое — фильтр тут для честного
 *  ограничения объёма выборки, не для безопасности. */
function ownOrPublic(userId?: string): string {
  return userId ? `is_public.eq.true,author_id.eq.${userId}` : 'is_public.eq.true'
}

export async function fetchRecipes(userId?: string): Promise<RecipeBundle> {
  let { data: recipes, error } = await supabase
    .from('recipes')
    .select(RECIPES_SELECT_PHOTO)
    .or(ownOrPublic(userId))
  if (error) {
    // миграция 007 не применена (колонки image_url нет) — повторяем без фото
    const retry = await supabase
      .from('recipes')
      .select(RECIPES_SELECT)
      .or(ownOrPublic(userId))
    recipes = retry.data as typeof recipes
    error = retry.error
  }
  if (error) throw error
  const { data: links, error: err2 } = await supabase
    .from('recipe_ingredients')
    .select('recipe_id,ingredient_id,amount_g')
  if (err2) throw err2

  const recipeIngredients: Record<string, Record<string, number>> = {}
  const recipeServings: Record<string, number> = {}
  for (const r of recipes ?? []) {
    recipeServings[r.id] = r.servings ?? 1
  }
  for (const l of links ?? []) {
    const m = (recipeIngredients[l.recipe_id] ??= {})
    m[l.ingredient_id] = Number(l.amount_g)
  }
  return {
    recipes: (recipes ?? []).map((r) => ({ ...r, equipment: r.equipment ?? [] })) as Recipe[],
    recipeIngredients,
    recipeServings,
  }
}

export async function fetchStoreData(slug: StoreSlug): Promise<StoreData> {
  const { data: stores, error } = await supabase
    .from('stores')
    .select('id')
    .eq('slug', slug)
    .limit(1)
  if (error) throw error
  const storeId = stores?.[0]?.id
  if (!storeId) throw new Error(`Магазин ${slug} не найден в базе`)

  const { data: ingredients, error: e1 } = await supabase
    .from('ingredients')
    .select('id,slug,name,category')
  if (e1) throw e1

  const { data: products, error: e2 } = await supabase
    .from('products')
    .select('id,name,price,weight_g,unit,url,image_url,available')
    .eq('store_id', storeId)
  if (e2) throw e2

  const { data: links, error: e3 } = await supabase
    .from('ingredient_products')
    .select('ingredient_id,product_id,score')
    .gte('score', 0.5)
  if (e3) throw e3

  const productById = new Map<string, (typeof products)[number]>()
  for (const p of products ?? []) productById.set(p.id, p)

  const ingredientById: Record<string, IngredientRow> = {}
  for (const ing of ingredients ?? []) ingredientById[ing.id] = ing as IngredientRow

  const matchedProducts: Record<string, MatchedProduct[]> = {}
  for (const l of links ?? []) {
    const p = productById.get(l.product_id)
    if (!p || !p.available) continue
    ;(matchedProducts[l.ingredient_id] ??= []).push({
      id: p.id,
      name: p.name,
      price: Number(p.price),
      weight_g: p.weight_g === null ? null : Number(p.weight_g),
      unit: p.unit,
      url: p.url,
      image_url: p.image_url,
      available: p.available,
      score: Number(l.score),
    })
  }

  const pricePer100g: Record<string, number | undefined> = {}
  const available: Record<string, boolean> = {}
  const bestProductName: Record<string, string> = {}
  for (const [ingId, matches] of Object.entries(matchedProducts)) {
    const withWeight = matches.filter((m) => m.weight_g && m.weight_g > 0)
    const best = withWeight.sort((a, b) => a.price / (a.weight_g ?? 1) - b.price / (b.weight_g ?? 1))[0]
    if (best) {
      pricePer100g[ingId] = (best.price / (best.weight_g ?? 1)) * 100
      available[ingId] = true
      bestProductName[ingId] = best.name
    }
  }
  for (const ing of ingredients ?? []) {
    available[ing.id] ??= false
  }

  return { storeId, ingredientById, pricePer100g, available, matchedProducts, bestProductName }
}
// Граммовка на 1 шт для штучных товаров (яйцо С1 ≈ 55 г) — общая для сохранения
// плана и пересчёта списка, чтобы оба пути считали qty одинаково
const INGREDIENT_GRAMS_PER_PIECE: Record<string, number> = { yaitsa: 55 }

// Данные магазина кэшируем на сессию: пересчёт списка покупок после каждой замены
// блюда иначе заново тянул бы ~1.5 тыс. товаров
const storeDataCache = new Map<StoreSlug, Promise<StoreData>>()

function fetchStoreDataCached(slug: StoreSlug): Promise<StoreData> {
  const cached = storeDataCache.get(slug)
  if (cached) return cached
  const pending = fetchStoreData(slug).catch((e) => {
    storeDataCache.delete(slug) // ошибку не кэшируем — следующая попытка сходит в БД
    throw e
  })
  storeDataCache.set(slug, pending)
  return pending
}

type ShoppingRow = {
  ingredient_id: string
  product_id: string | null
  need_g: number
  qty: number | null
  price_total: number | null
}

/** Строки списка покупок (без plan_id/checked): с магазином — товар и цены,
 *  без магазина — только граммовки. Единая логика для savePlan и пересчёта. */
function buildShoppingRows(
  items: PlanItem[],
  recipes: Pick<RecipeBundle, 'recipeIngredients' | 'recipeServings'>,
  storeData: StoreData | null,
): ShoppingRow[] {
  if (storeData === null) {
    const needs = buildIngredientNeeds(items, {
      recipeIngredients: recipes.recipeIngredients,
      recipeServings: recipes.recipeServings,
    })
    return [...needs.entries()].map(([ingredientId, needG]) => ({
      ingredient_id: ingredientId,
      product_id: null,
      need_g: Number(needG.toFixed(2)),
      qty: null,
      price_total: null,
    }))
  }
  const shopping = buildShoppingList(
    items,
    {
      recipeIngredients: recipes.recipeIngredients,
      recipeServings: recipes.recipeServings,
      ingredientGramsPerPiece: INGREDIENT_GRAMS_PER_PIECE,
    },
    storeData.matchedProducts,
  )
  return shopping.map((s) => ({
    ingredient_id: s.ingredientId,
    product_id: s.product.id,
    need_g: Number(s.needG.toFixed(2)),
    qty: s.qty,
    price_total: Number(s.priceTotal.toFixed(2)),
  }))
}

/** Пересчёт списка покупок плана после изменения меню (замена блюда в PlanView).
 *  Полностью заменяет строки shopping_list_items плана, сохраняя отметки «взято»
 *  (checked) по ingredient_id. Порядок: сначала вставка новых строк, потом удаление
 *  старых — при сбое вставки старый список остаётся целым. */
export async function rebuildShoppingList(
  planId: string,
  items: PlanItem[],
  recipes: Pick<RecipeBundle, 'recipeIngredients' | 'recipeServings'>,
  storeSlug: StoreSlug | null,
): Promise<void> {
  const storeData = storeSlug === null ? null : await fetchStoreDataCached(storeSlug)
  const rows = buildShoppingRows(items, recipes, storeData)

  const { data: old, error: e1 } = await supabase
    .from('shopping_list_items')
    .select('id,ingredient_id,checked')
    .eq('plan_id', planId)
  if (e1) throw e1

  const checkedByIngredient = new Map<string, boolean>()
  for (const r of old ?? []) {
    if (r.ingredient_id) checkedByIngredient.set(r.ingredient_id, r.checked)
  }

  const payload = rows.map((r) => ({
    plan_id: planId,
    ...r,
    checked: checkedByIngredient.get(r.ingredient_id) ?? false,
  }))
  if (payload.length > 0) {
    const { error: e2 } = await supabase.from('shopping_list_items').insert(payload)
    if (e2) throw e2
  }

  const oldIds = (old ?? []).map((r) => r.id)
  if (oldIds.length > 0) {
    const { error: e3 } = await supabase.from('shopping_list_items').delete().in('id', oldIds)
    if (e3) {
      throw new Error(
        `новые строки записаны, старые удалить не удалось (${e3.message}) — в списке покупок возможны дубли`,
      )
    }
  }
}

export interface GenerateOptions {
  /** slug магазина; null = режим «без магазина» (fetchStoreData не вызывается, бюджет не передаётся) */
  storeSlug: StoreSlug | null
  days: number
  mealsPerDay: 3 | 4 | 5
  /** Тип питания — автоматические исключения поверх excludedIngredientIds (default 'omnivore') */
  dietType?: DietType
  /** Человек в плане: порции ×N на выходе, оптимизация и цели — на человека (default 1) */
  people?: number
  /** Порядок приёмов пищи; undefined → mealsPerDay (легаси-поведение 3/4/5) */
  slots?: MealType[]
  /** Инвентарь пользователя из profiles.equipment; undefined/[] = фильтр по инвентарю
   *  не применяется (легаси-пользователи и «снял всё») */
  equipment?: string[]
  /** Жёсткий кап повторов одного блюда во всём плане (undefined = без ограничения);
   *  пишется в plans.max_repeats при сохранении (миграция 008) */
  maxRepeats?: number
  /** Скорость готовки рациона (PLAN6.md §Г, миграция 009): фильтр планировщика
   *  по minutes; undefined ≡ 'any'. Пишется в plans.speed_mode при сохранении. */
  speedMode?: SpeedMode
  /** uid пользователя — чтобы генерация видела СВОИ рецепты вместе с публичными
   *  (PLAN6.md §3.2); undefined = только публичные (планировщик-тест и легаси). */
  userId?: string
  targets: Targets
  budgetPerDay?: number
  excludedIngredientIds: string[]
  seed?: number
}

export interface GeneratedPlan {
  items: PlanItem[]
  warning?: string
  recipes: RecipeBundle
  storeData: StoreData | null
}

// ==== Оценки рецептов (свайпы) — RLS сам ограничивает строки текущим пользователем ====

/** recipeId → оценка текущего пользователя. */
export async function fetchRecipeRatings(): Promise<Record<string, RecipeRating>> {
  const { data, error } = await supabase.from('recipe_ratings').select('recipe_id,rating')
  if (error) throw error
  const out: Record<string, RecipeRating> = {}
  for (const row of data ?? []) out[row.recipe_id as string] = row.rating as RecipeRating
  return out
}

/** Сохранить/перезаписать оценку (свайп в ленте или кнопка в каталоге). */
export async function saveRecipeRating(recipeId: string, rating: RecipeRating): Promise<void> {
  const { data } = await supabase.auth.getSession()
  const userId = data.session?.user.id
  if (!userId) throw new Error('Нет активной сессии — оценка не сохранена')
  const { error } = await supabase
    .from('recipe_ratings')
    .upsert(
      { user_id: userId, recipe_id: recipeId, rating },
      { onConflict: 'user_id,recipe_id' },
    )
  if (error) throw error
}

/** Убрать оценку («отменить» в ленте / повторное нажатие в каталоге). */
export async function deleteRecipeRating(recipeId: string): Promise<void> {
  const { error } = await supabase.from('recipe_ratings').delete().eq('recipe_id', recipeId)
  if (error) throw error
}

/** ingredientId → название (в режиме без магазина storeData недоступен — имена нужны
 *  для понятных сообщений планировщика о блокерах). */
export async function fetchIngredientNames(): Promise<Record<string, string>> {
  const { data, error } = await supabase.from('ingredients').select('id,name')
  if (error) throw error
  return Object.fromEntries((data ?? []).map((i) => [i.id, i.name]))
}

/** Все ингредиенты (id,slug,name,category) — для diet-исключений в storeless-режиме
 *  (в store-режиме берутся из storeData.ingredientById, второй fetch не делается). */
export async function fetchAllIngredients(): Promise<IngredientRow[]> {
  const { data, error } = await supabase.from('ingredients').select('id,slug,name,category')
  if (error) throw error
  return (data ?? []) as IngredientRow[]
}

export interface IngredientWithNutrition extends IngredientRow {
  kcal: number
  protein: number
  fat: number
  carbs: number
}

/** Все ингредиенты с per100-составом (колонки из 001) — карта для RecipeEditor:
 *  живой расчёт КБЖУ своих рецептов на клиенте (computeRecipeKbju, PLAN6.md §3.3). */
export async function fetchIngredientsWithNutrition(): Promise<IngredientWithNutrition[]> {
  const { data, error } = await supabase
    .from('ingredients')
    .select('id,slug,name,category,kcal,protein,fat,carbs')
  if (error) throw error
  return (data ?? []) as IngredientWithNutrition[]
}

/** Генерация плана локально (без записи в БД) — для предпросмотра и сохранения.
 *  Оценки рецептов подтягиваются здесь всегда: страницам не нужно об этом думать. */
export async function generatePlanLocal(opts: GenerateOptions): Promise<GeneratedPlan> {
  const [recipesBundle, storeData] = await Promise.all([
    fetchRecipes(opts.userId),
    opts.storeSlug === null ? Promise.resolve(null) : fetchStoreData(opts.storeSlug),
  ])
  const ingredientNames =
    storeData !== null
      ? Object.fromEntries(Object.entries(storeData.ingredientById).map(([id, ing]) => [id, ing.name]))
      : await fetchIngredientNames()
  // diet-исключения поверх ручных: в store-режиме ингредиенты уже есть в storeData,
  // второй fetch не нужен
  const allIngredients = storeData !== null
    ? Object.values(storeData.ingredientById)
    : await fetchAllIngredients()
  const excludedIngredientIds = [
    ...new Set([...opts.excludedIngredientIds, ...dietExcludedIngredientIds(allIngredients, opts.dietType ?? 'omnivore')]),
  ]
  // без магазина карты цен/доступности не передаются (undefined) — планировщик сам
  // переключается в storeless: не фильтрует по доступности и не считает цены/бюджет
  const result = generatePlan({
    recipes: recipesBundle.recipes,
    ingredientPricePer100g: storeData?.pricePer100g,
    ingredientAvailable: storeData?.available,
    excludedIngredientIds,
    recipeIngredients: recipesBundle.recipeIngredients,
    recipeServings: recipesBundle.recipeServings,
    days: opts.days,
    mealsPerDay: opts.mealsPerDay,
    slots: opts.slots,
    people: opts.people,
    // инвентарь пользователя: []/undefined планировщик трактует как «фильтр выключен»
    equipment: opts.equipment,
    // жёсткий кап повторов (undefined = без ограничения, работает мягкий штраф)
    maxRepeats: opts.maxRepeats,
    // скорость готовки (undefined ≡ 'any' — фильтра нет)
    speedMode: opts.speedMode,
    targets: opts.targets,
    // бюджет имеет смысл только с ценами; без магазина планировщик его игнорирует
    budgetPerDay: storeData === null ? undefined : opts.budgetPerDay,
    seed: opts.seed,
    ingredientNames,
    // нет таблицы оценок (миграция 003 ещё не применена) → работаем без них,
    // а не валим генерацию любого плана; о миграции громко говорит страница «Лента»
    recipeRatings: await fetchRecipeRatings().catch(() => ({})),
  })
  return {
    items: result.items,
    warning: result.warning,
    recipes: recipesBundle,
    storeData,
  }
}

/** Сохранение: plan + plan_items + shopping_list_items → id плана.
 *  Без магазина: store_id = null, в списке покупок только граммовки по ингредиентам
 *  (product_id/qty/price_total = null — после миграции 003 колонки nullable). */
export async function savePlan(userId: string, opts: GenerateOptions, plan: GeneratedPlan): Promise<string> {
  // plan_slots фиксируем в БД; meals_per_day — длина слотов (синхронно, легаси-планы
  // без plan_slots фронт восстанавливает через slotsFor(meals_per_day))
  const slots = opts.slots ?? slotsFor(opts.mealsPerDay)
  const { data: planRow, error } = await supabase
    .from('plans')
    .insert({
      user_id: userId,
      title: `План на ${opts.days} дн.`,
      start_date: new Date().toISOString().slice(0, 10),
      days: opts.days,
      meals_per_day: slots.length,
      people: opts.people ?? 1,
      plan_slots: slots,
      store_id: plan.storeData?.storeId ?? null,
      targets: { ...opts.targets, budget: opts.budgetPerDay ?? null },
      // кап повторов: пишем только когда задан — до применения миграции 008 планы
      // с настройкой «Без ограничений» (default) сохраняются без этой колонки
      ...(opts.maxRepeats !== undefined ? { max_repeats: opts.maxRepeats } : {}),
      // скорость готовки: пишем только когда задан не-дефолт ('any' ≡ null —
      // легаси-планы и «Смешанный» читаются одинаково; до миграции 009 дефолт
      // сохраняется без колонки — тот же паттерн, что у max_repeats)
      ...(opts.speedMode !== undefined && opts.speedMode !== 'any'
        ? { speed_mode: opts.speedMode }
        : {}),
    })
    .select('id')
    .single()
  if (error) throw error
  const planId = planRow.id as string

  if (plan.items.length > 0) {
    const { error: e2 } = await supabase.from('plan_items').insert(
      plan.items.map((it) => ({
        plan_id: planId,
        day: it.day,
        slot: it.slot,
        recipe_id: it.recipe.id,
        servings: it.servings,
      })),
    )
    if (e2) throw e2
  }

  // список покупок: с магазином — товары и цены, без магазина — только граммовки
  const rows = buildShoppingRows(plan.items, plan.recipes, plan.storeData)
  if (rows.length > 0) {
    const { error: e3 } = await supabase
      .from('shopping_list_items')
      .insert(rows.map((r) => ({ plan_id: planId, ...r })))
    if (e3) throw e3
  }
  return planId
}

export const MEAL_TYPE_LABELS: Record<MealType, string> = {
  breakfast: 'Завтрак',
  lunch: 'Обед',
  dinner: 'Ужин',
  snack: 'Перекус',
}

/** Подписи режимов «Скорость готовки» (PLAN6.md §Г) — бейдж в шапке PlanView. */
export const SPEED_MODE_LABELS: Record<Exclude<SpeedMode, 'any'>, string> = {
  fast: 'Быстрый',
  normal: 'Обычный',
  slow: 'Ресторанный',
}

/** In-place «Перегенерировать» (PLAN6.md §2.3, §5): пересобрать план НА МЕСТЕ —
 *  новый случайный сид, те же параметры (дни/слоты/люди/магазин/цели из плана —
 *  уже масштабированные/инвентарь/повторы/скорость). Позиции пишутся upsert'ом
 *  по констрейнту 006 (plan_id, day, slot) — days/slots те же, лишних строк нет;
 *  список покупок пересчитывается существующим rebuildShoppingList (checked
 *  сохраняется по ingredient_id). При warning/пустом результате план НЕ трогается:
 *  сообщение прокидывается исключением (UI покажет). Возвращает новые items. */
export async function regeneratePlan(planId: string, userId: string): Promise<PlanItem[]> {
  // 1. план (с фолбэком до новых колонок 008/009 — легаси-режим)
  let planRow: Record<string, unknown> | null = null
  let readErr: { message: string } | null = null
  {
    const { data, error } = await supabase
      .from('plans')
      .select('id,days,meals_per_day,people,plan_slots,store_id,targets,max_repeats,speed_mode')
      .eq('id', planId)
      .maybeSingle()
    if (!error) planRow = data
    else {
      const { data, error: e2 } = await supabase
        .from('plans')
        .select('id,days,meals_per_day,people,plan_slots,store_id,targets,max_repeats')
        .eq('id', planId)
        .maybeSingle()
      if (!e2) planRow = data
      else {
        const { data, error: e3 } = await supabase
          .from('plans')
          .select('id,days,meals_per_day,people,plan_slots,store_id,targets')
          .eq('id', planId)
          .maybeSingle()
        if (!e3) planRow = data
        else readErr = e3
      }
    }
  }
  if (readErr || !planRow) throw new Error(readErr?.message ?? 'План не найден')

  const days = planRow.days as number
  const mealsPerDay = (planRow.meals_per_day as 3 | 4 | 5) ?? 3
  const planSlots = (planRow.plan_slots as MealType[] | null) ?? null
  const people = (planRow.people as number) ?? 1
  const targets = planRow.targets as Targets & { budget?: number | null }
  const maxRepeats = (planRow.max_repeats as number | null) ?? undefined
  const speedMode = (planRow.speed_mode as SpeedMode | null) ?? undefined
  const storeId = planRow.store_id as string | null

  // 2. магазин (null = режим «без магазина») и профиль — те же входы, что у PlanNew
  let storeSlug: StoreSlug | null = null
  if (storeId) {
    const { data: store } = await supabase.from('stores').select('slug').eq('id', storeId).maybeSingle()
    storeSlug = ((store?.slug as StoreSlug) ?? 'lenta')
  }
  const { data: profile } = await supabase
    .from('profiles')
    .select('diet_type,excluded_ingredient_ids,equipment')
    .eq('user_id', userId)
    .maybeSingle()

  // 3. генерация с НОВЫМ случайным сидом (цели в plans.targets уже масштабированы
  //    под слоты — regeneratePlan их не трогает, как и PlanNew при генерации)
  const plan = await generatePlanLocal({
    storeSlug,
    userId,
    days,
    mealsPerDay,
    slots: planSlots ?? slotsFor(mealsPerDay),
    people,
    dietType: ((profile?.diet_type as DietType | undefined) ?? 'omnivore'),
    equipment: Array.isArray(profile?.equipment) ? (profile.equipment as string[]) : [],
    maxRepeats: maxRepeats ?? undefined,
    speedMode: speedMode ?? undefined,
    targets,
    budgetPerDay: (targets.budget ?? undefined) as number | undefined,
    excludedIngredientIds: ((profile?.excluded_ingredient_ids as string[] | undefined) ?? []),
    seed: Math.floor(Math.random() * 2 ** 31),
  })
  if (plan.items.length === 0 || plan.warning) {
    // план не трогаем — честное сообщение наверх (PLAN6.md §2.3.6)
    throw new Error(plan.warning ?? 'Не удалось пересобрать план')
  }

  // 4. пересохранение позиций: upsert по констрейнту 006 (plan_id, day, slot)
  const { error: upsertErr } = await supabase
    .from('plan_items')
    .upsert(
      plan.items.map((it) => ({
        plan_id: planId,
        day: it.day,
        slot: it.slot,
        recipe_id: it.recipe.id,
        servings: it.servings,
      })),
      { onConflict: 'plan_id,day,slot' },
    )
  if (upsertErr) throw upsertErr

  // 5. список покупок: существующая функция, checked сохраняется (фикс пользователя)
  await rebuildShoppingList(planId, plan.items, plan.recipes, storeSlug)
  return plan.items
}
