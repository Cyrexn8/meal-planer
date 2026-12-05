"use strict";
// Кухонный инвентарь (PLAN4.md §0, §2.1): 8 канонических типов.
// profiles.equipment — что есть у пользователя; recipes.equipment — что ТРЕБУЕТ рецепт.
// Рецепт доступен ⇔ его equipment ⊆ equipment пользователя.
// Пустой/не заданный профиль = фильтр не применяется (проверяется в planner.ts).
Object.defineProperty(exports, "__esModule", { value: true });
exports.EQUIPMENT_VALUES = exports.EQUIPMENT_EMOJIS = exports.EQUIPMENT_LABELS = exports.EQUIPMENT = void 0;
exports.equipmentEmojis = equipmentEmojis;
exports.isEquipmentListValid = isEquipmentListValid;
// Порядок и значения — Canonical (PLAN4.md §0), использовать везде
exports.EQUIPMENT = [
    { value: 'stove', label: 'Плита', emoji: '🔥' },
    { value: 'oven', label: 'Духовка', emoji: '🥧' },
    { value: 'microwave', label: 'Микроволновка', emoji: '⏲️' },
    { value: 'multicooker', label: 'Мультиварка', emoji: '🍲' },
    { value: 'airfryer', label: 'Аэрогриль', emoji: '🌀' },
    { value: 'blender', label: 'Блендер', emoji: '🥤' },
    { value: 'steamer', label: 'Пароварка', emoji: '♨️' },
    { value: 'grill_pan', label: 'Сковорода-гриль', emoji: '🍳' },
];
exports.EQUIPMENT_LABELS = Object.fromEntries(exports.EQUIPMENT.map((e) => [e.value, e.label]));
exports.EQUIPMENT_EMOJIS = Object.fromEntries(exports.EQUIPMENT.map((e) => [e.value, e.emoji]));
/** строка эмодзи для карточки рецепта: '🔥🥧'; неизвестные/пустые значения игнорируются */
function equipmentEmojis(list) {
    if (!list)
        return '';
    return list
        .filter((e) => e in exports.EQUIPMENT_EMOJIS)
        .map((e) => exports.EQUIPMENT_EMOJIS[e])
        .join('');
}
/** валидация значений (для seed/validate) */
exports.EQUIPMENT_VALUES = exports.EQUIPMENT.map((e) => e.value);
function isEquipmentListValid(list) {
    if (!Array.isArray(list))
        return false;
    const seen = new Set();
    for (const item of list) {
        if (typeof item !== 'string' || !exports.EQUIPMENT_VALUES.includes(item))
            return false;
        if (seen.has(item))
            return false; // нет дублей
        seen.add(item);
    }
    return true;
}
