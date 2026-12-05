-- Этап 3 (PLAN3.md §1): тип питания, люди и конфигурация приёмов пищи.
-- Только новые колонки — гранты/RLS не нужны.

-- Тип питания в профиле (по умолчанию всеядное)
alter table public.profiles add column diet_type text not null default 'omnivore'
  check (diet_type in ('omnivore','pescatarian','vegetarian','vegan'));

-- Люди и конфигурация приёмов пищи в плане
alter table public.plans add column people int not null default 1;
alter table public.plans add column plan_slots text[];
-- plan_slots: массив из 'breakfast'|'lunch'|'dinner'|'snack' в порядке следования;
-- null у старых планов → фронт выводит из meals_per_day (slotsFor)
