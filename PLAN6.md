# PLAN6.md — ТЗ №6: публикация (GitHub Pages + cron-скрейпинг) + свои рецепты + скорость рациона + in-place «Перегенерировать»

Дата: 2026-12-06. Рабочая директория: `D:\Zcode projects\Meal planer` (пробелы в пути — кавычки).

Перед стартом прочитай [PROGRESS.md](PROGRESS.md) (этапы 1–5 закрыты; живые нюансы Supabase/тестов/e2e), [PLAN.md](PLAN.md) §11 (правила; действуют). **При конфликте побеждает этот файл.**

Репо: https://github.com/Cyrexn8/meal-planer, local main = origin/main. **git push делает ТОЛЬКО пользователь** — в конце этапа дай ему список того, что запушить.

## 0. Состав этапа (интерпретации зафиксированы, не менять)

**А. Публикация в продакшен**: deploy.yml (GitHub Pages), scrape.yml (ежедневный cron-скрейпинг цен), README.md, favicon, чек-лист настроек для пользователя (Pages, Secrets, Supabase Auth URL).

**Б. In-place «Перегенерировать»** (PlanView): пересоздаёт план НА МЕСТЕ (новый сид, те же параметры) — пересохранение позиций + пересчёт списка покупок; без редиректа на /plan/new.

**В. Свои рецепты через форму**: пользователь добавляет свои рецепты в /recipes (ингредиенты только из 120 канонических, КБЖУ считается автоматически, инвентарь тегируется сам), они участвуют в генерации планов наравне с общими. Редактирование/удаление своих.

**Г. Скорость готовки рациона**: у рецепта уже есть `minutes`. Новая настройка при генерации — «Скорость готовки», 4 режима:
- **Смешанный (по умолчанию)** — без фильтра, как сейчас;
- **Быстрый** — только рецепты ≤ 15 мин;
- **Обычный** — только ≤ 45 мин (включая рецепты без minutes — считаем их обычными);
- **Ресторанный** — только > 45 мин.

Семантика фильтра: `minutes` null → не fast, не slow, но normal-да. Пустой пул при выбранном режиме — честная ошибка планировщика (блокеры уже умеют список; добавить в сообщение подсказку «Попробуйте режим "Смешанный"», когда пул опустел из-за speedMode — определить это можно по числу кандидатов слота ДО speed-фильтра > 0, ПОСЛЕ = 0).

## 1. Миграция `supabase/migrations/009_user_recipes_speed.sql`

```sql
-- Свои рецепты: запись/правка/удаление только владельцем (select уже покрыт
-- политикой "read recipes": is_public or author_id = auth.uid() — 001_init.sql)
create policy "insert own recipes" on public.recipes for insert to authenticated
  with check (author_id = auth.uid());
create policy "update own recipes" on public.recipes for update to authenticated
  using (author_id = auth.uid()) with check (author_id = auth.uid());
create policy "delete own recipes" on public.recipes for delete to authenticated
  using (author_id = auth.uid());

-- Скорость готовки рациона
alter table public.plans add column speed_mode text
  check (speed_mode in ('fast','normal','any','slow'));
```

Грантов не нужно (002 покрывает существующие таблицы). Применение: SQL пользователю, НЕ блокируясь. Проверка после: REST `plans?select=speed_mode` → 200; вставка своего рецепта из UI → 201.

## 2. Ядро: скорость + регенерация

### 2.1 Планировщик [planner.ts](frontend/src/lib/planner.ts)

- `PlanRequest.speedMode?: 'fast' | 'normal' | 'any' | 'slow'` (undefined ≡ 'any').
- `filterCandidates`: после всех существующих фильтров применить speed:
  - fast: `r.minutes != null && r.minutes <= 15`
  - normal: `r.minutes == null || r.minutes <= 45`
  - slow: `r.minutes != null && r.minutes > 45`
- Сообщение о пустом слоте (§0Г): если кандидаты этого meal_type БЕЗ speed-фильтра есть, а со speed-фильтром 0 — к warning добавить ` Скорость: попробуйте режим «Смешанный».`

