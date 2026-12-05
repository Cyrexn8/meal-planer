// Онбординг-визард при первой регистрации (PLAN3.md §5; PLAN4.md §5.2): тип питания →
// кухонный инвентарь → нелюбимые продукты → данные/цель → бюджет (5 шагов).
// Upsert в profiles после КАЖДОГО шага — прогресс не теряется при перезагрузке;
// профиль-строка создаётся на шаге 1 ({ user_id, diet_type }).
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { computeTargets, type Goal, type Sex } from '../lib/nutrition'
import { dietExcludedIngredientIds, DIET_LABELS, SUGGESTED_DISLIKED_SLUGS, type DietType } from '../lib/diet'
import type { IngredientRow } from '../lib/planData'
import IngredientPicker from '../components/IngredientPicker'
import EquipmentPicker from '../components/EquipmentPicker'
import { ACTIVITIES } from './Profile'

const DIET_OPTIONS: Array<{ value: DietType; emoji: string; hint: string }> = [
  { value: 'omnivore', emoji: '🍽️', hint: 'Без ограничений' },
  { value: 'pescatarian', emoji: '🐟', hint: 'Рыба и морепродукты — можно, мясо — нет' },
  { value: 'vegetarian', emoji: '🥕', hint: 'Без мяса и рыбы' },
  { value: 'vegan', emoji: '🌱', hint: 'Только растительные продукты' },
]

