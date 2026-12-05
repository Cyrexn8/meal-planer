# PLAN2.md — ТЗ №2: режим «без магазина», свайп-лента рецептов, редизайн

Дата: 2026-12-04. Рабочая директория: `D:\Zcode projects\Meal planer` (пробелы в пути — всегда в кавычках).

Перед стартом прочитай [PROGRESS.md](PROGRESS.md) (текущее состояние, «живые» нюансы API, как запускать) и [PLAN.md](PLAN.md) (исходное ТЗ; правила §11 действуют). **При конфликте документов побеждает этот файл.**

## 0. Контекст и цели

Фазы 1–5 исходного ТЗ выполнены: БД + RLS, скраперы Ленты/ВкусВилла, планировщик (КБЖУ ±15%), страницы входа/профиля/плана/покупок. Проблема, ради которой делается эта работа: планировщик **выбрасывает рецепт, если хоть один его ингредиент недоступен в каталоге магазина** (у Ленты нет болгарского перца, у ВкусВилла — части специй → рецепты молча выпадают). Плюс дизайн — 150 строк базового CSS.

Решения пользователя (зафиксированы, не менять):
1. **Магазин становится опцией, а не требованием.** Новый режим «Без магазина»: генерируем только меню + список покупок в граммах, без цен. Данные магазинов и скраперы НЕ удалять.
2. **Свайп-лента рецептов** — отдельная страница (пункт меню «Лента»): карточка рецепта, свайп вправо/кнопка ♥ = нравится, влево/✗ = не нравится. Оценки сохраняются в БД и влияют на генерацию.
3. **Редизайн** в направлении «свежий светлый»: белое + изумрудный акцент, чипы КБЖУ с цветовым кодированием, прогресс-бары дня к целям, шрифт Manrope. Mobile-first.

## 1. Миграция `supabase/migrations/003_swipe_storeless.sql`

Сначала посмотри фактические `not null` в [001_init.sql](supabase/migrations/001_init.sql) — опирайся на реальный файл, не на это ТЗ:

```sql
-- Режим «без магазина»
alter table public.plans alter column store_id drop not null;          -- если store_id not null
alter table public.shopping_list_items alter column product_id drop not null;  -- если not null
alter table public.shopping_list_items alter column qty drop not null;
alter table public.shopping_list_items alter column price_total drop not null;

-- Оценки рецептов (свайпы)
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

-- Гранты по паттерну 002_grants.sql (грант «all tables» из 002 НЕ покрывает новые таблицы)
grant all on public.recipe_ratings to service_role;
grant all on public.recipe_ratings to authenticated;
```

Применение: попроси пользователя вставить SQL в Supabase SQL Editor (или psql, если есть connection string). Проверка: `select * from recipe_ratings limit 1` не падает; `plans.store_id` nullable. Пока пользователь применяет — продолжай фазы, не зависящие от БД.

## 2. Планировщик [frontend/src/lib/planner.ts](frontend/src/lib/planner.ts)

Ядро — чистая функция, менять без сети:

- `PlanRequest`: `ingredientPricePer100g` и `ingredientAvailable` становятся **опциональными** (`?`). Новое поле:
  ```ts
  /** recipeId → оценка пользователя; dislike исключает рецепт, like повышает частоту */
  recipeRatings?: Record<string, 'like' | 'dislike'>
  ```
- `filterCandidates`: (а) рецепт с `recipeRatings[id] === 'dislike'` — исключается; (б) проверка доступности ингредиентов — **только если** `req.ingredientAvailable !== undefined`. Без карты доступности кандидат — каждый рецепт нужного meal_type, не содержащий исключённых ингредиентов.
- `recipeCost`: если `req.ingredientPricePer100g === undefined` → сразу `null` (без цен). Логика с картой цен не меняется.
- Бюджет: в `planScore` и дневном скоре — штраф за превышение бюджета **только когда цены есть** (`dayCost` вернул число). Без цен бюджет игнорируется целиком (UI его и не показывает).
- Выбор с весами: заведи `pickWeighted(pool, ratings, rand)` — кандидаты слота после фильтрации, вес like = 3, прочие = 1. Использовать её и в жадной инициализации, и в случайных заменах локального поиска. КБЖУ-скор остаётся главным критерием — веса влияют только на предложение кандидатов.
- Новая функция `buildIngredientNeeds(items, req): Map<string, number>` — агрегация need_g по ингредиентам (вынести из `buildShoppingList`, переиспользовать там; поведение списка покупок с магазином не меняется).
- `generatePlan` — принимать опциональные карты; слоты/скоры/рандомизация без изменений.

