# PLAN.md — Техническое задание: MVP «Планировщик питания из реальных магазинов»

Дата: декабрь 2026. Рабочая директория: `D:\Zcode projects\Meal planer` (внимание: пробелы в пути — всегда в кавычках). Директория пуста, проект создаётся с нуля.

---

## 1. Что строим

Веб-приложение (UI на русском): пользователь задаёт профиль (пол/вес/активность/цель или ручные цели КБЖУ), количество дней и приёмов пищи, бюджет и предпочтения → приложение генерирует меню на каждый день из рецептурной базы → формирует список покупок с **реальными ценами и упаковками из реальных магазинов** (MVP: ВкусВилл и Лента, город-эталон: Ростов-на-Дону), суммирует стоимость и сверяет с бюджетом.

Пользовательские решения зафиксированы, не менять без вопроса:
- **Стек:** GitHub Pages (фронтенд) + Supabase (Postgres, Auth magic-link, RLS). Скраперы — Python, запускаются по расписанию в GitHub Actions, пишут в Supabase. Браузер НИКОГДА не ходит на сайты магазинов (CORS + антибот) — читает только готовые данные из Supabase.
- **MVP-магазины:** Лента и ВкусВилл (у обоих официальные открытые API — детали ниже). Остальные сети — вне MVP.
- **Город-эталон:** Ростов-на-Дону (каталоги привязаны к конкретному магазину).
- **Рецепты:** курированная база ~60–80 домашних рецептов, все ингредиенты — из канонического списка (~150 позиций). КБЖУ рецептов считается из таблицы состава ингредиентов, а не из данных магазина. Добавление своих рецептов — вне MVP.
- **Список покупок:** один магазин на весь план (пользователь выбирает магазин при создании плана). Сравнение между магазинами — вне MVP.
- **Оптимизация:** баланс КБЖУ (±от целей), разнообразие (без частых повторов), уклад в бюджет. Не минимизация цены любой ценой.

---

## 2. Структура репозитория

```
(D:\Zcode projects\Meal planer)/
├── frontend/                     # Vite + React + TypeScript (UI на русском)
│   ├── src/
│   │   ├── pages/                # Login, Profile, PlanNew, PlanView, PlanList, Recipes
│   │   ├── components/           # переиспользуемые UI-компоненты
│   │   ├── lib/
│   │   │   ├── supabase.ts       # клиент @supabase/supabase-js
│   │   │   ├── nutrition.ts      # Миффлин-Сан Жеор, распределение БЖУ
│   │   │   └── planner.ts        # генератор рациона (клиентский)
│   │   ├── App.tsx, main.tsx, router.tsx
│   │   └── styles/global.css     # единый CSS: CSS-переменные, карточки, таблицы; mobile-first
│   ├── .env.local.example        # VITE_SUPABASE_URL=, VITE_SUPABASE_ANON_KEY=
│   ├── index.html, package.json, tsconfig.json, vite.config.ts
├── scrapers/                     # Python 3.11+
│   ├── common/
│   │   ├── config.py            # env: SUPABASE_URL, SUPABASE_SERVICE_KEY; константы
│   │   ├── supabase_client.py   # REST-клиент: upsert/select (service key)
│   │   └── ratelimit.py         # токен-бакет, Retry-After
│   ├── providers/
│   │   ├── lenta.py
│   │   └── vkusvill.py
│   ├── matcher.py               # матчинг ингредиент→товар
│   ├── run_scraper.py           # CLI: python run_scraper.py --provider lenta|vkusvill [--limit-queries N]
│   └── requirements.txt         # httpx, (минимум остального; без тяжёлых зависимостей)
├── supabase/
│   └── migrations/001_init.sql   # схема + RLS (полный SQL в §4)
├── seed/
│   ├── ingredients.json          # ~150 канонических ингредиентов (формат в §6)
│   └── recipes.json              # ~60–80 рецептов (формат в §6)
├── scripts/
│   ├── seed.py                  # загрузка seed → Supabase (service key, идемпотентно по slug)
│   ├── validate_seed.py          # проверка: рецепты ссылаются только на существующие slug; КБЖУ в санитарных диапазонах
│   └── compute_recipe_kbju.py   # пересчёт КБЖУ рецептов из состава ингредиентов
├── .github/workflows/
│   ├── scrape.yml                # cron ежедневно + ручной запуск
│   └── deploy.yml                # сборка фронтенда → GitHub Pages
├── .gitignore                    # node_modules/, dist/, .env*, __pycache__/
├── README.md                     # установка, запуск, секреты, деплой
└── PLAN.md                       # этот файл
```

