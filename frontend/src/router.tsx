import { createBrowserRouter, Link } from 'react-router-dom'
import App from './App'
import Login from './pages/Login'
import Profile from './pages/Profile'
import PlanNew from './pages/PlanNew'
import PlanView from './pages/PlanView'
import PlanList from './pages/PlanList'
import Recipes from './pages/Recipes'
import Swipe from './pages/Swipe'
import Onboarding from './pages/Onboarding'

// приложение живёт в подпапке на GitHub Pages: BASE_URL = '/meal-planer/' (прод) или '/' (dev) —
// без basename роутер не сопоставляет /meal-planer/... с маршрутами и показывает свой «404»
const rawBase = import.meta.env.BASE_URL || '/'
const basename = rawBase !== '/' && rawBase.endsWith('/') ? rawBase.slice(0, -1) : rawBase

export const router = createBrowserRouter(
  [
    {
      path: '/',
      element: <App />,
      // несуществующие URL (в т.ч. через Pages-404.html): дружелюбный экран вместо
      // дефолтного «Unexpected Application Error / Hey developer»
      errorElement: (
        <div className="card" style={{ textAlign: 'center', maxWidth: 480, margin: '40px auto' }}>
          <h1 style={{ marginTop: 0 }}>Страница не найдена</h1>
          <p className="muted">Проверьте адрес или вернитесь на главную.</p>
          <Link className="btn" to="/">Мои планы</Link>
        </div>
      ),
      children: [
        { index: true, element: <PlanList /> },
        { path: 'login', element: <Login /> },
        { path: 'onboarding', element: <Onboarding /> },
        { path: 'profile', element: <Profile /> },
        { path: 'plan/new', element: <PlanNew /> },
        { path: 'plan/:id', element: <PlanView /> },
        { path: 'plan/:id/list', element: <PlanList /> },
        { path: 'plans', element: <PlanList /> },
        { path: 'swipe', element: <Swipe /> },
        { path: 'recipes', element: <Recipes /> },
      ],
    },
  ],
  { basename },
)