### 2.2 Тест [scripts/planner-test/test.cjs](scripts/planner-test/test.cjs) — сценарий 11

Данные: в тест-наборе есть рецепты с разными minutes (сверься с фактическими тестовыми данными; если нет «быстрых» — добавь в тест-фикстуру 2–3 рецепта с minutes 10/50/null).
- (а) fast → все item'ы minutes ≤ 15;
- (б) normal → все ≤ 45, включая null-minutes;
- (в) slow → все > 45, null исключён;
- (г) 'any'/undefined → без фильтра (регресс);
- (д) empty-pool подсказка: fast + meal_type без быстрых → warning содержит «Скорость».

### 2.3 Регенерация [planData.ts](frontend/src/lib/planData.ts)

Новая `regeneratePlan(planId: string, userId: string): Promise<void>`:
1. Загрузить план (`plans`: days, meals_per_day, store_id, plan_slots, people, max_repeats, speed_mode, targets).
2. Собрать то же, что PlanNew: `fetchRecipes(userId)` (см. §3.2 — теперь с own), profile (excluded, diet_type, equipment) — как делает generatePlanLocal; слоты из plan_slots ?? slotsFor(meals_per_day).
3. `generatePlan` с **новым случайным сидом** (и targets из плана, уже масштабированные).
4. Пересохранение позиций: upsert `plan_items` **onConflict (plan_id, day, slot)** — констрейнт 006 как раз позволяет; НО days/slots те же по конфигурации плана, лишних строк не будет (миллисекунды не считаем: если план до 006 имел дубли — уже вычищены миграцией).
5. `rebuildShoppingList(planId, newItems, ..., storeSlug)` — СУЩЕСТВУЮЩАЯ функция, переиспользовать (checked сохранит).
6. Ошибки: если generatePlan вернул warning/пусто — прокинуть наверх (UI покажет), план не трогать.

### 2.4 Слой данных под скорость

- `GenerateOptions.speedMode?: 'fast'|'normal'|'any'|'slow'` → `generatePlan`; `savePlan` пишет `plans.speed_mode` (undefined → null, легаси-планы читаются как 'any').

## 3. Свои рецепты

### 3.1 UI на [Recipes.tsx](frontend/src/pages/Recipes.tsx)

- Кнопка «+ Свой рецепт» над сеткой → модал-редактор (переиспользовать `.picker-overlay`/`.picker-panel` паттерн; диалог широкий, max-width 640).
- Компонент `components/RecipeEditor.tsx` (используется и для создания, и для правки):
  - поля: название (required), типы приёмов (чипы meal_types, ≥1), порции (1–8), минуты (number, необязательно), инвентарь (EquipmentPicker — существующий), ингредиенты: строки «select из 120 канонических + граммы» с кнопками +/− (≥1 строка, граммы 1–2000), шаги (textarea, по шагу на строку, 1–8 непустых);
  - ингредиент-селект: список из `fetchAllIngredients()` (id, name, category — сгруппировать по category в optgroup), поиск не обязателен (select нативный), но сортировка по имени;
  - живой расчёт КБЖУ на порцию при вводе (см. 3.3) с показом чипов; блокировка «Сохранить» при kcal/порцию вне 50–1200 или суммы граммов < 20 (защита от мусора) — с понятным текстом почему;
  - сохранение: insert в `recipes` с `author_id = userId`, `is_public = false`, slug = транслит названия (кириллица→латиница, нижний регистр, дефисы); при ошибке уникальности slug — повтор с суффиксом `-2`, `-3`… до 5 попыток, затем `u-<8 случайных символов>`.
- Секция «Мои рецепты» над общим списком (или фильтр-чип «Мои»): карточки своих рецептов с кнопками «Изменить» (тот же RecipeEditor, update по id) и «Удалить».
- Удаление: `delete from recipes where id` — если рецепт referenced в plan_items, БД отдаст FK-ошибку (NO ACTION из 001) → поймать и показать «Рецепт используется в планах — сначала уберите его из планов» (soft-delete НЕ делать).
- Свои рецепты в каталоге помечены бейджем «Мой».

