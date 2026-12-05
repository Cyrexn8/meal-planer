// Вход/регистрация по паролю (PLAN3.md §4): письмо-подтверждение один раз при
// регистрации, дальше вход email+пароль без писем. «Забыли пароль?» — письмо
// восстановления; клик по ссылке из письма открывает здесь форму нового пароля
// (событие PASSWORD_RECOVERY). Редирект «нет профиля → онбординг» делает App.tsx.
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'

type Tab = 'login' | 'register'
type Screen = 'form' | 'confirm-email' | 'new-password'

/** Ссылка восстановления содержит type=recovery (в query или hash) — по ней
 *  отличаем «пришли задать новый пароль» от обычного входа (иначе авто-редирект
 *  при наличии recovery-сессии унёс бы пользователя с формы нового пароля). */
const isRecoveryUrl = () => /[?&#]type=recovery/.test(window.location.href)

export default function Login() {
  const navigate = useNavigate()
  const [tab, setTab] = useState<Tab>('login')
  const [screen, setScreen] = useState<Screen>('form')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [password2, setPassword2] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    let recovery = isRecoveryUrl()
    if (recovery) setScreen('new-password')
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (data.session && !recovery) navigate('/')
      })
      .catch(() => undefined)
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        recovery = true
        setScreen('new-password')
        return
      }
      if (event === 'SIGNED_IN' && !recovery) navigate('/')
    })
    return () => subscription.unsubscribe()
  }, [navigate])

  function switchTab(next: Tab) {
    setTab(next)
    setError(null)
    setNotice(null)
    setPassword('')
    setPassword2('')
  }

  async function submitLogin(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setNotice(null)
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    setBusy(false)
    if (error) {
      setError(
        error.message.toLowerCase().includes('not confirmed')
          ? 'Сначала подтвердите email по ссылке из письма при регистрации.'
          : 'Неверный email или пароль.',
      )
      return
    }
    navigate('/')
  }

  async function submitRegister(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setNotice(null)
    if (password.length < 6) {
      setError('Пароль — минимум 6 символов.')
      return
    }
    if (password !== password2) {
      setError('Пароли не совпадают.')
      return
    }
    setBusy(true)
    const { data, error } = await supabase.auth.signUp({ email, password })
    setBusy(false)
    if (error) {
      setError(`Не удалось зарегистрироваться: ${error.message}`)
      return
    }
    if (data.session) {
      // подтверждение email в проекте выключено — сессия выдана сразу
      navigate('/')
      return
    }
    setScreen('confirm-email')
  }

  async function submitForgot(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setNotice(null)
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/login`,
    })
    setBusy(false)
    if (error) {
      setError(`Не удалось отправить письмо: ${error.message}`)
      return
    }
    setNotice('Письмо для восстановления отправлено. Ссылка в письме откроет форму нового пароля.')
  }

  async function submitNewPassword(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (password.length < 6) {
      setError('Пароль — минимум 6 символов.')
      return
    }
    setBusy(true)
    const { error } = await supabase.auth.updateUser({ password })
    setBusy(false)
    if (error) {
      setError(`Не удалось обновить пароль: ${error.message}`)
      return
    }
    navigate('/')
  }

  if (screen === 'new-password') {
    return (
      <div className="card" style={{ maxWidth: 420 }}>
        <h1>Новый пароль</h1>
        <p className="muted">Придумайте новый пароль для входа по email.</p>
        <form onSubmit={submitNewPassword}>
          <label htmlFor="new-password">Новый пароль</label>
          <input
            id="new-password"
            type="password"
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Минимум 6 символов"
          />
          {error && <p className="error-text">{error}</p>}
          <p>
            <button className="btn" type="submit" disabled={busy}>
              {busy ? 'Сохраняем…' : 'Сохранить пароль'}
            </button>
          </p>
        </form>
      </div>
    )
  }

  if (screen === 'confirm-email') {
    return (
      <div className="card" style={{ maxWidth: 420 }}>
        <h1>Подтвердите email</h1>
        <p>
          Мы отправили письмо на <strong>{email}</strong>. Подтвердите адрес по ссылке из письма,
          затем войдите с паролем.
        </p>
        <p>
          <button className="btn" type="button" onClick={() => { setScreen('form'); setTab('login'); setPassword(''); setPassword2('') }}>
            Я подтвердил — войти
          </button>
        </p>
      </div>
    )
  }

  return (
    <div className="card" style={{ maxWidth: 420 }}>
      <h1>{tab === 'login' ? 'Вход' : 'Регистрация'}</h1>
      <div className="radio-pills" role="tablist">
        <label className="radio-pill">
          <input
            type="radio"
            name="auth-tab"
            checked={tab === 'login'}
            onChange={() => switchTab('login')}
          />
          Вход
        </label>
        <label className="radio-pill">
          <input
            type="radio"
            name="auth-tab"
            checked={tab === 'register'}
            onChange={() => switchTab('register')}
          />
          Регистрация
        </label>
      </div>

      {tab === 'login' ? (
        <>
          <form onSubmit={submitLogin}>
            <label htmlFor="email">Email</label>
            <input
              id="email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
            <label htmlFor="password">Пароль</label>
            <input
              id="password"
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Пароль"
            />
            {error && <p className="error-text">{error}</p>}
            {notice && <p className="muted">{notice}</p>}
            <p>
              <button className="btn" type="submit" disabled={busy}>
                {busy ? 'Входим…' : 'Войти'}
              </button>
            </p>
          </form>
          <form onSubmit={submitForgot}>
            <button className="btn ghost" type="submit" disabled={busy || !email}>
              Забыли пароль?
            </button>
          </form>
          <p className="muted">«Забыли пароль?» отправит письмо со ссылкой — по ней задаётся новый пароль.</p>
        </>
      ) : (
        <form onSubmit={submitRegister}>
          <label htmlFor="reg-email">Email</label>
          <input
            id="reg-email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
          />
          <label htmlFor="reg-password">Пароль</label>
          <input
            id="reg-password"
            type="password"
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Минимум 6 символов"
          />
          <label htmlFor="reg-password2">Повторите пароль</label>
          <input
            id="reg-password2"
            type="password"
            required
            minLength={6}
            value={password2}
            onChange={(e) => setPassword2(e.target.value)}
            placeholder="Ещё раз пароль"
          />
          {error && <p className="error-text">{error}</p>}
          <p>
            <button className="btn" type="submit" disabled={busy}>
              {busy ? 'Регистрируем…' : 'Зарегистрироваться'}
            </button>
          </p>
          <p className="muted">После регистрации пришлём одно письмо для подтверждения адреса — дальше входите по паролю.</p>
        </form>
      )}
    </div>
  )
}
