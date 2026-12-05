// Редактор своего рецепта (PLAN6.md §3.1): один компонент для создания и правки.
// Ингредиенты — только из 120 канонических (select c optgroup по category, сортировка
// по имени), граммы 1–2000 на ВСЕ порции; КБЖУ считается на клиенте
// (computeRecipeKbju из per100 ingredients) и показывается чипами на порцию.
// «Сохранить» заблокирован при kcal/порцию вне 50–1200 или сумме граммов < 20 —
// с понятным текстом почему (список проблем над кнопкой).
// Slug: транслит названия (кириллица→латиница, нижний регистр, дефисы); при
// конфликте уникальности — суффиксы -2…-5, затем u-<8 случайных символов>.
// Инвентарь тегируется сам (EquipmentPicker), image_url не пишем (нет фото).
import { useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { computeRecipeKbju, type IngredientNutrition } from '../lib/nutrition'
import { MEAL_TYPE_LABELS } from '../lib/planData'
import type { IngredientWithNutrition } from '../lib/planData'
import type { MealType, Recipe } from '../lib/planner'
import EquipmentPicker from './EquipmentPicker'
import { errMsg } from '../lib/errMsg'

const ALL_MEAL_TYPES: MealType[] = ['breakfast', 'lunch', 'dinner', 'snack']
const MIN_KCAL = 50
const MAX_KCAL = 1200
const MIN_GRAMS_SUM = 20
const GRAMS_MIN = 1
const GRAMS_MAX = 2000

/** Кириллица→латиница для slug (транслит); символы без отображения → '-'. */
const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
}

function slugifyTitle(title: string): string {
  const lower = title.toLowerCase().trim()
  let out = ''
  for (const ch of lower) {
    if (ch in TRANSLIT) out += TRANSLIT[ch]
    else if (/[a-z0-9]/.test(ch)) out += ch
    else out += '-'
  }
  out = out.replace(/-+/g, '-').replace(/^-+|-+$/g, '')
  return out === '' ? 'recipe' : out
}

function randomSuffix(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let s = ''
  for (let i = 0; i < 8; i++) s += alphabet[Math.floor(Math.random() * alphabet.length)]
  return s
}

/** строка ингредиента редактора: select + граммы; пустая строка (ничего не введено) игнорируется */
interface EditorRow {
  ingId: string
  g: string
}

interface RecipeEditorProps {
  userId: string
  /** все канонические ингредиенты с per100-составом (fetchIngredientsWithNutrition) */
  ingredients: IngredientWithNutrition[]
  /** null = создание; Recipe правится по id (slug не меняется) */
  editing: Recipe | null
  /** граммовка редактируемого рецепта (recipeIngredients[recipe.id]) */
  editingAmounts?: Record<string, number>
  onSaved: (recipe: Recipe, amounts: Record<string, number>) => void
  onClose: () => void
}

