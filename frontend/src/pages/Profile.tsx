import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { computeTargets, type Goal, type Sex, type Targets } from '../lib/nutrition'
import {
  dietExcludedIngredientIds,
  DIET_LABELS,
  SUGGESTED_DISLIKED_SLUGS,
  type DietType,
} from '../lib/diet'
import type { IngredientRow } from '../lib/planData'
import IngredientPicker from '../components/IngredientPicker'
import EquipmentPicker from '../components/EquipmentPicker'

export const ACTIVITIES = [
  { value: 1.2, label: 'Минимальная (сидячий образ жизни)' },
  { value: 1.375, label: 'Низкая (1–3 тренировки в неделю)' },
  { value: 1.55, label: 'Средняя (3–5 тренировок)' },
  { value: 1.725, label: 'Высокая (6–7 тренировок)' },
  { value: 1.9, label: 'Очень высокая (физический труд)' },
]

// Те же карточки, что на шаге 1 онбординга (PLAN3.md §5)
const DIET_OPTIONS: Array<{ value: DietType; emoji: string; hint: string }> = [
  { value: 'omnivore', emoji: '🍽️', hint: 'Без ограничений' },
  { value: 'pescatarian', emoji: '🐟', hint: 'Рыба и морепродукты — можно, мясо — нет' },
  { value: 'vegetarian', emoji: '🥕', hint: 'Без мяса и рыбы' },
  { value: 'vegan', emoji: '🌱', hint: 'Только растительные продукты' },
]

interface ProfileState {
  display_name: string
  sex: Sex
  age: number
  height_cm: number
  weight_kg: number
  activity: number
  goal: Goal
  budget_per_day: number | null
  targets: Targets | null
  excluded_ingredient_ids: string[]
  diet_type: DietType
  equipment: string[]
}

const EMPTY: ProfileState = {
  display_name: '',
  sex: 'm',
  age: 30,
  height_cm: 175,
  weight_kg: 75,
  activity: 1.375,
  goal: 'maintain',
  budget_per_day: null,
  targets: null,
  excluded_ingredient_ids: [],
  diet_type: 'omnivore',
  equipment: [],
}

