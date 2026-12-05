import { createBrowserRouter } from 'react-router-dom'
import App from './App'
import Login from './pages/Login'
import Profile from './pages/Profile'
import PlanNew from './pages/PlanNew'
import PlanView from './pages/PlanView'
import PlanList from './pages/PlanList'
import Recipes from './pages/Recipes'
import Swipe from './pages/Swipe'
import Onboarding from './pages/Onboarding'

export const router = createBrowserRouter([
  {
    path: '/',
    element: <App />,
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
])