export default function RecipeEditor({
  userId,
  ingredients,
  editing,
  editingAmounts,
  onSaved,
  onClose,
}: RecipeEditorProps) {
  const [title, setTitle] = useState(editing?.title ?? '')
  const [mealTypes, setMealTypes] = useState<MealType[]>(editing?.meal_types ?? [])
  const [servings, setServings] = useState<number>(editing?.servings ?? 2)
  const [minutesStr, setMinutesStr] = useState<string>(
    editing?.minutes !== null && editing?.minutes !== undefined ? String(editing.minutes) : '',
  )
  const [equipment, setEquipment] = useState<string[]>(editing?.equipment ?? [])
  const [rows, setRows] = useState<EditorRow[]>(() => {
    const initial = editingAmounts ? Object.entries(editingAmounts) : []
    if (initial.length === 0) return [{ ingId: '', g: '' }]
    return initial.map(([ingId, g]) => ({ ingId, g: String(Math.round(g)) }))
  })
  const [stepsText, setStepsText] = useState((editing?.steps ?? []).join('\n'))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const per100ById = useMemo(() => {
    const map: Record<string, IngredientNutrition> = {}
    for (const ing of ingredients) {
      map[ing.id] = { kcal: Number(ing.kcal), protein: Number(ing.protein), fat: Number(ing.fat), carbs: Number(ing.carbs) }
    }
    return map
  }, [ingredients])

  // ингредиенты по категориям (optgroup), внутри — сортировка по имени
  const grouped = useMemo(() => {
    const byCategory = new Map<string, IngredientWithNutrition[]>()
    for (const ing of ingredients) {
      const list = byCategory.get(ing.category) ?? []
      list.push(ing)
      byCategory.set(ing.category, list)
    }
    return [...byCategory.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([category, list]) => [
        category,
        list.slice().sort((a, b) => a.name.localeCompare(b.name)),
      ] as const)
  }, [ingredients])

  // заполненные строки → граммовка (частично заполненные/битые строки в расчёт не идут)
  const amounts = useMemo(() => {
    const map: Record<string, number> = {}
    for (const row of rows) {
      const g = Number(row.g)
      if (row.ingId !== '' && row.g !== '' && g >= GRAMS_MIN && g <= GRAMS_MAX) {
        map[row.ingId] = g
      }
    }
    return map
  }, [rows])

  const kbju = useMemo(
    () => computeRecipeKbju(amounts, per100ById, servings),
    [amounts, per100ById, servings],
  )
  const gramsSum = Object.values(amounts).reduce((s, g) => s + g, 0)

  // шаги: по одному на строку, пустые отбрасываются
  const steps = stepsText.split('\n').map((s) => s.trim()).filter((s) => s !== '')
  const minutesNum = minutesStr === '' ? null : Number(minutesStr)

  // ==== валидация: список проблем, «Сохранить» заблокирован пока он не пуст ====
  const problems: string[] = []
  if (title.trim() === '') problems.push('Укажите название рецепта.')
  if (mealTypes.length === 0) problems.push('Выберите хотя бы один тип приёма пищи.')
  if (servings < 1 || servings > 8) problems.push('Порций должно быть от 1 до 8.')
  if (minutesNum !== null && (!Number.isInteger(minutesNum) || minutesNum < 1 || minutesNum > 600)) {
    problems.push('Минуты: целое число от 1 до 600 (или оставьте поле пустым).')
  }
  const partialRows = rows.filter(
    (r) => (r.ingId === '') !== (r.g.trim() === ''),
  ).length
  if (partialRows > 0) {
    problems.push('В каждой строке ингредиентов выберите продукт и укажите граммы.')
  }
  const badGramRows = rows.filter((r) => {
    if (r.ingId === '' || r.g.trim() === '') return false
    const g = Number(r.g)
    return !Number.isFinite(g) || g < GRAMS_MIN || g > GRAMS_MAX
  }).length
  if (badGramRows > 0) problems.push(`Граммы: от ${GRAMS_MIN} до ${GRAMS_MAX} г.`)
  const seen = new Set<string>()
  const dupRows = rows.filter((r) => r.ingId !== '' && (seen.has(r.ingId) || !seen.add(r.ingId))).length
  if (dupRows > 0) problems.push('Один ингредиент указан дважды — оставьте одну строку.')
  if (Object.keys(amounts).length === 0) problems.push('Добавьте хотя бы один ингредиент с граммовкой.')
  else {
    if (gramsSum < MIN_GRAMS_SUM) {
      problems.push(`Сумма граммов ${gramsSum} г < ${MIN_GRAMS_SUM} г — проверьте граммовку.`)
    }
    if (kbju.kcal < MIN_KCAL || kbju.kcal > MAX_KCAL) {
      problems.push(`Калорийность на порцию ${kbju.kcal} ккал вне ${MIN_KCAL}–${MAX_KCAL} — скорректируйте граммовку или число порций.`)
    }
  }
  if (steps.length === 0) problems.push('Добавьте хотя бы один шаг приготовления.')
  if (steps.length > 8) problems.push('Шагов не больше 8.')

  function toggleMealType(mt: MealType) {
    setMealTypes((prev) => (prev.includes(mt) ? prev.filter((x) => x !== mt) : [...prev, mt]))
  }

  function updateRow(idx: number, patch: Partial<EditorRow>) {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)))
  }

  async function save() {
    if (problems.length > 0) return
    setBusy(true)
    setError('')
    try {
      const base = {
        title: title.trim(),
        meal_types: mealTypes,
        servings,
        minutes: minutesNum,
        kcal: kbju.kcal,
        protein: kbju.protein,
        fat: kbju.fat,
        carbs: kbju.carbs,
        steps,
        equipment,
      }
      let savedRecipe: Recipe
      if (editing) {
        const { error: e } = await supabase.from('recipes').update(base).eq('id', editing.id)
        if (e) throw e
        savedRecipe = { ...editing, ...base }
      } else {
        const slug0 = slugifyTitle(title)
        const tryInsert = async (slug: string) => {
          const { data, error: e } = await supabase
            .from('recipes')
            .insert({ slug, ...base, is_public: false, author_id: userId })
            .select('id,slug')
            .single()
          return { data, error: e as (Error & { code?: string }) | null }
        }
        let slug = slug0
        let res = await tryInsert(slug)
        // конфликт уникальности slug: -2…-5, затем u-<8 случайных>
        for (const suffix of ['-2', '-3', '-4', '-5']) {
          if (!res.error) break
          if (res.error.code !== '23505') throw res.error
          slug = `${slug0}${suffix}`
          res = await tryInsert(slug)
        }
        if (res.error) {
          if (res.error.code !== '23505') throw res.error
          slug = `u-${randomSuffix()}`
          res = await tryInsert(slug)
        }
        if (res.error) throw res.error
        savedRecipe = {
          id: (res.data?.id as string) ?? '',
          slug: (res.data?.slug as string) ?? slug,
          ...base,
          image_url: null,
          author_id: userId,
        }
      }
      // состав: правка = полная замена строк (FK recipe_ingredients on delete cascade
      // при удалении рецепта; здесь рецепт жив — delete+insert без транзакции, при
      // сбое пользователь увидит ошибку и повторит сохранение)
      const recipeId = editing ? editing.id : savedRecipe.id
      if (editing) {
        const { error: e1 } = await supabase
          .from('recipe_ingredients')
          .delete()
          .eq('recipe_id', recipeId)
        if (e1) throw e1
      }
      const links = Object.entries(amounts).map(([ingredient_id, amount_g]) => ({
        recipe_id: recipeId,
        ingredient_id,
        amount_g,
      }))
      if (links.length > 0) {
        const { error: e2 } = await supabase.from('recipe_ingredients').insert(links)
        if (e2) throw e2
      }
      onSaved(savedRecipe, amounts)
    } catch (e) {
      setError(errMsg(e))
      setBusy(false)
    }
  }

  return (
    <div className="picker-overlay">
      <div className="picker-head editor-head">
        <strong>{editing ? `Изменить «${editing.title}»` : 'Свой рецепт'}</strong>
        <button className="btn small ghost" onClick={onClose}>Закрыть</button>
      </div>
      <div className="picker-panel editor-panel">
        <label htmlFor="re-title">Название</label>
        <input
          id="re-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Например, Куриный суп с рисом"
        />

        <label>Типы приёмов пищи (хотя бы один)</label>
        <div className="radio-pills">
          {ALL_MEAL_TYPES.map((mt) => (
            <label key={mt} className="radio-pill">
              <input
                type="checkbox"
                checked={mealTypes.includes(mt)}
                onChange={() => toggleMealType(mt)}
              />
              {MEAL_TYPE_LABELS[mt]}
            </label>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 12 }}>
          <div style={{ flex: 1 }}>
            <label htmlFor="re-servings">Порций в рецепте (1–8)</label>
            <input
              id="re-servings"
              type="number"
              min={1}
              max={8}
              value={servings}
              onChange={(e) => setServings(Number(e.target.value))}
            />
          </div>
          <div style={{ flex: 1 }}>
            <label htmlFor="re-minutes">Минут на готовку (необязательно)</label>
            <input
              id="re-minutes"
              type="number"
              min={1}
              max={600}
              value={minutesStr}
              onChange={(e) => setMinutesStr(e.target.value)}
              placeholder="например, 20"
            />
          </div>
        </div>

        <label>Инвентарь</label>
        <EquipmentPicker value={equipment} onChange={setEquipment} />

        <label>
          Ингредиенты (из справочника, граммы на ВСЕ порции рецепта)
        </label>
        {rows.map((row, i) => (
          <div key={i} className="editor-ing-row">
            <select
              value={row.ingId}
              aria-label={`Ингредиент ${i + 1}`}
              onChange={(e) => updateRow(i, { ingId: e.target.value })}
            >
              <option value="">— выберите продукт —</option>
              {grouped.map(([category, list]) => (
                <optgroup key={category} label={category}>
                  {list.map((ing) => (
                    <option key={ing.id} value={ing.id}>{ing.name}</option>
                  ))}
                </optgroup>
              ))}
            </select>
            <input
              type="number"
              min={GRAMS_MIN}
              max={GRAMS_MAX}
              value={row.g}
              aria-label={`Граммы ингредиента ${i + 1}`}
              placeholder="150"
              onChange={(e) => updateRow(i, { g: e.target.value })}
            />
            <span className="muted" aria-hidden="true">г</span>
            <button
              type="button"
              className="btn small ghost"
              disabled={rows.length <= 1}
              aria-label={`Убрать ингредиент ${i + 1}`}
              title="Убрать строку"
              onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}
            >
              −
            </button>
          </div>
        ))}
        <p>
          <button
            type="button"
            className="btn small secondary"
            onClick={() => setRows((prev) => [...prev, { ingId: '', g: '' }])}
          >
            + Ингредиент
          </button>
        </p>

        {/* живой расчёт КБЖУ на порцию (PLAN6.md §3.3) */}
        <div className="recipe-card-meta">
          <span className="chip chip-kcal">{kbju.kcal} ккал/порцию</span>
          <span className="chip chip-protein">Б {kbju.protein} г</span>
          <span className="chip chip-fat">Ж {kbju.fat} г</span>
          <span className="chip chip-carbs">У {kbju.carbs} г</span>
          <span className="chip">Σ {gramsSum} г</span>
        </div>

        <label htmlFor="re-steps">Шаги (по одному на строку, 1–8)</label>
        <textarea
          id="re-steps"
          rows={5}
          value={stepsText}
          onChange={(e) => setStepsText(e.target.value)}
          placeholder={'Отварите крупу до готовности.\nНарежьте овощи и обжарьте.'}
        />

        {problems.length > 0 && (
          <ul className="editor-problems">
            {problems.map((p, i) => (
              <li key={i} className="muted">{p}</li>
            ))}
          </ul>
        )}
        {error && <p className="error-text">{error}</p>}
        <p style={{ marginBottom: 0 }}>
          <button className="btn" onClick={() => void save()} disabled={busy || problems.length > 0}>
            {busy ? 'Сохраняем…' : 'Сохранить'}
          </button>
        </p>
      </div>
    </div>
  )
}
