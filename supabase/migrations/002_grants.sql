-- Права API-ролей на таблицы public-схемы.
-- Новые проекты Supabase (2025+) не выдают права автоматически таблицам,
-- созданным через SQL Editor — выполняется после 001_init.sql.
-- RLS при этом продолжает ограничивать строки: это только table-level права.

grant usage on schema public to anon, authenticated, service_role;

-- service_role (скрипты: seed, скраперы) — полный доступ
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;

-- authenticated (фронтенд) — доступ ко всем таблицам на уровне привилегий;
-- строки по-прежнему фильтрует RLS (свои планы/профиль; каталог — только select)
grant all on all tables in schema public to authenticated;
grant all on all sequences in schema public to authenticated;
