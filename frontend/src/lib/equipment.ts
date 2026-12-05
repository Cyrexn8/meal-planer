// Кухонный инвентарь (PLAN4.md §0, §2.1): 8 канонических типов.
// profiles.equipment — что есть у пользователя; recipes.equipment — что ТРЕБУЕТ рецепт.
// Рецепт доступен ⇔ его equipment ⊆ equipment пользователя.
// Пустой/не заданный профиль = фильтр не применяется (проверяется в planner.ts).

export type Equipment =
  | 'stove'
  | 'oven'
  | 'microwave'
  | 'multicooker'
  | 'airfryer'
  | 'blender'
  | 'steamer'
  | 'grill_pan'

export interface EquipmentOption {
  value: Equipment
  label: string
  emoji: string
}

// Порядок и значения — Canonical (PLAN4.md §0), использовать везде
export const EQUIPMENT: EquipmentOption[] = [
  { value: 'stove', label: 'Плита', emoji: '🔥' },
  { value: 'oven', label: 'Духовка', emoji: '🥧' },
  { value: 'microwave', label: 'Микроволновка', emoji: '⏲️' },
  { value: 'multicooker', label: 'Мультиварка', emoji: '🍲' },
  { value: 'airfryer', label: 'Аэрогриль', emoji: '🌀' },
  { value: 'blender', label: 'Блендер', emoji: '🥤' },
  { value: 'steamer', label: 'Пароварка', emoji: '♨️' },
  { value: 'grill_pan', label: 'Сковорода-гриль', emoji: '🍳' },
]

export const EQUIPMENT_LABELS: Record<Equipment, string> = Object.fromEntries(
  EQUIPMENT.map((e) => [e.value, e.label]),
) as Record<Equipment, string>

export const EQUIPMENT_EMOJIS: Record<Equipment, string> = Object.fromEntries(
  EQUIPMENT.map((e) => [e.value, e.emoji]),
) as Record<Equipment, string>

/** строка эмодзи для карточки рецепта: '🔥🥧'; неизвестные/пустые значения игнорируются */
export function equipmentEmojis(list: string[] | null | undefined): string {
  if (!list) return ''
  return list
    .filter((e): e is Equipment => e in EQUIPMENT_EMOJIS)
    .map((e) => EQUIPMENT_EMOJIS[e])
    .join('')
}

/** валидация значений (для seed/validate) */
export const EQUIPMENT_VALUES: Equipment[] = EQUIPMENT.map((e) => e.value)

export function isEquipmentListValid(list: unknown): boolean {
  if (!Array.isArray(list)) return false
  const seen = new Set<string>()
  for (const item of list) {
    if (typeof item !== 'string' || !(EQUIPMENT_VALUES as string[]).includes(item)) return false
    if (seen.has(item)) return false // нет дублей
    seen.add(item)
  }
  return true
}
