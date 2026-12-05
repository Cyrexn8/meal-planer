import { useEffect, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { errMsg } from '../lib/errMsg'

interface PlanRow {
  id: string
  title: string | null
  start_date: string
  days: number
  meals_per_day: number
  created_at: string
  stores: { slug: string; name: string } | null
}

/** Список планов (/ и /plans) — карточки-строки (PLAN2.md §7). */
function PlansIndex() {
  const [plans, setPlans] = useState<PlanRow[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    ;(async () => {
      const { data: session } = await supabase.auth.getSession()
      if (!session.session) return
      const { data, error } = await supabase
        .from('plans')
        .select('id,title,start_date,days,meals_per_day,created_at,stores(slug,name)')
        .order('created_at', { ascending: false })
        .limit(50)
      if (error) setError(error.message)
      else setPlans((data ?? []) as unknown as PlanRow[])
    })().catch((e) => setError(errMsg(e)))
  }, [])

  return (
    <>
      <h1>Мои планы</h1>
      <div className="card">
        <p style={{ marginTop: 0 }}><Link className="btn" to="/plan/new">Новый план</Link></p>
        {error && <p className="error-text">{error}</p>}
        {plans === null && <p className="muted">Загрузка…</p>}
        {plans !== null && plans.length === 0 && <p className="muted" style={{ marginBottom: 0 }}>Планов пока нет — создайте первый.</p>}
        {plans !== null && plans.map((p) => (
          <div className="plan-row-card" key={p.id}>
            <div className="plan-row-title">{p.title ?? 'Без названия'}</div>
            <span className="chip">{p.days} дн.</span>
            <span className="chip">{p.meals_per_day} приёма</span>
            <span className="chip">{p.stores?.name ?? '—'}</span>
            <span className="muted">{new Date(p.created_at).toLocaleString('ru-RU')}</span>
            <div className="plan-row-links">
              <Link to={`/plan/${p.id}`}>Открыть</Link>
              <span className="muted">·</span>
              <Link to={`/plan/${p.id}/list`}>Покупки</Link>
            </div>
          </div>
        ))}
      </div>
    </>
  )
}

interface ShoppingRow {
  id: string
  qty: number
  need_g: number | null
  price_total: number
  checked: boolean
  products: {
    id: string
    name: string
    price: number
    weight_g: number | null
    unit: string
    url: string | null
  } | null
  ingredients: { id: string; name: string; category: string } | null
}

/** Иконка категории ингредиента (заголовки групп списка покупок). */
const CATEGORY_EMOJI: Record<string, string> = {
  'Мясо и птица': '🥩',
  'Рыба и морепродукты': '🐟',
  'Яйца и молочные': '🥛',
  'Крупы, макароны, хлеб': '🌾',
  'Овощи и зелень': '🥬',
  'Фрукты и ягоды': '🍎',
  'Бобовые, орехи, сухофрукты': '🥜',
  'Масла, соусы, специи, базовое': '🧂',
  'Прочее': '☕',
}

function categoryEmoji(category: string): string {
  return CATEGORY_EMOJI[category] ?? '🛒'
}

/** Список покупок конкретного плана (/plan/:id/list).
 *  Режим без магазина: строки без products = «Ингредиент · ≈N г», цены пустые. */
