// Эмодзи рецепта (PLAN2.md §4): упорядоченная таблица ключевых слов по title
// (порядок важен — от частного к общему), фолбэк по типу приёма пищи.
import type { MealType } from './planner'

// [регэксп по title, эмодзи]
const RULES: Array<[RegExp, string]> = [
  [/суп/i, '🍲'],
  [/салат/i, '🥗'],
  [/овсян|каш|греч|пшен|рис|булгур/i, '🥣'],
  [/омлет|яичн|шакшук/i, '🍳'],
  [/паста|макарон|спагетти|лапш/i, '🍝'],
  [/сырник|творог/i, '🥞'],
  [/бутерброд|тост|сэндвич/i, '🥪'],
  [/котлет|тефте|фарш/i, '🍖'],
  [/куриц/i, '🍗'],
  [/рыб/i, '🐟'],
  [/запекан|лазан/i, '🥘'],
  [/кекс|панкейк|блин/i, '🥞'],
  [/яблок|банан|фрукт|ягод|смузи/i, '🍓'],
  [/орех/i, '🥜'],
  [/шок|конфет|десерт|печен/i, '🍪'],
]

const FALLBACK: Record<MealType, string> = {
  breakfast: '🍳',
  snack: '🍎',
  lunch: '🍛',
  dinner: '🍽️',
}

export function recipeEmoji(recipe: { title: string; meal_types: MealType[] }): string {
  for (const [re, emoji] of RULES) {
    if (re.test(recipe.title)) return emoji
  }
  for (const mt of ['breakfast', 'snack', 'lunch', 'dinner'] as MealType[]) {
    if (recipe.meal_types.includes(mt)) return FALLBACK[mt]
  }
  return '🍽️'
}
