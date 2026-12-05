"use strict";
// Расчёт КБЖУ-целей (Миффлин-Сан Жеор). Реализуется полностью в фазе 5;
// сигнатуры зафиксированы заранее, чтобы страницы могли на них опираться.
Object.defineProperty(exports, "__esModule", { value: true });
exports.bmr = bmr;
exports.computeTargets = computeTargets;
exports.scaleTargetsForSlots = scaleTargetsForSlots;
exports.computeRecipeKbju = computeRecipeKbju;
/** BMR по Миффлину-Сан Жеор (ккал/сутки). */
function bmr(p) {
    const base = 10 * p.weight_kg + 6.25 * p.height_cm - 5 * p.age + (p.sex === 'm' ? 5 : -161);
    return base * p.activity;
}
/** Итоговые цели КБЖУ с учётом цели (cut −15%, bulk +10%). */
function computeTargets(p) {
    const goalFactor = p.goal === 'cut' ? 0.85 : p.goal === 'bulk' ? 1.1 : 1;
    const kcal = bmr(p) * goalFactor;
    const proteinPerKg = p.goal === 'cut' ? 2.0 : 1.6;
    const protein = proteinPerKg * p.weight_kg;
    const fat = (kcal * 0.25) / 9;
    const carbs = Math.max(0, (kcal - protein * 4 - fat * 9) / 4);
    return {
        kcal: Math.round(kcal),
        protein: Math.round(protein),
        fat: Math.round(fat),
        carbs: Math.round(carbs),
    };
}
/** Масштаб дневной цели под выбранные приёмы (PLAN3.md §2.3): базовые доли
 *  завтрак .30 / обед .35 / ужин .35; если выбран перекус — основные ×0.9 + перекус .10.
 *  Все 4 или ровно 3 основных = 100% (не ломает поведение существующих планов). */
function scaleTargetsForSlots(t, slots) {
    const has = (mt) => slots.includes(mt);
    const snack = has('snack');
    const mainFactor = snack ? 0.9 : 1;
    const k = (has('breakfast') ? 0.30 * mainFactor : 0) +
        (has('lunch') ? 0.35 * mainFactor : 0) +
        (has('dinner') ? 0.35 * mainFactor : 0) +
        (snack ? 0.10 : 0);
    return {
        kcal: Math.round(t.kcal * k),
        protein: Math.round(t.protein * k),
        fat: Math.round(t.fat * k),
        carbs: Math.round(t.carbs * k),
    };
}
/** КБЖУ рецепта на порцию по граммовке и per100-составу (PLAN6.md §3.3):
 *  Σ (per100 × amount_g / 100) / servings, округление до 1 знака.
 *  Ингредиенты без per100-строки не считаются (в справочнике состава нет).
 *  Используется RecipeEditor — КБЖУ своих рецептов считается на клиенте. */
function computeRecipeKbju(amounts, per100ById, servings) {
    const total = { kcal: 0, protein: 0, fat: 0, carbs: 0 };
    for (const [ingId, g] of Object.entries(amounts)) {
        const p = per100ById[ingId];
        if (!p)
            continue;
        const k = g / 100;
        total.kcal += p.kcal * k;
        total.protein += p.protein * k;
        total.fat += p.fat * k;
        total.carbs += p.carbs * k;
    }
    const perPerson = Math.max(1, servings);
    const round1 = (x) => Math.round(x * 10) / 10;
    return {
        kcal: round1(total.kcal / perPerson),
        protein: round1(total.protein / perPerson),
        fat: round1(total.fat / perPerson),
        carbs: round1(total.carbs / perPerson),
    };
}
