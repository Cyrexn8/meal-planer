-- Миграция 006 (ревизия 05.12, бэклог п. 11): уникальность слота плана.
-- Проблема: в plan_items не было ограничения на (plan_id, day, slot), поэтому
-- замена блюда в PlanView (update ... .match) могла обновить сразу несколько строк,
-- а КБЖУ дня и список покупок — посчитать дубль дважды (в меню дубль не виден:
-- itemAt берёт первую строку через find).
-- Побочный эффект: уникальный индекс с ведущим plan_id закрывает отсутствовавший
-- индекс на plan_items.plan_id — по нему идут RLS-подзапрос и выборка позиций плана.
-- Гранты и RLS не нужны: политики 001 покрывают таблицу.
-- Проверено на живой БД 05.12: 315 строк plan_items, 15 планов, групп дублей 0.

-- Проверить дубли перед запуском (ожидается 0 строк):
-- select plan_id, day, slot, count(*) from public.plan_items
--   group by plan_id, day, slot having count(*) > 1;

-- 1. Убрать возможные дубли: из каждой группы (plan_id, day, slot) остаётся
--    самая свежая строка (max id). На 05.12 удалит 0 строк.
delete from public.plan_items pi
where exists (
  select 1
  from public.plan_items other
  where other.plan_id = pi.plan_id
    and other.day = pi.day
    and other.slot = pi.slot
    and other.id > pi.id
);

-- 2. Уникальное ограничение на слот плана (повторный запуск не падает).
do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'plan_items'
      and c.conname = 'plan_items_plan_day_slot_key'
  ) then
    alter table public.plan_items
      add constraint plan_items_plan_day_slot_key unique (plan_id, day, slot);
  end if;
end $$;