---

## 3. Предпосылки (что даёт пользователь)

- Пользователь **сам создаёт проект Supabase** (бесплатный тариф). Нужны от него: `SUPABASE_URL` (Project URL), `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`. В панели Supabase включить аутентификацию Email (magic link): Authentication → Providers → Email → Enable. Когда дойдёшь до фазы запуска скраперов, а ключей нет — остановись и запроси их у пользователя. Фаза 1 (скелет, схема, seed-файлы) выполняется БЕЗ ключей.
- GitHub-репозиторий создаётся пользователем ближе к деплою. Не создавать remote и не пушить без явного разрешения пользователя.
- Секреты никогда не в коде и не в коммитах: только `.env.local` (фронт), `.env` (скраперы, в .gitignore) и GitHub Secrets.

Сначала проверь окружение: `node --version && npm --version && python --version` (Git Bash). Если чего-то нет — сообщи пользователю, не изобретай обходные пути.

---

## 4. Схема Supabase (supabase/migrations/001_init.sql)

```sql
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
```

RLS (обязательно, сразу после таблиц):

```sql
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
```

Примечание: скраперы и seed-скрипты пишут через `service_role` key — RLS их не касается. Политика `for all` покрывает select/insert/update/delete для приватных таблиц.

---

## 5. Скраперы (Python, scrapers/)

### 5.1 Общее (common/)

- HTTP: `httpx.Client` с таймаутом 30 с; ретраи на 5xx/таймауты (3 попытки, экспоненциальная пауза).
- Rate limit: токен-бакет на провайдера (Лента: 2 запроса/сек; ВкусВилл: **жёстко 50 запросов/мин, ≤2 параллельно**, меньше официальных 55 — с запасом). При 429/503 — ждать по заголовку `Retry-After` (или 60 с, если заголовка нет).
- Запись в Supabase через REST: `POST {SUPABASE_URL}/rest/v1/products?on_conflict=store_id,external_id`, заголовки: `apikey: {SERVICE_KEY}`, `Authorization: Bearer {SERVICE_KEY}`, `Prefer: resolution=merge-differences,return=representation`. Пакет до 200 строк за запрос.
- Логирование: print с префиксом времени; в конце — сводка: сколько запросов сделано, сколько товаров записано, сколько ингредиентов покрыто.
- `run_scraper.py --provider lenta|vkusvill [--limit-queries N] [--dry-run]`: `--limit-queries N` — взять только первые N запросов (для отладки), `--dry-run` — не писать в базу, только вывести примеры распарсенных товаров.
- Каждый прогон: сначала `seed.py`-подобная проверка, что ингредиенты загружены в базу; скрапер берёт `queries` из таблицы `ingredients` (не из файла!) для своего store slug.
- Ключи из окружения: `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`. Локально: файл `scrapers/.env` (в .gitignore), загружать вручную в config.py (без python-dotenv можно, но лучше с ним).

### 5.2 Провайдер Ленты (providers/lenta.py)

Официальный открытый REST API (без авторизации вообще, проверен из датацентровых IP — GitHub Actions работает):

- Base URL: `https://integration.api.lenta.com`. Все методы GET, JSON.
- **Первым делом при реализации** — открыть `https://lenta.com/llms.txt` (это официальная документация API, отдаётся анонимно) и сверить имена параметров/эндпоинтов с этим ТЗ. Если расхождения — приоритет у llms.txt, зафиксировать в коде комментарием.
- Эндпоинты:
  - `GET /v1/stores` — список магазинов (id, адрес, город, координаты). Выбрать магазин в **Ростове-на-Дону** (фильтр по городу; если несколько — первый активный), сохранить его id в `stores.external_store_id` и использовать во всех запросах каталога.
  - `GET /catalog/v1/items?stores={store_id}&channel=lo&query={поиск}&limit=20` — поиск по названию. Параметры `retailBrand=lo`, `channel=lo` (обязателен; `lo`=доставка, `cc`=самовывоз) — сверить с llms.txt.