export default function Profile() {
  const navigate = useNavigate()
  const [state, setState] = useState<ProfileState>(EMPTY)
  const [userId, setUserId] = useState<string | null>(null)
  const [ingredients, setIngredients] = useState<IngredientRow[]>([])
  const [manualTargets, setManualTargets] = useState(false)
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [errorText, setErrorText] = useState('')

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
        setState({
          display_name: profile.display_name ?? '',
          sex: (profile.sex as Sex) ?? 'm',
          age: profile.age ?? 30,
          height_cm: Number(profile.height_cm ?? 175),
          weight_kg: Number(profile.weight_kg ?? 75),
          activity: Number(profile.activity ?? 1.375),
          goal: (profile.goal as Goal) ?? 'maintain',
          budget_per_day: profile.budget_per_day === null ? null : Number(profile.budget_per_day),
          targets: (profile.targets as Targets | null) ?? null,
          excluded_ingredient_ids: profile.excluded_ingredient_ids ?? [],
          diet_type: (profile.diet_type as DietType) ?? 'omnivore',
          equipment: Array.isArray(profile.equipment) ? profile.equipment : [],
        })
        setManualTargets(profile.targets !== null)
      }
      const { data: ings } = await supabase.from('ingredients').select('id,slug,name,category').order('name')
      setIngredients((ings ?? []) as IngredientRow[])
    })().catch((e) => {
      setErrorText(String(e))
      setStatus('error')
    })
  }, [navigate])

  const computed = useMemo(
    () =>
      computeTargets({
        sex: state.sex,
        age: state.age,
        height_cm: state.height_cm,
        weight_kg: state.weight_kg,
        activity: state.activity,
        goal: state.goal,
      }),
    [state.sex, state.age, state.height_cm, state.weight_kg, state.activity, state.goal],
  )
  const effectiveTargets: Targets = state.targets ?? computed
  const suggested = useMemo(
    () =>
      SUGGESTED_DISLIKED_SLUGS.map((slug) => ingredients.find((i) => i.slug === slug)).filter(
        (i): i is IngredientRow => Boolean(i),
      ),
    [ingredients],
  )
  const dietExcludedCount = useMemo(
    () => dietExcludedIngredientIds(ingredients, state.diet_type).length,
    [ingredients, state.diet_type],
  )

  function patch(p: Partial<ProfileState>) {
    setState((s) => ({ ...s, ...p }))
    setStatus('idle')
  }

  function setManualTarget(key: keyof Targets, value: number) {
    const base = state.targets ?? { ...computed }
    patch({ targets: { ...base, [key]: value } })
    setManualTargets(true)
  }

  function resetManual() {
    patch({ targets: null })
    setManualTargets(false)
  }

  function toggleExcluded(id: string) {
    const set = new Set(state.excluded_ingredient_ids)
    if (set.has(id)) set.delete(id)
    else set.add(id)
    patch({ excluded_ingredient_ids: [...set] })
  }

  async function save() {
    if (!userId) return
    setStatus('saving')
    setErrorText('')
    const { error } = await supabase.from('profiles').upsert({
      user_id: userId,
      display_name: state.display_name || null,
      sex: state.sex,
      age: state.age,
      height_cm: state.height_cm,
      weight_kg: state.weight_kg,
      activity: state.activity,
      goal: state.goal,
      budget_per_day: state.budget_per_day,
      targets: manualTargets ? effectiveTargets : null,
      excluded_ingredient_ids: state.excluded_ingredient_ids,
      diet_type: state.diet_type,
      equipment: state.equipment,
      updated_at: new Date().toISOString(),
    })
    if (error) {
      setErrorText(error.message)
      setStatus('error')
      return
    }
    setStatus('saved')
  }

  return (
    <div className="card">
      <h1>Профиль</h1>
      <label htmlFor="name">Имя</label>
      <input
        id="name"
        value={state.display_name}
        onChange={(e) => patch({ display_name: e.target.value })}
        placeholder="Как к вам обращаться"
      />

      <h2>Тип питания</h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 10 }}>
        {DIET_OPTIONS.map((o) => (
          <label key={o.value} className="radio-pill diet-card">
            <input
              type="radio"
              name="profile-diet"
              checked={state.diet_type === o.value}
              onChange={() => patch({ diet_type: o.value })}
            />
            <span style={{ fontSize: '1.4rem' }} aria-hidden="true">
              {o.emoji}
            </span>
            <span>{DIET_LABELS[o.value]}</span>
            <span className="diet-hint">{o.hint}</span>
          </label>
        ))}
      </div>
      {state.diet_type !== 'omnivore' && ingredients.length > 0 && (
        <p className="muted">
          {DIET_LABELS[state.diet_type]}: автоматически исключаются {dietExcludedCount} продуктов.
        </p>
      )}

      <label htmlFor="sex">Пол</label>
      <select id="sex" value={state.sex} onChange={(e) => patch({ sex: e.target.value as Sex })}>
        <option value="m">Мужской</option>
        <option value="f">Женский</option>
      </select>

      <label htmlFor="age">Возраст</label>
      <input id="age" type="number" min={14} max={100} value={state.age}
        onChange={(e) => patch({ age: Number(e.target.value) })} />

      <label htmlFor="height">Рост, см</label>
      <input id="height" type="number" min={120} max={230} value={state.height_cm}
        onChange={(e) => patch({ height_cm: Number(e.target.value) })} />

      <label htmlFor="weight">Вес, кг</label>
      <input id="weight" type="number" min={35} max={250} step={0.1} value={state.weight_kg}
        onChange={(e) => patch({ weight_kg: Number(e.target.value) })} />

      <label htmlFor="activity">Активность</label>
      <select id="activity" value={state.activity}
        onChange={(e) => patch({ activity: Number(e.target.value) })}>
        {ACTIVITIES.map((a) => (
          <option key={a.value} value={a.value}>{a.label}</option>
        ))}
      </select>

      <label htmlFor="goal">Цель</label>
      <select id="goal" value={state.goal} onChange={(e) => patch({ goal: e.target.value as Goal })}>
        <option value="cut">Снижение веса (−15% ккал)</option>
        <option value="maintain">Поддержание</option>
        <option value="bulk">Набор массы (+10% ккал)</option>
      </select>

      <label htmlFor="budget">Бюджет в день, ₽ (необязательно)</label>
      <input id="budget" type="number" min={0} step={10}
        value={state.budget_per_day ?? ''}
        onChange={(e) => patch({ budget_per_day: e.target.value === '' ? null : Number(e.target.value) })}
        placeholder="например, 700" />

      <h2>Цели КБЖУ на день</h2>
      <p className="muted">
        Расчёт по Миффлину-Сан Жеор: {computed.kcal} ккал, Б {computed.protein} / Ж {computed.fat} / У {computed.carbs} г.
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12 }}>
        {(['kcal', 'protein', 'fat', 'carbs'] as const).map((key) => (
          <div key={key}>
            <label htmlFor={`t-${key}`}>{key === 'kcal' ? 'ккал' : key === 'protein' ? 'Белки, г' : key === 'fat' ? 'Жиры, г' : 'Углеводы, г'}</label>
            <input
              id={`t-${key}`}
              type="number"
              min={0}
              value={effectiveTargets[key]}
              onChange={(e) => setManualTarget(key, Number(e.target.value))}
            />
          </div>
        ))}
      </div>
      {manualTargets && (
        <p>
          <button className="btn secondary" onClick={resetManual}>Сбросить на расчётные</button>
        </p>
      )}

      <h2>Нелюбимые продукты / Аллергены</h2>
      <p className="muted">Таких продуктов в планах не будет: отметьте предложенное или выберите сами.</p>
      <div className="radio-pills">
        {suggested.map((i) => (
          <label key={i.id} className="radio-pill">
            <input
              type="checkbox"
              checked={state.excluded_ingredient_ids.includes(i.id)}
              onChange={() => toggleExcluded(i.id)}
            />
            {i.name}
          </label>
        ))}
      </div>
      <div style={{ marginTop: 12 }}>
        <IngredientPicker
          ingredients={ingredients}
          selectedIds={state.excluded_ingredient_ids}
          onToggle={toggleExcluded}
        />
      </div>
      <p className="muted">Исключено: {state.excluded_ingredient_ids.length}</p>

      <h2>Кухонный инвентарь</h2>
      <p className="muted">
        {state.equipment.length === 0
          ? 'Инвентарь не учитывается: рецепты с недоступным инвентарём НЕ исключаются из плана.'
          : 'Рецепты с недоступным инвентарём не попадают в план.'}
      </p>
      <EquipmentPicker value={state.equipment} onChange={(equipment) => patch({ equipment })} />

      <p>
        <button className="btn" onClick={save} disabled={status === 'saving'}>
          {status === 'saving' ? 'Сохраняем…' : 'Сохранить профиль'}
        </button>
      </p>
      {status === 'saved' && <p style={{ color: 'var(--ok)' }}>Профиль сохранён.</p>}
      {status === 'error' && <p className="error-text">Ошибка: {errorText}</p>}
    </div>
  )
}
