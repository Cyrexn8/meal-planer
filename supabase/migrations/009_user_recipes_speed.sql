-- 009_user_recipes_speed.sql (PLAN6.md §1)
-- Свои рецепты: запись/правка/удаление только владельцем (select уже покрыт
-- политикой "read recipes": is_public or author_id = auth.uid() — 001_init.sql)
create policy "insert own recipes" on public.recipes for insert to authenticated
  with check (author_id = auth.uid());
create policy "update own recipes" on public.recipes for update to authenticated
  using (author_id = auth.uid()) with check (author_id = auth.uid());
create policy "delete own recipes" on public.recipes for delete to authenticated
  using (author_id = auth.uid());

-- Состав своих рецептов: в 001 у recipe_ingredients была ТОЛЬКО select-политика
-- (сид писал service-ключом) — без этих политик RecipeEditor не может записать
-- граммовку. Владелец = автор рецепта, к которому относится строка состава.
create policy "insert own recipe_ingredients" on public.recipe_ingredients
  for insert to authenticated
  with check (
    exists (
      select 1 from public.recipes r
      where r.id = recipe_id and r.author_id = auth.uid()
    )
  );
create policy "delete own recipe_ingredients" on public.recipe_ingredients
  for delete to authenticated
  using (
    exists (
      select 1 from public.recipes r
      where r.id = recipe_id and r.author_id = auth.uid()
    )
  );

-- Скорость готовки рациона
alter table public.plans add column speed_mode text
  check (speed_mode in ('fast','normal','any','slow'));