## 3. Слой данных [frontend/src/lib/planData.ts](frontend/src/lib/planData.ts)

- `GenerateOptions.storeSlug: StoreSlug | null` — null = без магазина; тогда `fetchStoreData` не вызывается, `budgetPerDay` не передаётся.
- `generatePlanLocal`: всегда подтягивает оценки и передаёт их в `generatePlan` как `recipeRatings` (страницам не нужно думать об этом).
- Новые функции:
  ```ts
  export async function fetchRecipeRatings(): Promise<Record<string, 'like' | 'dislike'>>
  export async function saveRecipeRating(recipeId: string, rating: 'like' | 'dislike'): Promise<void>
    // upsert, onConflict: 'user_id,recipe_id'
  export async function deleteRecipeRating(recipeId: string): Promise<void>  // для «отменить»
  ```
  RLS сам ограничит строки текущим пользователем.
- `savePlan`: при `storeSlug === null` — `store_id: null`; список покупок — строки `{ plan_id, ingredient_id, need_g, product_id: null, qty: null, price_total: null }` из `buildIngredientNeeds` (нужны названия ингредиентов — `storeData.ingredientById` недоступен без магазина: подтяни `ingredients` отдельным select id,name — добавь `fetchIngredientNames()`).

## 4. Эмодзи рецептов `frontend/src/lib/recipeEmoji.ts`

```ts
export function recipeEmoji(recipe: { title: string; meal_types: MealType[] }): string
```
Таблица ключевых слов по title (порядок важен): суп → 🍲, салат → 🥗, овсян/каш/греч/пшен/рис/булгур → 🥣, омлет/яичн/шакшук → 🍳, паста/макарон/спагетти/лапш → 🍝, сырник/творог → 🥞, бутерброд/тост/сэндвич → 🥪, котлет/тефте/фарш → 🍖, куриц → 🍗, рыб → 🐟, запекан/лазан → 🥘, кекс/панкейк/блин → 🥞, яблок/банан/фрукт/ягод/смузи → 🍓, орех → 🥜, шок/конфет/десерт/печен → 🍪. Фолбэк по meal_types: breakfast → 🍳, snack → 🍎, lunch → 🍛, dinner → 🍽️. Не стремись к полноте — простая упорядоченная таблица `[regex, emoji]`.

## 5. Страница «Лента» `/swipe`

Новый роут в [router.tsx](frontend/src/router.tsx), пункт меню в [App.tsx](frontend/src/App.tsx): Планы · **Лента** · Рецепты · Профиль.

Структура: `pages/Swipe.tsx` (данные/состояние/сводка) + `components/SwipeDeck.tsx` (механика) + `components/RecipeCardView.tsx` (визуал карточки — переиспользуется в /recipes).

- **Данные**: `fetchRecipes()` + `recipe_ingredients` (amount_g) + `ingredients` (id→name) + `fetchRecipeRatings()`. Колода = рецепты без оценки, перемешанные. Счётчик «N из M» + живые ♥/✗ счётчики.
- **Карточка** (RecipeCardView): крупный эмодзи-блок на мягком градиенте, title, бейджи meal_types, ⏱ минуты, чипы КБЖУ **на порцию**, ингредиенты «Название · N г» (amount_g / servings, округлять), шаги (нумерованный список; карточка со скроллом, max-height).
- **Механика** (SwipeDeck, pointer events — мышь+тач одним кодом):
  - pointerdown на верхней карточке → capture, отключить transition;
  - move → `translate(dx, dy*0.25) rotate(dx/24deg)`; штампы «Нравится ♥» / «Не это ✗» (появляются по мере наклона, opacity = |dx|/110);
  - pointerup → |dx| ≥ 110 → улёт (transition 0.3s, translate за экран, после 300ms — решение), иначе пружина назад (transition 0.25s);
  - под колодой видна следующая карточка (scale 0.96, чуть ниже);
  - кнопки ♥ / ✗ / ↩ и клавиши → → like, ← → dislike; кнопки дублируют жест;
  - **Отмена (↩)**: история последних решений; `deleteRecipeRating` + вернуть карточку в начало колоды;
  - каждое решение сразу `saveRecipeRating` (перезагрузка страницы не теряет оценки);
