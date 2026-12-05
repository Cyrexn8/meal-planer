# Планировщик питания

Веб-приложение: меню на N дней из базы рецептов под цели КБЖУ, список покупок с реальными ценами из «Ленты» и «ВкусВилла», свайп-лента оценок, кухонный инвентарь, типы питания (всеядное/пескетарианское/вегетарианское/веганское), планы на несколько человек, свои рецепты и настройка «скорость готовки».

Прод: `https://cyrexn8.github.io/meal-planer/` (GitHub Actions → Pages). Dev: `http://localhost:5173`.

## Стек

- **Фронтенд**: React 19 + TypeScript + Vite, react-router-dom, @supabase/supabase-js. Без UI-библиотек.
- **БД/авторизация**: Supabase (Postgres + RLS + Supabase Auth, вход по email/паролю).
- **Скраперы цен**: Python 3.12, httpx; Лента (публичный API `lenta.com`) и ВкусВилл (MCP), матчинг товаров к 120 каноническим ингредиентам.

## Архитектура

- Браузер → Supabase напрямую (RLS ограничивает доступ); план собирается **локально в браузере** (`frontend/src/lib/planner.ts`: жадный рандомизированный выбор + локальный поиск по дням, воспроизводимо по сиду).
- GitHub Actions (`scrape.yml`) → скрапинг цен обоих магазинов → запись в Supabase (`products`, `ingredient_products`) по cron 03:00 UTC (06:00 МСК); падение одного магазина = warning, второй не роняется.
- GitHub Actions (`deploy.yml`) → `npm run build` → GitHub Pages (`/meal-planer/`, base через `VITE_BASE_PATH`).

## Запуск dev

```bash
# фронтенд
cd frontend
npm install
# .env.local: VITE_SUPABASE_URL=... VITE_SUPABASE_ANON_KEY=...
npm run dev   # http://localhost:5173

# скраперы (одноразово / вручную)
python -m venv .venv && .venv/Scripts/activate   # Windows; linux: source .venv/bin/activate
pip install -r scrapers/requirements.txt
# scrapers/.env: SUPABASE_URL=... SUPABASE_SERVICE_KEY=...
python scrapers/run_scraper.py --provider lenta --limit-queries 5 --dry-run
python scrapers/run_scraper.py --provider vkusvill --limit-queries 5 --dry-run
```

## Seed рецептов

`python scripts/seed.py` — заливает 202 рецепта (только канонические 120 ингредиентов) в `recipes`/`recipe_ingredients`; пишет `image_url` только при существующем `frontend/public/recipes/<slug>.jpg`. Проверка перед заливкой: `python scripts/validate_seed.py`.

## Тесты

- Планировщик: `node scripts/planner-test/test.cjs` — 11 сценариев (магазин/storeless, оценки, слоты, люди, диеты, инвентарь, повторы, скорость). Перед запуском пересобрать либы:
  ```bash
  cd frontend && npx tsc --ignoreConfig src/lib/planner.ts src/lib/nutrition.ts src/lib/equipment.ts src/lib/diet.ts \
    --outDir ../scripts/planner-test --module commonjs --target es2022 --skipLibCheck --strict
  ```
- Матрица покрытия рецептов: `python scripts/matrix_report.py`.
- Линт/типы: `cd frontend && npm run lint && npx tsc -b`.

## Миграции (применять по порядку в Supabase SQL Editor)

| Файл | Что делает |
|---|---|
| `001_init.sql` | таблицы (stores, ingredients, products, ingredient_products, recipes, recipe_ingredients, plans, plan_items, shopping_list_items, profiles, recipe_ratings), RLS, базовые политики |
| `002_grants.sql` | гранты authenticated (новые проекты Supabase) |
| `003_swipe_storeless.sql` | таблица recipe_ratings; nullable-колонки для режима «без магазина» |
| `004_diet_people_slots.sql` | profiles.diet_type; plans.people, plans.plan_slots |
| `005_equipment.sql` | profiles.equipment, recipes.equipment |
| `006_plan_items_unique_slot.sql` | unique `(plan_id, day, slot)` в plan_items (идемпотентно) |
| `007_recipes_image_url.sql` | recipes.image_url (фото) |
| `008_plans_max_repeats.sql` | plans.max_repeats |
| `009_user_recipes_speed.sql` | RLS-политики своих рецептов (recipes + recipe_ingredients); plans.speed_mode |

## Деплой (GitHub Pages)

1. Настройки репо → **Pages → Source: GitHub Actions**.
2. **Secrets and variables → Actions**, 4 секрета:
   - `SUPABASE_URL` — URL проекта (для scrape.yml);
   - `SUPABASE_SERVICE_ROLE_KEY` — service-ключ (для scrape.yml; **никогда** не попадает в фронтенд);
   - `VITE_SUPABASE_URL` — тот же URL проекта (вшивается в бандл фронтенда);
   - `VITE_SUPABASE_ANON_KEY` — anon-ключ (RLS защищает данные).
3. Supabase → **Authentication → URL Configuration**: Site URL = `https://cyrexn8.github.io/meal-planer/`; в Redirect URLs добавить `https://cyrexn8.github.io/meal-planer/**` (localhost:5173 оставить для dev).
4. Пуш в `main` → Action `deploy` → сайт. Cron-скрейпинг включится сам (schedule); разово можно запустить из Actions кнопкой **Run workflow**.

## Замечания по приватности

Секреты только через env (`scrapers/.env`, `frontend/.env.local`, GitHub Secrets) — в репозитории их нет. Service-ключ используется только в CI/скриптах на своей машине.
