-- Миграция 007 (PLAN5.md §Б.1): фото блюд.
-- recipes.image_url — относительный путь '/recipes/<slug>.jpg' (файлы кладёт
-- кураторская сессия в frontend/public/recipes/; seed.py пишет путь только если
-- файл существует). null = фото нет — фронт показывает эмодзи-фолбэк.
-- Выполнить в Supabase SQL Editor ДО первого seed-прогона, когда фото уже есть
-- (пока файлов нет, seed работает и без этой колонки — ключ image_url не пишется).

alter table public.recipes add column if not exists image_url text;

comment on column public.recipes.image_url is
  'Относительный путь к фото блюда от корня фронтенда (/recipes/<slug>.jpg); null = нет фото, фронт показывает эмодзи-фолбэк';
