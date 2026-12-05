-- Миграция 005 (PLAN4.md §1): кухонный инвентарь.
-- profiles.equipment — что есть у пользователя; recipes.equipment — что ТРЕБУЕТ рецепт.
-- Пустой массив = «не задано»: для профиля это «фильтр не применяется», для рецепта — «ничего не требует».
-- RLS/grants не нужны: только колонки, существующие политики/гранты (001/002) покрывают.

alter table public.profiles add column equipment text[] not null default '{}';
alter table public.recipes add column equipment text[] not null default '{}';
