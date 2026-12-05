import { useEffect, useRef, useState } from 'react'
import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './lib/supabase'

function App() {
  const [session, setSession] = useState<Session | null>(null)
  const navigate = useNavigate()
  // Проверка «нет профиля → онбординг» — один раз на появление сессии (PLAN3.md §5);
  // userId, для которого уже проверили, — чтобы не дёргать БД на каждый рендер
  const profileCheckedFor = useRef<string | null>(null)

  useEffect(() => {
    supabase.auth
      .getSession()
      .then(({ data }) => setSession(data.session))
      .catch(() => setSession(null))
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, s) => setSession(s))
    return () => subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (!session) {
      profileCheckedFor.current = null
      return
    }
    const userId = session.user.id
    if (profileCheckedFor.current === userId) return
    profileCheckedFor.current = userId
    let ignore = false
    ;(async () => {
      try {
        const { data, error } = await supabase
          .from('profiles')
          .select('user_id')
          .eq('user_id', userId)
          .maybeSingle()
        // ошибка чтения (RLS/сеть) — не редиректим, чтобы не зациклить пользователя
        if (ignore || error) return
        const path = window.location.pathname
        if (data === null && path !== '/onboarding' && path !== '/profile') {
          navigate('/onboarding', { replace: true })
        }
      } catch {
        /* сеть/RLS — не редиректим */
      }
    })()
    return () => {
      ignore = true
    }
  }, [session, navigate])

  async function signOut() {
    await supabase.auth.signOut()
    setSession(null)
  }

  return (
    <>
      <header className="app-header">
        <NavLink to="/plans" className="app-logo">
          <span className="logo-dot" aria-hidden="true"></span>
          Питание
        </NavLink>
        <nav>
          <NavLink to="/plans">Планы</NavLink>
          <NavLink to="/swipe">Лента</NavLink>
          <NavLink to="/recipes">Рецепты</NavLink>
          <NavLink to="/profile">Профиль</NavLink>
          {session ? (
            <a
              href="/login"
              onClick={(e) => {
                e.preventDefault()
                void signOut()
              }}
            >
              Выход
            </a>
          ) : (
            <NavLink to="/login">Вход</NavLink>
          )}
        </nav>
      </header>
      <main className="page">
        <Outlet />
      </main>
    </>
  )
}

export default App