- **Конец**: сводка «Оценено N · ♥ X · ✗ Z», кнопки «Сгенерировать план» (→ /plan/new) и «Смотреть заново» (колода = все рецепты заново, upsert перезапишет).

## 6. Страница «Рецепты» /recipes (сейчас заглушка)

Каталог той же карточкой (RecipeCardView): поиск по названию, чип-фильтр по типу приёма (Все/Завтрак/Обед/Ужин/Перекус), сетка `auto-fill minmax(260px, 1fr)`. На карточке кнопки ♥/✗, синхронизированные с оценками (повторное нажатие снимает оценку → deleteRecipeRating). Оценки видно и здесь, и в ленте — единое состояние.

## 7. Страницы планов — режим без магазина

- [PlanNew.tsx](frontend/src/pages/PlanNew.tsx): третья опция магазина «Без магазина (только меню)» — **по умолчанию**; поле бюджета видно только при выбранном магазине. Подсказка: «Оцените рецепты в Ленте — план будет точнее. Оценено: N» со ссылкой /swipe.
- [PlanView.tsx](frontend/src/pages/PlanView.tsx): строка «Магазин: …» скрыта для планов без магазина (embed stores вернёт null). В панели «Заменить»: альтернативы того же meal_type, исключая дизлайкнутые и текущий, сортировка по |kcal − kcal текущего|, slice 12. Карточки дней: прогресс-бары дня к целям (см. §8). «Перегенерировать» оставить как есть (redirect на /plan/new) — это осознанный backlog, не расширять.
- [PlanList.tsx](frontend/src/pages/PlanList.tsx) (список покупок): для строк без `products` — строка «Ингредиент · ≈N г» с чекбоксом, колонки цен пустые; итог «Всего: X ₽» показывать только если есть хоть одна цена, иначе подпись «Режим без магазина — без цен». В списке планов колонка магазина «—» для планов без магазина. Список планов перевести с таблицы на карточки-строки.

## 8. Редизайн — перестройка [frontend/src/styles/global.css](frontend/src/styles/global.css) + index.html

Без UI-библиотек и Tailwind. Один CSS-файл (~500–600 строк), Manrope:

- index.html: `<link rel="preconnect" href="https://fonts.googleapis.com">`, `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>`, `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;700;800&display=swap">`.
- Переменные:
  ```css
  :root {
    --bg: #f6f8f6; --surface: #ffffff; --surface-2: #eef4f0;
    --text: #1a2b23; --text-muted: #64748b;
    --primary: #10b981; --primary-dark: #059669; --primary-contrast: #fff;
    --danger: #ef4444; --kcal: #f59e0b; --protein: #3b82f6; --fat: #f43f5e; --carbs: #14b8a6;
    --border: #e2e8f0; --radius: 16px; --radius-sm: 10px;
    --shadow: 0 1px 2px rgba(16,24,40,.06), 0 4px 12px rgba(16,24,40,.06);
    --shadow-lg: 0 10px 30px rgba(16,24,40,.12);
    --font: 'Manrope', system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif;
  }
  ```