- Известные подводные камни (обязательно учесть):
  - **Цены приходят в копейках** (`prices.price`, `prices.priceRegular`, `discountPercentage`) — делить на 100.
  - Вес/объём: `weight.gross/net/package` вида `"1000мл"` → распарсить число + единицу; мл хранить как `weight_g=1000, unit='мл'`.
  - Наличие: `count`, `saleLimit` (count>0 → available=true).
  - URL товара: `https://lenta.com/product/{slug}`.
  - Фото: `cdn.api.lenta.com` (первые ~200px достаточно).
  - Без `categoryId` листинг ограничен окном в 1000 позиций — нам не страшно (мы делаем только targeted search по ~150 запросам), но не пытаться выкачивать каталог целиком.
  - API молодое, структура может меняться: первые 2–3 ответа логировать полностью (raw json), поля извлекать мягко (`.get()` + парсинг, падение одного товара не должно ронять прогон).
- Пайплайн прогона: получить store_id → для каждого ингредиента (`ingredients.queries` где store='lenta') выполнить поиск → нормализовать результаты (see ниже матчинг §6 выполняется в этом же прогоне после сбора) → upsert в `products` → матчинг → сводка.

### 5.3 Провайдер ВкусВилл (providers/vkusvill.py)

Официальный MCP-сервер (это обычный JSON-RPC 2.0, LLM не нужен):

- Endpoint: `POST https://mcp.vkusvill.ru/mcp` (Content-Type: application/json, Accept: application/json, accept-version заголовки — см. ниже).
- Флоу сессии:
  1. `POST` с телом `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"meal-planner","version":"0.1.0"}}}`. Из ответа взять заголовок **`mcp-session-id`**.
  2. Все дальнейшие запросы — с заголовком `mcp-session-id: {значение}`.
  3. Опционально `{"method":"tools/list"}` — получить схему инструментов (полезно для отладки, залогировать).
  4. Поиск: `{"method":"tools/call","params":{"name":"vkusvill_products_search","arguments":{"q":"...","page":1,"limit":20,"mode":"full"}}}` (sort опционально, например `price_asc`).
  5. Ответ — `result.content[]` с JSON-текстом товаров: название, цена (₽, уже в рублях — проверить на живых данных), вес/unit, URL, картинки, **КБЖУ/состав** (заполнять `products.kcal/protein/fat/carbs`).
- Лимиты: **55 запросов/мин официально; держим 50/мин, ≤2 параллельно.** На 429/503 — пауза по `Retry-After`.
- Отладка: если `initialize` отклоняет protocolVersion — прочитать текст ошибки и попробовать `"2024-11-05"`. Первые 2–3 ответа логировать целиком.
- Референсы (можно подсмотреть реализацию через web): `github.com/Elzehorn/vv_mcp` (MIT, client.py), `github.com/vkustech/vkusvill-cli`.
- Нюанс: без OAuth поиск не привязан к конкретному магазину Ростова (каталог федеральный, цены у ВкусВилла в основном единые по стране) — для MVP считаем `available=true` по умолчанию. Это зафиксированное упрощение, не бороться с ним.
- Если MCP недоступен/схема кардинально изменилась (после 3 разных попыток инициализации) — остановиться и сообщить пользователю. Не переключаться на неофициальные API без разрешения.

### 5.4 Матчинг (matcher.py, запуск после сбора товаров)

Для каждого ингредиента и каждого найденного товара:
1. Нормализация названия: lowercase, `ё→е`, убрать пунктуацию/регистр бренда, сжать пробелы.
2. Правила из `ingredients.match_rules`:
   - `include`: список regex — должен совпасть хотя бы один → базовый score 0.6–1.0 (сильнее совпадение → выше);
   - `exclude`: список regex — совпал → товар отбрасывается (например для куриной грудки: копчёное, маринованное, охлаждённое готовое);
   - `price_per_100g: [min, max]` — санитарный диапазон цены за 100 г (считается `price/weight_g*100`); вне диапазона → score × 0.5.
3. Upsert в `ingredient_products` (`on_conflict=ingredient_id,product_id`, при конфликте обновлять score). Товары без совпадения ни с одним ингредиентом — просто остаются в `products` (вне MVP их не показываем).
4. В сводке: сколько ингредиентов покрыто ≥1 товаром на каждый магазин; цель на живых данных — **≥80%**. Ингредиенты без матчей вывести списком (это сигнал доработать queries/include в seed).

---

## 6. Seed-данные

### 6.1 seed/ingredients.json — ~150 канонических ингредиентов

Формат (каждый элемент):

