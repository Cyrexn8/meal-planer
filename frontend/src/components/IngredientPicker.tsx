// Пикер ингредиентов с поиском (PLAN3.md §5): общий для онбординга (шаг 2) и профиля.
// Поиск по названию + список с чекбоксами; выбор живёт снаружи (controlled).
import { useId, useMemo, useState } from 'react'
import type { IngredientRow } from '../lib/planData'

interface IngredientPickerProps {
  ingredients: IngredientRow[]
  selectedIds: string[]
  onToggle: (id: string) => void
  /** ограничение высоты списка (px) */
  maxHeight?: number
}

export default function IngredientPicker({
  ingredients,
  selectedIds,
  onToggle,
  maxHeight = 220,
}: IngredientPickerProps) {
  const [search, setSearch] = useState('')
  const searchId = useId()
  const filtered = useMemo(
    () => ingredients.filter((i) => i.name.toLowerCase().includes(search.toLowerCase())),
    [ingredients, search],
  )
  return (
    <>
      <label htmlFor={searchId}>Поиск</label>
      <input
        id={searchId}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="например, грибы"
      />
      <div
        style={{
          maxHeight,
          overflow: 'auto',
          border: '1px solid var(--border)',
          borderRadius: 8,
          padding: 8,
          marginTop: 8,
        }}
      >
        {filtered.length === 0 && <p className="muted">Ничего не найдено</p>}
        {filtered.map((i) => (
          <label key={i.id} style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '4px 0' }}>
            <input
              type="checkbox"
              style={{ width: 'auto' }}
              checked={selectedIds.includes(i.id)}
              onChange={() => onToggle(i.id)}
            />
            {i.name} <span className="muted">· {i.category}</span>
          </label>
        ))}
      </div>
    </>
  )
}
