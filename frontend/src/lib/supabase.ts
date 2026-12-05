import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string

if (!supabaseUrl || !supabaseAnonKey) {
  // Фаза 1 выполняется без ключей Supabase: приложение запускается,
  // но страницы, требующие базы, покажут сообщение о ненастроенном окружении.
  console.warn(
    'VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY не заданы — создайте frontend/.env.local по образцу .env.local.example',
  )
}

export const supabase = createClient(
  supabaseUrl ?? 'http://localhost:placeholder',
  supabaseAnonKey ?? 'placeholder-anon-key',
)