```json
{
  "slug": "kurinaya-grudka",
  "name": "Куриная грудка (филе)",
  "category": "Мясо и птица",
  "per100": {"kcal": 113, "protein": 23.6, "fat": 1.9, "carbs": 0.4},
  "queries": [
    {"store": "lenta", "q": "куриная грудка"},
    {"store": "lenta", "q": "филе куриное"},
    {"store": "vkusvill", "q": "куриная грудка"},
    {"store": "vkusvill", "q": "филе куриное"}
  ],
  "match_rules": {
    "include": ["кур(иная|иной)\\s+грудк", "филе\\s+кур"],
    "exclude": ["копч", "марин", "гриль", "готов"],
    "price_per_100g": [1.5, 15]
  }
}
```

Требования:
- Категории и примерный состав: Мясо и птица (~15: филе курицы/бедро/индейка, говядина, свинина, фарш...), Рыба и морепродукты (~10), Яйца и молочные (~12: яйца, молоко 2.5%, кефир, творог 5%/9%, сметана, сыры, масло сливочное...), Крупы, макароны, хлеб (~15: гречка, рис, овсянка, булгур, макароны, мука, хлеб...), Овощи и зелень (~25: картофель, морковь, лук, капуста, огурцы, помидоры, кабачки, свёкла, замороженные смеси...), Фрукты и ягоды (~12: яблоки, бананы, апельсины, лимон...), Бобовые, орехи, сухофрукты (~10: чечевица, фасоль, нут, грецкие, изюм...), Масла, соусы, специи, базовое (~15: масло растительное/оливковое, соль, перец, сахар, томатная паста, сметана-соусы...), Прочее (чай, кофе, какао ~5). Итого ~120–150.
- КБЖУ на 100 г брать из стандартных таблиц химсостава продуктов (типовых российских/USDA значений — это общеизвестные величины, точность ±10% достаточна). Сухие крупы — сухой вес; мясо/рыба — сырые; всё как принято в кулинарных таблицах. **Проверь самопроверкой здравого смысла**: гречка ~330–350 ккал, куриное филе ~110–120, молоко 2.5% ~52, огурцы ~15. Скрипт `validate_seed.py` должен флагать выбросы (ккал вне [10, 900]).
- `match_rules.include` обязателен для каждого ингредиента; `exclude` продумать для исключения готовых блюд/маринадов/копчёностей, которые ломают КБЖУ рецепта.
- `queries` — 1–3 на магазин, формулировки как в поисковой строке магазина (словоформы без склонений в начале слова).

### 6.2 seed/recipes.json — ~60–80 рецептов

Формат:

```json
{
  "slug": "grechka-s-kuricej",
  "title": "Гречка с курицей и овощами",
  "meal_types": ["lunch", "dinner"],
  "servings": 2,
  "minutes": 30,
  "steps": ["Отварите гречку...", "Обжарьте филе...", "Смешайте..."],
  "ingredients": [
    {"slug": "grechka", "amount_g": 150},
    {"slug": "kurinaya-grudka", "amount_g": 400},
    {"slug": "luk", "amount_g": 80}
  ]
}
```

Требования:
- Только ингредиенты из ingredients.json (validate_seed.py это проверяет — скрипт упадёт с понятным списком ошибок).
- `amount_g` — на все порции рецепта (в recipe_ingredients так и хранится).
- Пропорции реалистичные (на человека: 60–100 г сухой крупы, 120–200 г мяса/рыбы, 100–200 г овощей).
- meal_types: завтраков ~15 (каши, омлеты, творожные, сырники...), обедов ~20 (супы, горячее с гарниром, салаты с белком...), ужинов ~20, перекусов ~15 (творог/фрукты/бутерброды/орехи...). Один рецепт может относиться к нескольким типам.
- steps — 3–6 коротких шагов на русском, без markdown.
- Широкий диапазон КБЖУ на порцию: завтраки 300–550 ккал, обеды 450–750, ужины 350–650, перекусы 120–350 (проверяется validate_seed.py после пересчёта).
- Никакой экзотики из дефицитных ингредиентов: все рецепты должны быть приготовимы из базового набора (~150 позиций) в любом из двух магазинов.

### 6.3 Скрипты

- `compute_recipe_kbju.py`: КБЖУ рецепта = Σ (per100 × amount_g / 100) / servings. Округление до 1 знака. Запускается seed.py перед записью рецептов (результат кладётся в recipes.kcal/protein/fat/carbs).
- `seed.py`: читает оба JSON → upsert ингредиентов (`on_conflict=slug`) и рецептов (`on_conflict=slug`; recipe_ingredients перезаписываются: delete+insert по recipe_id). Нужны SUPABASE_URL + SERVICE_KEY.
- `validate_seed.py`: работает без сети: все slug рецептов существуют в ингредиентах; КБЖУ ингредиентов в санитарных диапазонах; у каждого meal_type достаточно рецептов (≥10); граммовки положительные. Запускать до seed.py.

