-- ==== Справочники и данные магазинов ====
create table public.stores (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,            -- 'lenta' | 'vkusvill'
  name text not null,                   -- 'Лента', 'ВкусВилл'
  city text,
  external_store_id text,               -- например storeId Ленты в Ростове
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  external_id text not null,            -- SKU/id из API магазина
  name text not null,
  category text,
  price numeric(10,2) not null,         -- рубли (у Ленты приходят в копейках — делить на 100!)
  price_old numeric(10,2),
  weight_g numeric(10,2),              -- вес/объём упаковки в г (мл считаем в тех же "единицах упаковки")
  unit text not null default 'г',      -- 'г' | 'мл' | 'шт'
  url text,
  image_url text,
  available boolean not null default true,
  -- КБЖУ на 100 г, если магазин их отдаёт:
  kcal numeric(8,2), protein numeric(8,2), fat numeric(8,2), carbs numeric(8,2),
  barcode text,
  raw jsonb,                           -- сырой ответ API (для отладки матчится потом)
  scraped_at timestamptz not null default now(),
  unique (store_id, external_id)
);
create index products_store_idx on public.products(store_id);

-- ==== Канонические ингредиенты ====
create table public.ingredients (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,            -- 'kurinaya-grudka', 'grechka', 'moloko-2-5'
  name text not null,                   -- 'Куриная грудка (филе)'
  category text not null,              -- 'Мясо и птица', 'Крупы и гарниры', ...
  kcal numeric(8,2) not null,
  protein numeric(8,2) not null,
  fat numeric(8,2) not null,
  carbs numeric(8,2) not null,          -- всё: на 100 г продукта (сырого/сухого как в таблицах состава)
  queries jsonb not null default '[]', -- [{"store":"lenta","q":"..."}, ...]
  match_rules jsonb not null default '{}', -- {"include":[regex...], "exclude":[regex...], "price_per_100g":[min,max]}
  created_at timestamptz not null default now()
);

-- ==== Связка ингредиент → товар магазина ====
create table public.ingredient_products (
  id uuid primary key default gen_random_uuid(),
  ingredient_id uuid not null references public.ingredients(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  score numeric(4,3) not null,          -- 0..1 уверенность автоматчинга
  status text not null default 'auto',  -- 'auto' | 'approved' | 'rejected'
  created_at timestamptz not null default now(),
  unique (ingredient_id, product_id)
);

-- ==== Рецепты ====
create table public.recipes (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  title text not null,
  meal_types text[] not null,           -- подмножество {'breakfast','lunch','dinner','snack'}
  servings int not null default 1,
  minutes int,
  kcal numeric(8,2) not null,           -- на порцию (считается скриптом compute_recipe_kbju.py)
  protein numeric(8,2) not null,
  fat numeric(8,2) not null,
  carbs numeric(8,2) not null,
  steps jsonb not null default '[]',    -- массив строк (3–6 шагов)
  is_public boolean not null default true,
  author_id uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create table public.recipe_ingredients (
  recipe_id uuid not null references public.recipes(id) on delete cascade,
  ingredient_id uuid not null references public.ingredients(id) on delete cascade,
  amount_g numeric(10,2) not null,      -- граммовка на ВСЕ порции рецепта
  primary key (recipe_id, ingredient_id)
);

-- ==== Профиль пользователя ====
create table public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  sex text check (sex in ('m','f')),
  age int,
  height_cm numeric(5,1),
  weight_kg numeric(5,1),
  activity numeric(3,2),                 -- 1.2 | 1.375 | 1.55 | 1.725 | 1.9
  goal text check (goal in ('cut','maintain','bulk')),
  targets jsonb,                        -- {"kcal":..,"protein":..,"fat":..,"carbs":..} если ручной ввод (приоритетнее расчёта)
  budget_per_day numeric(10,2),
  excluded_ingredient_ids uuid[] not null default '{}',
  updated_at timestamptz not null default now()
);

-- ==== Планы и списки покупок ====
create table public.plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text,
  start_date date not null,
  days int not null,
  meals_per_day int not null,           -- 3 | 4 | 5
  store_id uuid not null references public.stores(id),
  targets jsonb not null,               -- {"kcal":..,"protein":..,"fat":..,"carbs":..,"budget":..}
  created_at timestamptz not null default now()
);

create table public.plan_items (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.plans(id) on delete cascade,
  day int not null,                     -- 0..days-1
  slot int not null,                    -- 0..meals_per_day-1 (порядок слотов см. §8)
  recipe_id uuid not null references public.recipes(id),
  servings int not null default 1
);

create table public.shopping_list_items (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.plans(id) on delete cascade,
  ingredient_id uuid references public.ingredients(id),
  product_id uuid references public.products(id),
  need_g numeric(10,2),                 -- сколько грамм нужно суммарно
  qty numeric(10,2) not null,            -- сколько упаковок покупать
  price_total numeric(10,2) not null,    -- qty × цена упаковки
  checked boolean not null default false
);

-- ==== RLS ====
alter table public.profiles enable row level security;
alter table public.plans enable row level security;
alter table public.plan_items enable row level security;
alter table public.shopping_list_items enable row level security;
alter table public.products enable row level security;
alter table public.ingredients enable row level security;
alter table public.stores enable row level security;
alter table public.recipes enable row level security;
alter table public.recipe_ingredients enable row level security;
alter table public.ingredient_products enable row level security;

-- Приватные таблицы: только владелец
create policy "own profile" on public.profiles for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own plans" on public.plans for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own plan_items" on public.plan_items for all
  using (exists (select 1 from public.plans p where p.id = plan_id and p.user_id = auth.uid()))
  with check (exists (select 1 from public.plans p where p.id = plan_id and p.user_id = auth.uid()));
create policy "own shopping list" on public.shopping_list_items for all
  using (exists (select 1 from public.plans p where p.id = plan_id and p.user_id = auth.uid()))
  with check (exists (select 1 from public.plans p where p.id = plan_id and p.user_id = auth.uid()));

-- Читаемые всем аутентифицированным (запись — только service_role, т.е. скраперы/сид):
create policy "read products" on public.products for select to authenticated using (true);
create policy "read ingredients" on public.ingredients for select to authenticated using (true);
create policy "read stores" on public.stores for select to authenticated using (true);
create policy "read ingredient_products" on public.ingredient_products for select to authenticated using (true);
create policy "read recipes" on public.recipes for select to authenticated using (is_public or author_id = auth.uid());
create policy "read recipe_ingredients" on public.recipe_ingredients for select to authenticated using (true);
