import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { computeTargets, scaleTargetsForSlots, type Targets } from '../lib/nutrition'
import { type MealType, type SpeedMode } from '../lib/planner'
import { generatePlanLocal, savePlan, fetchRecipeRatings, MEAL_TYPE_LABELS, type GenerateOptions, type StoreSlug } from '../lib/planData'
import { DIET_LABELS, type DietType } from '../lib/diet'
import { equipmentEmojis } from '../lib/equipment'
import { errMsg } from '../lib/errMsg'

// Порядок слотов при генерации (PLAN3.md §7): перекус после обеда — как в 4-приёмной схеме
const SLOT_ORDER: MealType[] = ['breakfast', 'lunch', 'snack', 'dinner']
const ALL_SLOTS: MealType[] = ['breakfast', 'lunch', 'dinner', 'snack']

export default function PlanNew() {
  const navigate = useNavigate()
  const [userId, setUserId] = useState<string | null>(null)
  const [days, setDays] = useState(7)
  // выбранные приёмы пищи (чекбоксы вместо селекта 3/4/5); дефолт = текущие 3
  const [slots, setSlots] = useState<MealType[]>(['breakfast', 'lunch', 'dinner'])
  // человек в плане: порции ×N, покупки масштабируются, КБЖУ на человека
  const [people, setPeople] = useState(1)
  // «Повторы блюд»: undefined = без ограничения (default), 2 = до 2 раз, 1 = каждое блюдо один раз
  const [maxRepeats, setMaxRepeats] = useState<number | undefined>(undefined)
  // «Скорость готовки» (PLAN6.md §Г): undefined ≡ 'any' = без фильтра (default)
  const [speedMode, setSpeedMode] = useState<SpeedMode | undefined>(undefined)
  // «Без магазина» — по умолчанию (PLAN2.md §7): магазин — опция
  const [storeSlug, setStoreSlug] = useState<StoreSlug | null>(null)
  const [budget, setBudget] = useState<number | ''>('')
  const [excluded, setExcluded] = useState<string[]>([])
  const [profileDiet, setProfileDiet] = useState<DietType>('omnivore')
  // инвентарь пользователя; null = профиль ещё не загружен/нет строки (фильтр не задаём)
  const [profileEquipment, setProfileEquipment] = useState<string[] | null>(null)
  const [targets, setTargets] = useState<Targets | null>(null)
  const [profileBudget, setProfileBudget] = useState<number | null>(null)
  const [ratedCount, setRatedCount] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    ;(async () => {
      const { data } = await supabase.auth.getSession()
      const user = data.session?.user
      if (!user) {
        navigate('/login')
        return
      }
      setUserId(user.id)
      const { data: profile } = await supabase.from('profiles').select('*').eq('user_id', user.id).maybeSingle()
      if (profile) {
        setExcluded(profile.excluded_ingredient_ids ?? [])
        if (profile.diet_type) setProfileDiet(profile.diet_type as DietType)
        // [] = «не учитывается» (фильтр выключен) — легаси и «снял всё» одинаково
        setProfileEquipment(Array.isArray(profile.equipment) ? profile.equipment : [])
        setProfileBudget(profile.budget_per_day === null ? null : Number(profile.budget_per_day))
        setBudget(profile.budget_per_day === null ? '' : Number(profile.budget_per_day))
        if (profile.targets) setTargets(profile.targets as Targets)
        else if (profile.sex && profile.age && profile.height_cm && profile.weight_kg) {
          setTargets(
            computeTargets({
              sex: profile.sex,
              age: profile.age,
              height_cm: Number(profile.height_cm),
              weight_kg: Number(profile.weight_kg),
              activity: Number(profile.activity ?? 1.375),
              goal: profile.goal ?? 'maintain',
            }),
          )
        }
      }
      // для подсказки «Оцените рецепты в Ленте — план будет точнее. Оценено: N»
      const ratings = await fetchRecipeRatings().catch(() => null)
      if (ratings) setRatedCount(Object.keys(ratings).length)
    })().catch((e) => setError(errMsg(e)))
  }, [navigate])

  // порядок слотов: выбранные в SLOT_ORDER (breakfast, lunch, snack, dinner)
  const orderedSlots = SLOT_ORDER.filter((s) => slots.includes(s))
  const scaledTargets = targets ? scaleTargetsForSlots(targets, orderedSlots) : null
  const missedSlots = ALL_SLOTS.filter((s) => !slots.includes(s)).map((s) => MEAL_TYPE_LABELS[s])

  function toggleSlot(mt: MealType) {
    setSlots((prev) => (prev.includes(mt) ? prev.filter((s) => s !== mt) : [...prev, mt]))
  }

  async function generate() {
    if (!userId || !targets || orderedSlots.length === 0) return
    setBusy(true)
    setError('')
    try {
      const opts: GenerateOptions = {
        storeSlug,
        // свои рецепты участвуют в генерации наравне с публичными (PLAN6.md §3.2)
        userId,
        days,
        // легаси-параметр: при заданных slots планировщик использует их
        mealsPerDay: 3,
        slots: orderedSlots,
        people,
        dietType: profileDiet,
        // инвентарь профиля; null → undefined (нет профиля — фильтр не задаётся),
        // [] проходит как «фильтр выключен» (планировщик трактует пустой как выключенный)
        equipment: profileEquipment ?? undefined,
        // «Повторы блюд»: undefined = без ограничения (мягкий штраф планировщика)
        maxRepeats,
        // «Скорость готовки»: undefined ≡ 'any' — фильтра нет (PLAN6.md §Г)
        speedMode,
        // цель уже масштабирована под выбранные приёмы (PLAN3.md §2.3) —
        // в plans.targets попадают масштабированные значения
        targets: scaledTargets ?? targets,
        // в режиме без магазина планировщик бюджет игнорирует (planData его не передаёт)
        budgetPerDay: budget === '' ? undefined : budget,
        excludedIngredientIds: excluded,
        seed: Math.floor(Math.random() * 2 ** 31), // «Перегенерировать» = новый сид
      }
      const plan = await generatePlanLocal(opts)
      if (plan.items.length === 0) {
        setError(plan.warning ?? 'Не удалось собрать план')
        setBusy(false)
        return
      }
      const planId = await savePlan(userId, opts, plan)
      navigate(`/plan/${planId}`)
    } catch (e) {
      setError(errMsg(e))
      setBusy(false)
    }
  }

  return (
    <div className="card">
      <h1>Новый план</h1>

      <label htmlFor="days">Дней: {days}</label>
      <input id="days" type="range" min={3} max={14} value={days}
        onChange={(e) => setDays(Number(e.target.value))} />

      <label>Приёмы пищи</label>
      <div className="radio-pills">
        {ALL_SLOTS.map((mt) => (
          <label key={mt} className="radio-pill">
            <input type="checkbox" checked={slots.includes(mt)} onChange={() => toggleSlot(mt)} />
            {MEAL_TYPE_LABELS[mt]}
          </label>
        ))}
      </div>

      <label>На сколько человек</label>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <button
          className="btn secondary"
          type="button"
          aria-label="Меньше людей"
          disabled={people <= 1}
          onClick={() => setPeople((p) => Math.max(1, p - 1))}
        >
          −
        </button>
        <span style={{ fontWeight: 700, minWidth: 90, textAlign: 'center' }}>{people} чел</span>
        <button
          className="btn secondary"
          type="button"
          aria-label="Больше людей"
          disabled={people >= 6}
          onClick={() => setPeople((p) => Math.min(6, p + 1))}
        >
          +
        </button>
      </div>

      {scaledTargets && (
        <p className="muted">
          {slots.length === 4
            ? `Цель дня: ${scaledTargets.kcal} ккал`
            : `Цель дня: ${scaledTargets.kcal} ккал из ${targets?.kcal} — без ${missedSlots.join(', ')}`}
        </p>
      )}

      <label>Повторы блюд</label>
      <div className="radio-pills">
        <label className="radio-pill">
          <input type="radio" name="max-repeats" checked={maxRepeats === undefined}
            onChange={() => setMaxRepeats(undefined)} />
          Без ограничений (по умолчанию)
        </label>
        <label className="radio-pill">
          <input type="radio" name="max-repeats" checked={maxRepeats === 2}
            onChange={() => setMaxRepeats(2)} />
          До 2 раз
        </label>
        <label className="radio-pill">
          <input type="radio" name="max-repeats" checked={maxRepeats === 1}
            onChange={() => setMaxRepeats(1)} />
          Каждое блюдо — 1 раз
        </label>
      </div>

      <label>Скорость готовки</label>
      <div className="radio-pills">
        <label className="radio-pill">
          <input type="radio" name="speed" checked={speedMode === undefined || speedMode === 'any'}
            onChange={() => setSpeedMode(undefined)} />
          Смешанный (по умолчанию)
        </label>
        <label className="radio-pill">
          <input type="radio" name="speed" checked={speedMode === 'fast'}
            onChange={() => setSpeedMode('fast')} />
          Быстрый (до 15 мин)
        </label>
        <label className="radio-pill">
          <input type="radio" name="speed" checked={speedMode === 'normal'}
            onChange={() => setSpeedMode('normal')} />
          Обычный (до 45 мин)
        </label>
        <label className="radio-pill">
          <input type="radio" name="speed" checked={speedMode === 'slow'}
            onChange={() => setSpeedMode('slow')} />
          Ресторанный (45+ мин)
        </label>
      </div>

      <label>Магазин</label>
      <div className="radio-pills">
        <label className="radio-pill">
          <input type="radio" name="store" checked={storeSlug === null}
            onChange={() => setStoreSlug(null)} />
          Без магазина (только меню)
        </label>
        <label className="radio-pill">
          <input type="radio" name="store" checked={storeSlug === 'lenta'}
            onChange={() => setStoreSlug('lenta')} />
          Лента (Ростов-на-Дону)
        </label>
        <label className="radio-pill">
          <input type="radio" name="store" checked={storeSlug === 'vkusvill'}
            onChange={() => setStoreSlug('vkusvill')} />
          ВкусВилл
        </label>
      </div>

      {storeSlug !== null && (
        <>
          <label htmlFor="plan-budget">Бюджет в день, ₽ {profileBudget ? '(из профиля)' : '(необязательно)'}</label>
          <input id="plan-budget" type="number" min={0} step={10} value={budget}
            onChange={(e) => setBudget(e.target.value === '' ? '' : Number(e.target.value))}
            placeholder="например, 700" />
        </>
      )}

      <p className="muted">
        Из профиля: тип питания «{DIET_LABELS[profileDiet]}», нелюбимых: {excluded.length}
        {profileEquipment !== null &&
          `, инвентарь: ${profileEquipment.length > 0 ? `${equipmentEmojis(profileEquipment)} (${profileEquipment.length})` : 'не учитывается'}`}
        {targets ? `, цель ${scaledTargets?.kcal ?? targets.kcal} ккал/день на человека` : ''}. Изменить — на странице «Профиль».
      </p>

      {ratedCount !== null && (
        <p className="muted">
          Оцените рецепты в <Link to="/swipe">Ленте</Link> — план будет точнее. Оценено: {ratedCount}
        </p>
      )}

      {error && <p className="error-text">{error}</p>}
      {!targets && !busy && (
        <p className="muted">
          Цели КБЖУ не заданы. Заполните и сохраните{' '}
          <Link to="/profile">профиль</Link> (пол, возраст, рост, вес) — тогда кнопка станет активной.
        </p>
      )}
      <p>
        <button
          className="btn"
          onClick={generate}
          disabled={busy || !targets || orderedSlots.length === 0}
          title={
            !targets
              ? 'Сначала заполните профиль'
              : orderedSlots.length === 0
                ? 'Выберите хотя бы один приём пищи'
                : undefined
          }
        >
          {busy ? 'Генерируем план… (несколько секунд)' : 'Сгенерировать'}
        </button>
      </p>
      {orderedSlots.length === 0 && <p className="muted">Выберите хотя бы один приём пищи.</p>}
    </div>
  )
}