### 3.2 Планировщик видит свои рецепты

- `fetchRecipes(userId?: string)`: select `.or('is_public.eq.true,author_id.eq.<userId>')` (RLS уже разрешает select своих); вызвать с userId в `generatePlanLocal` и `regeneratePlan` (userId обязателен там — взять из сессии; RecipePicker/деки в PlanView грузят рецепты уже через страницы — проверить, что они тоже видят свои: PlanView грузит все рецепты отдельным select — добавить туда `.or` с uid).
- Свои рецепты проходят все фильтры (диета/инвентарь/нелюбимые/оценки) наравне с общими.

### 3.3 КБЖУ на клиенте

- Новая `computeRecipeKbju` в [nutrition.ts](frontend/src/lib/nutrition.ts): `Σ (per100 × amount_g / 100) / servings` — per100 брать из таблицы ingredients (колонки kcal/protein/fat/carbs уже есть) → нужна `fetchIngredientsWithNutrition()` (select id,name,category,kcal,protein,fat,carbs) — составить карту для редактора. Округление до 1 знака.

## 4. UI скорости

- [PlanNew.tsx](frontend/src/pages/PlanNew.tsx): пилюли «Скорость готовки»: Смешанный (по умолчанию) / Быстрый (до 15 мин) / Обычный (до 45 мин) / Ресторанный (45+ мин) → `opts.speedMode`.
- [PlanView.tsx](frontend/src/pages/PlanView.tsx): в шапке muted «скорость: Быстрый» при speed_mode ≠ 'any'/null. Рядом с кнопками — [Перегенерировать] (§5).

## 5. In-place «Перегенерировать» (PlanView)

