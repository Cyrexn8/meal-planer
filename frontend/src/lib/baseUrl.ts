// Базовый путь приложения (PLAN5.md §Б.1): на GitHub Pages приложение живёт в
// подпапке, поэтому пути из БД ('/recipes/<slug>.jpg') префиксуются BASE_URL.
// Vite подставляет значение из конфига; здесь убираем завершающий слэш, чтобы
// склейка '${BASE_URL}${path}' работала и для '' (dev), и для '/meal-planer'.
const raw: string = import.meta.env.BASE_URL || '/'
export const BASE_URL = raw.endsWith('/') ? raw.slice(0, -1) : raw
