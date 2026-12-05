-- Этап 2 (PLAN2.md §1): режим «без магазина» + оценки рецептов (свайпы).
-- Сверено с фактическим 001_init.sql:
--   plans.store_id — not null → снимаем;
--   shopping_list_items.product_id и need_g в 001 УЖЕ nullable (references без not null) — drop not null не нужен;
--   shopping_list_items.qty и price_total — not null → снимаем (строки без магазина: граммовки без цен/упаковок).

-- ==== Режим «без магазина» ====
alter table public.plans alter column store_id drop not null;
alter table public.shopping_list_items alter column qty drop not null;
alter table public.shopping_list_items alter column price_total drop not null;

-- ==== Оценки рецептов (свайпы) ====
create table public.recipe_ratings (
  user_id uuid not null references auth.users(id) on delete cascade,
  recipe_id uuid not null references public.recipes(id) on delete cascade,
  rating text not null check (rating in ('like','dislike')),
  created_at timestamptz not null default now(),
  primary key (user_id, recipe_id)
);
alter table public.recipe_ratings enable row level security;
create policy "own ratings" on public.recipe_ratings for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Гранты по паттерну 002_grants.sql: грант «all tables» из 002 выдан ДО создания
-- этой таблицы и на неё не распространяется — выдаём явно.
grant all on public.recipe_ratings to service_role;
grant all on public.recipe_ratings to authenticated;