- Кнопка «Перегенерировать» (там, где сейчас ссылка на /plan/new) → busy-состояние → `regeneratePlan(id, userId)` → перечитать items (state уже обновится — взять возвращённые новые items из regeneratePlan или перезагрузить select'ом) → тост/строка «План пересобран».
- При пустом результате/warning — показать текст, план не трогать.
- Старую ссылку-редирект убрать.

## 6. Публикация

### 6.1 `.github/workflows/deploy.yml`

```yaml
name: deploy
on:
  push:
    branches: [main]
  workflow_dispatch: {}
permissions:
  contents: read
  pages: write
  id-token: write
concurrency:
  group: pages
  cancel-in-progress: true
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20, cache: npm, cache-dependency-path: frontend/package-lock.json }
      - run: npm ci
        working-directory: frontend
        env:
          VITE_SUPABASE_URL: ${{ secrets.VITE_SUPABASE_URL }}
          VITE_SUPABASE_ANON_KEY: ${{ secrets.VITE_SUPABASE_ANON_KEY }}
          VITE_BASE_PATH: /meal-planer/
      - run: npm run build
        working-directory: frontend
        env:
          VITE_SUPABASE_URL: ${{ secrets.VITE_SUPABASE_URL }}
          VITE_SUPABASE_ANON_KEY: ${{ secrets.VITE_SUPABASE_ANON_KEY }}
          VITE_BASE_PATH: /meal-planer/
      - uses: actions/upload-pages-artifact@v3
        with: { path: frontend/dist }
  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v4
```

- Сверь [vite.config.ts](frontend/vite.config.ts): `base` должен читаться из `VITE_BASE_PATH` (было в ТЗ этапа 1 — проверить фактический код; если нет — добавить `base: process.env.VITE_BASE_PATH ?? '/'`).
- Картинки рецептов: путь `/recipes/<slug>.jpg` из БД префиксуется `BASE_URL` на фронте ([lib/baseUrl.ts](frontend/src/lib/baseUrl.ts) от этапа 5) — убедиться, что на Pages-пути `/meal-planer/recipes/...` собирается верно (локально проверить нечем — но логика та же, что в dev; в отчёте отметить, что проверится после первого деплоя).

### 6.2 `.github/workflows/scrape.yml`

По §9 PLAN.md (spec уже был): cron `'0 3 * * *'` (06:00 МСК) + workflow_dispatch; setup-python 3.12; `pip install -r scrapers/requirements.txt`; оба провайдера с env из секретов; падение одного = `::warning::`, не роняет второй; timeout-minutes: 90.

### 6.3 README.md

Структура: что это (скриншот-описание без скриншотов), стек (React+Vite+TS / Supabase / Python-скраперы), архитектура (браузер → Supabase; Actions → скрапинг → Supabase), запуск dev (npm install/dev, scrapers venv + .env), seed (scripts/seed.py), тесты (test.cjs + пересборка либ), миграции (список 001–009, как применять), деплой (Pages + secrets), cron. Секреты перечислить: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY.

### 6.4 favicon

`frontend/public/favicon.svg` — простой SVG (зелёная тарелка/🥗-стиль, 2–3 фигуры, без внешних зависимостей) + `<link rel="icon" type="image/svg+xml" href="/favicon.svg">` в index.html (путь тоже через BASE_URL? index.html — статика; для Pages в подпапке использовать относительный `./favicon.svg` — Vite обработает; проверить в dev и в build-выводе).

### 6.5 Чек-лист пользователю (в конце этапа, в отчёте фазы 6)

1. GitHub-репо → Settings → Pages → Source: **GitHub Actions**.
2. Settings → Secrets and variables → Actions → 4 секрета (имена в §6.3).
3. Supabase → Authentication → URL Configuration: Site URL = `https://cyrexn8.github.io/meal-planer/`; в Redirect URLs добавить `https://cyrexn8.github.io/meal-planer/**` (localhost:5173 оставить для dev).
4. Запушить (юзер) → дождаться Actions → открыть URL.

## 7. Порядок фаз и чекпоинты

Веди в TodoWrite; отчёт после каждой фазы; чекпоинты честно.

1. **Ядро**: planner speedMode + тест-сценарий 11 + planData speedMode. CP: test.cjs 11/11, tsc чисто.
2. **Миграция 009** → SQL пользователю (не блокируясь). CP после применения: speed_mode REST 200; свой рецепт insert→select→delete работает.
3. **Свои рецепты**: RecipeEditor + секция «Мои» на /recipes + fetchRecipes(userId) + computeRecipeKbju. CP: e2e dev — создание рецепта (КБЖУ совпадает с ручным расчётом по таблице), он появляется в каталоге с бейджем «Мой», правка сохраняется, удаление с FK-ошибкой показывает понятное сообщение; созданный рецепт участвует в генерации плана.
4. **Скорость UI**: PlanNew пилюли + PlanView бейдж + savePlan speed_mode. CP: e2e — «Быстрый» → все приёмы ≤15 мин (REST плана), «Ресторанный» при пустом пуле показывает подсказку «Скорость…».
5. **In-place «Перегенерировать»**: regeneratePlan + кнопка. CP: e2e — план 7×3, отмечено 2 пункта списка покупок «взято» → перегенерировать → новые блюда, checked сохранены, план_items без дублей (REST count = 21).
6. **Публикация**: README + deploy.yml + scrape.yml + favicon (+ vite base проверка). CP: `npm run build` зелёный с VITE_BASE_PATH=/meal-planer/ (dist/index.html содержит /meal-planer/ asset-пути); favicon в dist; workflows прошли YAML-санity (не запускались — запустятся после пуша юзера); чек-лист настроек в отчёте.
7. **Финал**: полный e2e на dev; PROGRESS.md; список «что запушить» пользователю.

## 8. Правила

- PLAN.md §11 в силе: push только пользователь; секреты только env (ключи не печатать); НОВЫХ npm-зависимостей не добавлять; скоуп = §0–7.
- Регулярки/бэкслэши — Write/Edit, не heredoc; ignore-флаг для эффектов; recipes UI-валидация на клиенте — блокировать мусор (§3.1), не молча пропускать.
- НЕ ломать: rebuildShoppingList/кэш/itemsRef (фикс юзера), миграции 006–008, фолбэки image_url.
- Прод-URL пока недоступен для живой проверки — части, зависящие от деплоя (asset-пути на Pages, favicon в проде, cron), проверяются структурно (build-вывод) и помечаются в отчёте «проверить после первого деплоя».