function ShoppingList({ planId }: { planId: string }) {
  const [rows, setRows] = useState<ShoppingRow[] | null>(null)
  const [planTitle, setPlanTitle] = useState('')
  const [budget, setBudget] = useState<number | null>(null)
  const [days, setDays] = useState<number | null>(null)
  const [people, setPeople] = useState(1)
  const [error, setError] = useState('')

  useEffect(() => {
    ;(async () => {
      const { data: session } = await supabase.auth.getSession()
      if (!session.session) return
      const { data: plan } = await supabase
        .from('plans')
        .select('title,targets,days,people')
        .eq('id', planId)
        .maybeSingle()
      if (plan) {
        setPlanTitle(plan.title ?? '')
        const t = plan.targets as { budget?: number | null } | null
        setBudget(t?.budget ?? null)
        setDays(plan.days ?? null)
        setPeople(Number(plan.people ?? 1))
      }
      const { data, error } = await supabase
        .from('shopping_list_items')
        .select('id,qty,need_g,price_total,checked,products(id,name,price,weight_g,unit,url),ingredients(id,name,category)')
        .eq('plan_id', planId)
      if (error) setError(error.message)
      else setRows((data ?? []) as unknown as ShoppingRow[])
    })().catch((e) => setError(errMsg(e)))
  }, [planId])

  async function toggleChecked(row: ShoppingRow) {
    const { error } = await supabase
      .from('shopping_list_items')
      .update({ checked: !row.checked })
      .eq('id', row.id)
    if (error) {
      setError(error.message)
      return
    }
    setRows((prev) =>
      (prev ?? []).map((r) => (r.id === row.id ? { ...r, checked: !r.checked } : r)),
    )
  }

  if (error) return <div className="card"><p className="error-text">{error}</p></div>
  if (rows === null) return <div className="card"><p className="muted">Загрузка…</p></div>

  // итог «Всего: X ₽» — только если есть хоть одна цена; иначе режим без магазина
  const hasPrices = rows.some((r) => r.price_total !== null)
  const total = rows.reduce((s, r) => s + Number(r.price_total ?? 0), 0)
  // бюджет задаётся на день: сравниваем средний расход в день с бюджетом
  const perDay = days !== null && days > 0 ? total / days : total
  const overBudget = budget !== null && perDay > budget

  // группировка по категориям ингредиентов
  const byCategory = new Map<string, ShoppingRow[]>()
  for (const r of rows) {
    const cat = r.ingredients?.category ?? 'Прочее'
    ;(byCategory.get(cat) ?? byCategory.set(cat, []).get(cat)!).push(r)
  }

  return (
    <>
      <h1>
        Список покупок{people > 1 && <span className="muted" style={{ fontSize: '1.2rem' }}> · на {people} чел</span>}
      </h1>
      <div className="card">
        <p className="muted" style={{ marginTop: 0 }}>{planTitle}</p>
        <p><Link className="btn small ghost" to={`/plan/${planId}`}>← К плану</Link></p>
        {[...byCategory.entries()].map(([category, items]) => (
          <div className="shop-group" key={category}>
            <h2>{categoryEmoji(category)} {category}</h2>
            {items.map((r) => (
              <div className={`shop-row ${r.checked ? 'checked' : ''}`} key={r.id}>
                <input
                  type="checkbox"
                  checked={r.checked}
                  onChange={() => toggleChecked(r)}
                  aria-label={r.products?.name ?? r.ingredients?.name ?? 'Ингредиент'}
                />
                <div className="shop-main">
                  <div className="shop-name">
                    {r.products?.url ? (
                      <a href={r.products.url} target="_blank" rel="noreferrer">{r.products?.name}</a>
                    ) : (
                      r.products?.name ?? r.ingredients?.name ?? 'Ингредиент'
                    )}
                  </div>
                  <div className="shop-sub">
                    {r.products
                      ? `${r.ingredients?.name ? `${r.ingredients.name} · ` : ''}упаковка ${r.products.weight_g ?? '—'} ${r.products.unit ?? ''} · нужно × ${r.qty}`
                      : `Ингредиент · ≈${Math.round(Number(r.need_g ?? 0))} г`}
                  </div>
                </div>
                <div className="shop-right">
                  {r.products ? (
                    <>
                      <div className="muted">{Number(r.products.price).toFixed(2)} ₽</div>
                      <strong>{Number(r.price_total).toFixed(2)} ₽</strong>
                    </>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        ))}
        {hasPrices ? (
          <h2 style={{ color: overBudget ? 'var(--danger)' : 'var(--primary-dark)', marginBottom: 0 }}>
            Всего: {total.toFixed(2)} ₽
            {days !== null && days > 0 && <span className="muted"> ≈ {Math.ceil(total / days)} ₽/день</span>}
            {budget !== null && days !== null && days > 0 && (
              <span className="muted"> · бюджет {budget} ₽/день — {overBudget ? 'ПРЕВЫШЕН' : 'укладываемся'}</span>
            )}
            {budget !== null && (days === null || days <= 0) && (
              <span className="muted"> · бюджет {budget} ₽ — {overBudget ? 'ПРЕВЫШЕН' : 'укладываемся'}</span>
            )}
          </h2>
        ) : (
          <p className="muted" style={{ fontWeight: 700 }}>Режим без магазина — без цен. Нужно взять с собой: граммовки выше.</p>
        )}
      </div>
    </>
  )
}

export default function PlanList() {
  const { id } = useParams()
  const location = useLocation()
  if (id !== undefined && location.pathname.endsWith('/list')) {
    return <ShoppingList planId={id} />
  }
  return <PlansIndex />
}
