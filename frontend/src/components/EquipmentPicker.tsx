// Выбор кухонного инвентаря (PLAN4.md §5.1): сетка карточек-пилюль (эмодзи + название),
// тогглы. Переиспользуется в онбординге (шаг 2) и профиле. Состояние — string[]
// (значения Equipment, канонический порядок сохраняется при тоггле).
// Пустой выбор = «инвентарь не учитывается» — фильтр в планировщике выключен.
import { EQUIPMENT } from '../lib/equipment'

interface Props {
  value: string[]
  onChange: (next: string[]) => void
}

export default function EquipmentPicker({ value, onChange }: Props) {
  function toggle(v: string) {
    const set = new Set(value)
    if (set.has(v)) set.delete(v)
    else set.add(v)
    onChange(EQUIPMENT.filter((e) => set.has(e.value)).map((e) => e.value))
  }

  return (
    <>
      <div className="equipment-grid">
        {EQUIPMENT.map((e) => (
          <label key={e.value} className="radio-pill equipment-card">
            <input
              type="checkbox"
              checked={value.includes(e.value)}
              onChange={() => toggle(e.value)}
            />
            <span style={{ fontSize: '1.5rem' }} aria-hidden="true">
              {e.emoji}
            </span>
            <span>{e.label}</span>
          </label>
        ))}
      </div>
      {value.length === 0 && (
        <p className="muted">Ничего не выбрано — инвентарь учитываться не будет.</p>
      )}
    </>
  )
}