- **Хедер**: sticky, фон rgba(255,255,255,.85) + backdrop-filter: blur(10px); логотип «● Питание» (зелёная точка); навигация «пилюлями» (padding 6/12, radius-full, активная — залитая primary).
- **Карточки**: radius 16, `--shadow`; заголовок страницы 24–28px/800.
- **Чипы**: `.chip` (фон — 12% цвета, текст — цвет) + `.chip-kcal/.chip-protein/.chip-fat/.chip-carbs` по кодированию: ккал янтарный, белок синий, жиры розовый, углеводы бирюзовый. `.badge` — тип приёма пищи, нейтральный.
- **Кнопки**: primary заливка + hover translateY(-1px) с тенью; `.btn.ghost` — прозрачная с бордером; `.btn.small`. FOCUS-visible обводки обязательны.
- **Формы**: focus ring `box-shadow: 0 0 0 3px rgba(16,185,129,.18)`; слайдер и чекбоксы `accent-color: var(--primary)`; выбор магазина — radio-pills (styled label, checked = заливка).
- **Карточка дня**: заголовок «День N · Пн · 1850 ккал» + 4 тонких прогресс-бара (ккал/Б/Ж/У) к `plan.targets`; заполнение = min(100, факт/цель×100)%, цвет primary внутри 85–115%, иначе `--kcal`-warning. Приёмы — строки `.meal-row`: эмодзи, тип, название, чипы на порцию×servings, бейдж «×2 порции», [Заменить].
- **Свайп**: `.swipe-deck` (relative, height ~540px), `.swipe-card` (absolute, inset 0, radius 24, shadow-lg), штампы — крупные повёрнутые ±12° надписи с рамкой 3px (зелёная/красная), opacity инлайн. `@media (prefers-reduced-motion: reduce)` — отключить анимации.
- **Список покупок**: строки-карточки с кастомным чекбоксом, checked → opacity .55 + line-through; группы по категориям.
- Mobile-first; ≥720px — дни плана сеткой в 2 колонки; контент max-width 960px.

## 9. Порядок работ и чекпоинты

Веди фазы в TodoWrite, после каждой — короткий отчёт пользователю. Чекпоинты не сходятся — честно пиши, не подгоняй.

1. **planner.ts + тест**: обновить [scripts/planner-test/test.cjs](scripts/planner-test/test.cjs): (а) storeless — все рецепты кандидаты, cost null, генерация успешна; (б) dislike не появляется ни в одном из 30 сидов; (в) like встречается чаще среднего нейтрального; (г) старые сценарии с магазином не сломаны. CP: `npx tsc --noEmit` чисто (из frontend/), тест зелёный.
2. **Миграция 003** + применение (попросить пользователя; пока не применена — код дальше писать можно). CP: select из recipe_ratings работает, plans.store_id nullable.
3. **planData.ts**: storeless + рейтинги. CP: tsc чисто.
4. **Редизайн**: global.css + index.html + App.tsx. CP: `npm run build` зелёный, страницы планов/профиля в новом стиле в dev.
5. **Лента /swipe** (+ recipeEmoji, RecipeCardView). CP: свайп мышью и с клавиатуры, оценки сохраняются (перезагрузка — на месте), отмена работает, счётчики верны.
6. **Каталог /recipes**. CP: поиск + фильтр, кнопки ♥/✗ синхронны с лентой.
7. **PlanNew/PlanView/PlanList** под storeless и новый дизайн. CP: e2e — план без магазина (прогресс-бары, список покупок в граммах без цен); регресс — план с Лентой: цены в списке на месте; дизлайкнутый рецепт не появляется в новом плане.
8. **PROGRESS.md**: статус, решения, чекпоинты, оставшийся backlog (README, workflows, регенерация in-place, сравнение магазинов).

## 10. Правила

- Действуют правила PLAN.md §11: без git push/remote без разрешения; секреты только в env; минимум зависимостей (новых НЕ добавлять); не расширять скоуп.
- **Регулярки и строки с бэкслэшами записывай инструментами Write/Edit, не через bash heredoc** — heredoc съедает уровень экранирования (урок из фазы 1).
- Живые страницы проверяй в dev (`npm run dev` из frontend/ — запусти заново, старый фоновый процесс мёртв).
- Всё, что не описано (in-place регенерация, сравнение магазинов, README/workflows) — backlog, не делать.