---

## 7. Фронтенд (frontend/)

- **Vite + React 18 + TypeScript (strict), react-router-dom, @supabase/supabase-js.** Больше ничего тяжёлого: состояние — React hooks/контекст, стили — один глобальный CSS (CSS-переменные, карточки, адаптив, mobile-first). Никаких UI-библиотек и Tailwind.
- `vite.config.ts`: `base: process.env.VITE_BASE_PATH ?? '/'` (для GitHub Pages зададим потом). Эндпоинты Supabase из `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (.env.local).
- Страницы:
  - `/login` — email → `supabase.auth.signInWithOtp({ email })`, сообщение «ссылка отправлена»; редирект при сессии.
  - `/profile` — форма профиля (показатели, активность, цель, бюджет/день, исключённые ингредиенты — мультивыбор с поиском из `ingredients`); сохранение upsert в `profiles`; показ расчётных целей КБЖУ (nutrition.ts) с возможностью ручной правки (сохраняется в `targets`).
  - `/plan/new` — конфигурация: дней (3–14), приёмов пищи (3/4/5), магазин (радио: Лента / ВкусВилл), бюджет (по умолчанию из профиля), исключения (из профиля), цели (из профиля, можно изменить на один план) → кнопка «Сгенерировать» → расчёт planner.ts → сохранение plan + plan_items + shopping_list_items → редирект на `/plan/:id`.
  - `/plan/:id` — меню по дням (карточки дней × приёмы пищи: рецепт, КБЖУ приёма, стоимость порции); кнопка «Перегенерировать»; на каждом приёме «Заменить» → панель альтернатив того же meal_type с их КБЖУ/ценой (сохраняет замену).
  - `/plan/:id/list` — список покупок по категориям ингредиентов: товар, упаковка × кол-во, цена, чекбокс (обновляет `shopping_list_items.checked`); итог «Всего: X ₽» и сравнение с бюджетом (зелёный/красный).
  - `/recipes` — каталог публичных рецептов (название, типы, время, КБЖУ, шаги).
- Навигация: простой хедер (Мои планы / Рецепты / Профиль / Выход). Мобильная адаптация обязательна.

## 8. Планировщик (frontend/src/lib/planner.ts, чистая функция, без сети — данные подаются на вход)

- `nutrition.ts`:
  - Миффлин-Сан Жеор: m: `10×вес + 6.25×рост − 5×возраст + 5`; f: `…− 161`. × activity (1.2/1.375/1.55/1.725/1.9).
  - Цель: cut −15%, maintain 0%, bulk +10% от расчётного.
  - Белок: 1.6 г/кг (cut — 2.0), жир: 25% ккал / 9, углеводы: остаток ккал / 4. Ручные `targets` приоритетнее.
- `planner.ts`:
  - Слоты: meals_per_day=3 → [breakfast, lunch, dinner]; 4 → + snack после обеда; 5 → + snack после ужина.
  - Вход: рецепты (с per-serving КБЖУ и стоимостью), цели на день, exclusions, доступность ингредиентов в выбранном магазине (ingredient_products c score≥0.5, available=true).
  - Стоимость рецепта: Σ по ингредиентам amount_g/100 × (price/weight_g за 100 г) через лучший авто-матч. Рецепты с непокрытым ингредиентом исключаются из выбора для этого магазина.
  - Алгоритм: (1) фильтрация рецептов по meal_type/exclusions/доступности; (2) жадный рандомизированный выбор по слотам: минимизировать |дневная сумма − цель| по ккал и БЖУ, штраф за повтор рецепта в ≤3 соседних днях и за превышение бюджета дня; (3) локальный поиск: 2000 итераций случайных замен одного случайного слота, принимать замену при улучшении суммарного скора; score = Σ_дней (0.4×|Δkcal%| + 0.2×|Δprotein%| + 0.2×|Δfat%| + 0.2×|Δcarbs%|) + 0.5×повторы + бюджетные штрафы. Если за N итераций не сошлось к целям — возвращать лучший найденный + предупреждение в UI.
  - ГПСЧ с сидом (mulberry32) — план воспроизводим; «Перегенерировать» = новый сид.
  - Список покупок: агрегировать amount_g по всем выбранным рецептам × servings; для каждого ингредиента — лучший товар (score≥0.5, дешевле за 100 г, доступен); кол-во упаковок = ceil(need_g / weight_g); сохранить в shopping_list_items.

## 9. GitHub Actions

`.github/workflows/scrape.yml`:

```yaml
name: scrape
on:
  schedule:
    - cron: '0 3 * * *'   # 06:00 МСК ежедневно
  workflow_dispatch: { }