export default function Onboarding() {
  const navigate = useNavigate()
  const [step, setStep] = useState(1)
  const [userId, setUserId] = useState<string | null>(null)
  const [ingredients, setIngredients] = useState<IngredientRow[]>([])
  const [busy, setBusy] = useState(false)
  const [errorText, setErrorText] = useState('')

  // шаг 1
  const [diet, setDiet] = useState<DietType | null>(null)
  // шаг 2: по умолчанию предвыбрана плита (базовый минимум большинства кухонь);
  // снять всё = «инвентарь не учитывается» — честно и подписано (PLAN4.md §0, §5.2)
  const [equipment, setEquipment] = useState<string[]>(['stove'])
  // шаг 3
  const [excluded, setExcluded] = useState<string[]>([])
  const [showPicker, setShowPicker] = useState(false)
  // шаг 4
  const [sex, setSex] = useState<Sex>('m')
  const [age, setAge] = useState(30)
  const [heightCm, setHeightCm] = useState(175)
  const [weightKg, setWeightKg] = useState(75)
  const [activity, setActivity] = useState(1.375)
  const [goal, setGoal] = useState<Goal>('maintain')
  // шаг 5
  const [budget, setBudget] = useState('')

  // Загрузка существующего профиля — перезагрузка в середине визарда не теряет прогресс
  useEffect(() => {
    let ignore = false
    ;(async () => {
      const { data } = await supabase.auth.getSession()
      if (ignore) return
      const user = data.session?.user
      if (!user) {
        navigate('/login')
        return
      }
      setUserId(user.id)
      const [{ data: profile }, { data: ings }] = await Promise.all([
        supabase.from('profiles').select('*').eq('user_id', user.id).maybeSingle(),
        supabase.from('ingredients').select('id,slug,name,category').order('name'),
      ])
      if (ignore) return
      setIngredients((ings ?? []) as IngredientRow[])
      if (profile) {
        if (profile.diet_type) setDiet(profile.diet_type as DietType)
        // инвентарь: точное восстановление сохранённого (включая [] = «не учитывается»)
        if (Array.isArray(profile.equipment)) setEquipment(profile.equipment)
        if (Array.isArray(profile.excluded_ingredient_ids)) setExcluded(profile.excluded_ingredient_ids)
        if (profile.sex) setSex(profile.sex as Sex)
        if (profile.age != null) setAge(Number(profile.age))
        if (profile.height_cm != null) setHeightCm(Number(profile.height_cm))
        if (profile.weight_kg != null) setWeightKg(Number(profile.weight_kg))
        if (profile.activity != null) setActivity(Number(profile.activity))
        if (profile.goal) setGoal(profile.goal as Goal)
        if (profile.budget_per_day != null) setBudget(String(profile.budget_per_day))
      }
    })().catch((e) => {
      if (!ignore) setErrorText(String(e))
    })
    return () => {
      ignore = true
    }
  }, [navigate])

  const suggested = useMemo(
    () =>
      SUGGESTED_DISLIKED_SLUGS.map((slug) => ingredients.find((i) => i.slug === slug)).filter(
        (i): i is IngredientRow => Boolean(i),
      ),
    [ingredients],
  )
  const dietExcludedCount = useMemo(
    () => dietExcludedIngredientIds(ingredients, diet ?? 'omnivore').length,
    [ingredients, diet],
  )
  const computed = useMemo(
    () => computeTargets({ sex, age, height_cm: heightCm, weight_kg: weightKg, activity, goal }),
    [sex, age, heightCm, weightKg, activity, goal],
  )

  function toggleExcluded(id: string) {
    const set = new Set(excluded)
    if (set.has(id)) set.delete(id)
    else set.add(id)
    setExcluded([...set])
  }

  async function upsertProfile(patch: Record<string, unknown>): Promise<boolean> {
    if (!userId) return false
    setBusy(true)
    setErrorText('')
    const { error } = await supabase
      .from('profiles')
      .upsert({ user_id: userId, ...patch, updated_at: new Date().toISOString() })
    setBusy(false)
    if (error) {
      setErrorText(error.message)
      return false
    }
    return true
  }

  async function pickDiet(value: DietType) {
    setDiet(value)
    await upsertProfile({ diet_type: value })
  }

  // шаг 2 → 3: инвентарь сохраняется всегда (Далее = сохранить; «Пропустить» не нужен —
  // предвыбор осмысленный, а пустой выбор = фильтр выключен, это подписано)
  async function nextFromStep2() {
    if (await upsertProfile({ equipment })) setStep(3)
  }

  async function nextFromStep3() {
    if (await upsertProfile({ excluded_ingredient_ids: excluded })) setStep(4)
  }

  async function nextFromStep4() {
    if (
      await upsertProfile({
        sex,
        age,
        height_cm: heightCm,
        weight_kg: weightKg,
        activity,
        goal,
      })
    ) {
      setStep(5)
    }
  }

  async function finish() {
    const value = budget === '' ? null : Number(budget)
    if (await upsertProfile({ budget_per_day: value })) navigate('/plan/new')
  }

  return (
    <div className="card" style={{ maxWidth: 640 }}>
      <h1>Настройка профиля</h1>
      <p className="muted">
        Шаг {step} из 5 —{' '}
        {step === 1
          ? 'тип питания'
          : step === 2
            ? 'кухня'
            : step === 3
              ? 'нелюбимые продукты'
              : step === 4
                ? 'данные и цель'
                : 'бюджет'}
      </p>
      {errorText && <p className="error-text">Ошибка: {errorText}</p>}

      {step === 1 && (
        <>
          <h2>Как вы питаетесь?</h2>
          <p className="muted">Продукты, которые не подходят к вашему типу питания, автоматически не попадут в план.</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 10 }}>
            {DIET_OPTIONS.map((o) => (
              <label key={o.value} className="radio-pill diet-card">
                <input
                  type="radio"
                  name="onb-diet"
                  checked={diet === o.value}
                  onChange={() => void pickDiet(o.value)}
                />
                <span style={{ fontSize: '1.4rem' }} aria-hidden="true">
                  {o.emoji}
                </span>
                <span>{DIET_LABELS[o.value]}</span>
                <span className="diet-hint">{o.hint}</span>
              </label>
            ))}
          </div>
          {diet !== null && diet !== 'omnivore' && ingredients.length > 0 && (
            <p className="muted">
              {DIET_LABELS[diet]}: автоматически исключаются {dietExcludedCount} продуктов.
            </p>
          )}
          <p>
            <button className="btn" disabled={diet === null || busy} onClick={() => setStep(2)}>
              Далее
            </button>
          </p>
        </>
      )}

      {step === 2 && (
        <>
          <h2>Что есть на кухне?</h2>
          <p className="muted">Рецепты, требующие недоступного инвентаря, не будут попадать в план.</p>
          <EquipmentPicker value={equipment} onChange={setEquipment} />
          <p style={{ display: 'flex', gap: 10 }}>
            <button className="btn secondary" disabled={busy} onClick={() => setStep(1)}>
              Назад
            </button>
            <button className="btn" disabled={busy} onClick={() => void nextFromStep2()}>
              Далее
            </button>
          </p>
        </>
      )}

      {step === 3 && (
        <>
          <h2>Что не едите?</h2>
          <p className="muted">Таких продуктов в плане не будет.</p>
          <div className="radio-pills">
            {suggested.map((i) => (
              <label key={i.id} className="radio-pill">
                <input type="checkbox" checked={excluded.includes(i.id)} onChange={() => toggleExcluded(i.id)} />
                {i.name}
              </label>
            ))}
          </div>
          <p>
            <button className="btn ghost" onClick={() => setShowPicker((v) => !v)}>
              {showPicker ? 'Скрыть полный список' : 'Выбрать самому'}
            </button>
          </p>
          {showPicker && (
            <IngredientPicker ingredients={ingredients} selectedIds={excluded} onToggle={toggleExcluded} />
          )}
          <p className="muted">Отмечено: {excluded.length}</p>
          <p style={{ display: 'flex', gap: 10 }}>
            <button className="btn secondary" disabled={busy} onClick={() => setStep(2)}>
              Назад
            </button>
            <button className="btn" disabled={busy} onClick={() => void nextFromStep3()}>
              {excluded.length === 0 ? 'Пропустить' : 'Далее'}
            </button>
          </p>
        </>
      )}

      {step === 4 && (
        <>
          <h2>Данные для расчёта КБЖУ</h2>
          <label htmlFor="onb-sex">Пол</label>
          <select id="onb-sex" value={sex} onChange={(e) => setSex(e.target.value as Sex)}>
            <option value="m">Мужской</option>
            <option value="f">Женский</option>
          </select>
          <label htmlFor="onb-age">Возраст</label>
          <input id="onb-age" type="number" min={14} max={100} value={age}
            onChange={(e) => setAge(Number(e.target.value))} />
          <label htmlFor="onb-height">Рост, см</label>
          <input id="onb-height" type="number" min={120} max={230} value={heightCm}
            onChange={(e) => setHeightCm(Number(e.target.value))} />
          <label htmlFor="onb-weight">Вес, кг</label>
          <input id="onb-weight" type="number" min={35} max={250} step={0.1} value={weightKg}
            onChange={(e) => setWeightKg(Number(e.target.value))} />
          <label htmlFor="onb-activity">Активность</label>
          <select id="onb-activity" value={activity} onChange={(e) => setActivity(Number(e.target.value))}>
            {ACTIVITIES.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
          <label htmlFor="onb-goal">Цель</label>
          <select id="onb-goal" value={goal} onChange={(e) => setGoal(e.target.value as Goal)}>
            <option value="cut">Снижение веса (−15% ккал)</option>
            <option value="maintain">Поддержание</option>
            <option value="bulk">Набор массы (+10% ккал)</option>
          </select>
          <p className="muted">
            Ваша цель: ~{computed.kcal} ккал, белок {computed.protein} г, жиры {computed.fat} г, углеводы{' '}
            {computed.carbs} г.
          </p>
          <p style={{ display: 'flex', gap: 10 }}>
            <button className="btn secondary" disabled={busy} onClick={() => setStep(3)}>
              Назад
            </button>
            <button className="btn" disabled={busy} onClick={() => void nextFromStep4()}>
              Далее
            </button>
          </p>
        </>
      )}

      {step === 5 && (
        <>
          <h2>Бюджет на еду</h2>
          <p className="muted">Поможет подобрать покупки под ваш кошелёк (можно пропустить).</p>
          <label htmlFor="onb-budget">Бюджет в день, ₽</label>
          <input
            id="onb-budget"
            type="number"
            min={0}
            step={10}
            value={budget}
            onChange={(e) => setBudget(e.target.value)}
            placeholder="например, 700"
          />
          <p style={{ display: 'flex', gap: 10 }}>
            <button className="btn secondary" disabled={busy} onClick={() => navigate('/plan/new')}>
              Пропустить
            </button>
            <button className="btn" disabled={busy} onClick={() => void finish()}>
              Готово
            </button>
          </p>
        </>
      )}
    </div>
  )
}