jobs:
  scrape:
    runs-on: ubuntu-latest
    timeout-minutes: 90
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with: { python-version: '3.12' }
      - run: pip install -r scrapers/requirements.txt
      - env:
          SUPABASE_URL: ${{ secrets.SUPABASE_URL }}
          SUPABASE_SERVICE_KEY: ${{ secrets.SUPABASE_SERVICE_ROLE_KEY }}
        run: |
          python scrapers/run_scraper.py --provider lenta  || echo "::warning::lenta failed"
          python scrapers/run_scraper.py --provider vkusvill || echo "::warning::vkusvill failed"
```

`.github/workflows/deploy.yml`: on push to main → npm ci + build (env VITE_SUPABASE_URL/VITE_SUPABASE_ANON_KEY из secrets, VITE_BASE_PATH='/<имя-репо>/') → actions/deploy-pages. Секреты в GitHub настраивает пользователь при создании репозитория — в README описать какие: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY.

---

## 10. Порядок реализации (фазы и чекпоинты)

Веди фазы в TodoWrite. После каждой фазы — самопроверка чекпоинта и краткий отчёт пользователю. Не прыгай между фазами.

1. **Скелет + схема + seed-файлы** (без сети и ключей): структура каталогов, vite-проект (npm create vite → react-ts, строгий TS, роутер, пустые страницы), `001_init.sql`, `ingredients.json` (~150), `recipes.json` (~60–80), `validate_seed.py` зелёный.
   Чекпоинт: `npm run build` проходит без ошибок; `python scripts/validate_seed.py` — 0 ошибок; `npx tsc --noEmit` чисто.
2. **Запросить у пользователя ключи Supabase** → применить `001_init.sql` (SQL Editor в панели Supabase или через psql) → `seed.py` заливает данные.
   Чекпоинт: в таблицах ingredients/recipies реальные строки; RLS виден в панели.
3. **Провайдер Ленты**: `--limit-queries 5 --dry-run` → `--limit-queries 5` (живая запись) → полный прогон. Затем матчинг.
   Чекпоинт: ≥10 товаров на тестовых запросах с правильными ценами (копейки→рубли!), весом, URL; после полного прогона ≥80% ингредиентов покрыты матчем.
4. **Провайдер ВкусВилл** (MCP): аналогично, с проверкой КБЖУ в товарах.
   Чекпоинт: товары с КБЖУ записаны; покрытие ≥80%.
5. **Планировщик + nutrition (TS)** + генерация плана локально (npm run dev, вход своей почтой — попросить пользователя подтвердить magic link из письма).
   Чекпоинт: план 7 дней × 3 приёма генерируется за <5 с, КБЖУ в ±15% от целей, список покупок с ценами и итогом.
6. **Страницы списка покупок/замен/профиль доводка + README + workflows.**
   Чекпоинт: e2e вручную: вход → профиль → план → список покупок с реальными ценами; README описывает установку/запуск/секреты.

---

## 11. Правила для агента-имплементора

- Работай в `D:\Zcode projects\Meal planer` (пробелы в пути — кавычки в шелле). Не выходи за пределы проекта.
- Никаких push/commit в удалённые репозитории без явного разрешения; git init локально можно (пользователь подключит remote сам).
- Секреты только через окружение; попавшие в файлы ключи — сразу удалить и сообщить.
- Зависимости — минимальные (httpx на Python; на фронте только react, react-dom, react-router-dom, @supabase/supabase-js).
- Не добавляй новые магазины, неофициальные API, фичи вне этого ТЗ. Расширение — после MVP.
- Живые API могут отличаться от описанного: первые ответы логируй, структуру проверяй, парсинг делай устойчивым (отсутствие поля ≠ падение прогона). Если API кардинально не совпадает — остановись и спроси, не изобретай реверс-инжиниринг.
- Каждую фазу завершай коротким отчётом: что сделано, что проверено, что дальше. Если что-то из чекпоинта не сходится — честно сообщи, не подгоняй.
