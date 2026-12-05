/* Чекпоинт фазы 1 этапа 4 (PLAN4.md §2.3): кухонный инвентарь в планировщике.
   Сценарии 1–8 — регресс этапа 3 (магазин/storeless/dislike/like/слоты/люди/
   масштаб целей/диеты); сценарий 9 — equipment:
   (а) equipment ['stove'] → oven/blender-рецепты не в плане;
   (б) equipment undefined → фильтра нет (регресс легаси);
   (в) equipment [] → то же, что (б);
   (г) совместимость dislike + equipment + diet; сообщение блокеров с «Нужный инвентарь».
   Сценарий 10 (PLAN5.md §В.1, этап 5) — maxRepeats (жёсткий кап повторов):
   (а) maxRepeats 1 → 7×3, каждый рецепт ≤1 раза;
   (б) maxRepeats 2 → каждый рецепт ≤2 раз;
   (в) без капа — регресс: план собирается, мягкий штраф из ≤3 дней не сломан;
   (г) узкий пул + кап=1 → план собирается с деградацией, warning «Повторы превышены».
   Сценарий 11 (PLAN6.md §Г, этап 6) — speedMode (скорость готовки):
   (а) fast → все item'ы minutes ≤ 15;
   (б) normal → все ≤ 45, включая null-minutes;
   (в) slow → все > 45, null исключён;
   (г) 'any'/undefined → без фильтра (регресс);
   (д) empty-pool подсказка: fast + meal_type без быстрых → warning содержит «Скорость».
   Запуск: node scripts/planner-test/test.cjs (нужны SUPABASE_URL/SUPABASE_SERVICE_KEY в scrapers/.env) */
const fs = require('fs');
const path = require('path');
const { generatePlan, buildShoppingList, buildIngredientNeeds, recipeCost, filterCandidates, slotsFor } = require('./planner.js');
const { computeTargets, scaleTargetsForSlots } = require('./nutrition.js');
const { dietExcludedIngredientIds, DIET_LABELS } = require('./diet.js');
const { EQUIPMENT_LABELS } = require('./equipment.js');

const root = path.resolve(__dirname, '..', '..');
// .env — только для чтения ключей (не печатаем их)
const env = {};
for (const line of fs.readFileSync(path.join(root, 'scrapers', '.env'), 'utf8').split('\n')) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) env[m[1]] = m[2];
}
const BASE = env.SUPABASE_URL.replace(/\/$/, '');
const KEY = env.SUPABASE_SERVICE_KEY;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };

async function get(p) {
  const rows = [];
  let offset = 0;
  for (;;) {
    const sep = p.includes('?') ? '&' : '?';
    const url = `${BASE}/rest/v1/${p}${sep}limit=200&offset=${offset}`;
    const r = await fetch(url, { headers: H });
    if (!r.ok) throw new Error(`${p}: HTTP ${r.status} ${await r.text()}`);
    const chunk = await r.json();
    if (!chunk.length) break;
    rows.push(...chunk);
    if (chunk.length < 200) break;
    offset += 200;
  }
  return rows;
}

const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack'];

async function main() {
  const stores = await get('stores?select=id,slug');
  const store = stores.find((s) => s.slug === 'lenta');
  const products = await get(`products?select=id,external_id,name,price,weight_g,unit,available&store_id=eq.${store.id}`);
  const links = await get('ingredient_products?select=ingredient_id,product_id,score&score=gte.0.5');
  const ingredients = await get('ingredients?select=id,slug,name,category');
  const recipes = await get('recipes?select=id,slug,title,meal_types,servings,minutes,kcal,protein,fat,carbs,steps');
  const linksRI = await get('recipe_ingredients?select=recipe_id,ingredient_id,amount_g');

  console.log(`Данные: товаров ${products.length}, матчей>=0.5 ${links.length}, рецептов ${recipes.length}`);

  const productById = new Map(products.map((p) => [p.id, p]));
  const matched = {};
  for (const l of links) {
    const p = productById.get(l.product_id);
    if (!p || !p.available || !p.weight_g || p.weight_g <= 0) continue;
    (matched[l.ingredient_id] ??= []).push({
      id: p.id, name: p.name, price: Number(p.price), weight_g: Number(p.weight_g),
      unit: p.unit, url: p.url, image_url: null, available: p.available, score: Number(l.score),
    });
  }
  const pricePer100g = {};
  const available = {};
  for (const [ingId, ms] of Object.entries(matched)) {
    const best = ms.slice().sort((a, b) => a.price / a.weight_g - b.price / b.weight_g)[0];
    pricePer100g[ingId] = (best.price / best.weight_g) * 100;
    available[ingId] = true;
  }

  const recipeIngredients = {};
  const recipeServings = {};
  for (const r of recipes) recipeServings[r.id] = r.servings ?? 1;
  for (const l of linksRI) (recipeIngredients[l.recipe_id] ??= {})[l.ingredient_id] = Number(l.amount_g);

  const targets = computeTargets({ sex: 'm', age: 30, height_cm: 178, weight_kg: 78, activity: 1.375, goal: 'maintain' });
  console.log('Цели:', JSON.stringify(targets));

  const problems = [];
  const fail = (msg) => { problems.push(msg); console.log(`  ✗ ${msg}`); };

  // ==== Сценарий 1: режим с магазином (регресс сценария фазы 5, PLAN.md §10.5) ====
  console.log('\n--- Сценарий 1: с магазином (Лента, бюджет 700 ₽/день) — регресс ---');
  const reqStore = {
    recipes, ingredientPricePer100g: pricePer100g, ingredientAvailable: available,
    excludedIngredientIds: [], recipeIngredients, recipeServings,
    days: 7, mealsPerDay: 3, targets, budgetPerDay: 700, seed: 42,
    ingredientGramsPerPiece: { yaitsa: 55 },
  };

  const t0 = Date.now();
  const result = generatePlan(reqStore);
  const elapsed = Date.now() - t0;
  console.log(`Генерация: ${elapsed} мс (${elapsed < 5000 ? 'OK <5с' : 'МЕДЛЕННО'}), слотов ${result.items.length}/21`);
  if (result.warning) console.log('WARNING:', result.warning);
  if (elapsed >= 5000) fail('сценарий 1: генерация дольше 5 с');
  if (result.items.length !== 21) fail(`сценарий 1: слотов ${result.items.length}/21`);

  for (let day = 0; day < 7; day++) {
    const totals = { kcal: 0, protein: 0, fat: 0, carbs: 0 };
    let cost = 0;
    for (let slot = 0; slot < 3; slot++) {
      const it = result.items.find((x) => x.day === day && x.slot === slot);
      if (!it) { fail(`сценарий 1: день ${day} слот ${slot} ПУСТОЙ`); continue; }
      totals.kcal += it.recipe.kcal * it.servings;
      totals.protein += it.recipe.protein * it.servings;
      totals.fat += it.recipe.fat * it.servings;
      totals.carbs += it.recipe.carbs * it.servings;
      const ings = recipeIngredients[it.recipe.id] || {};
      let c = 0;
      for (const [ingId, g] of Object.entries(ings)) {
        const p100 = pricePer100g[ingId];
        if (p100 === undefined) continue;
        c += (g / 100) * p100;
      }
      cost += (c / (recipeServings[it.recipe.id] || 1)) * it.servings;
    }
    const dk = 100 * Math.abs(totals.kcal - targets.kcal) / targets.kcal;
    const dp = 100 * Math.abs(totals.protein - targets.protein) / targets.protein;
    const df = 100 * Math.abs(totals.fat - targets.fat) / targets.fat;
    const dc = 100 * Math.abs(totals.carbs - targets.carbs) / targets.carbs;
    const inRange = dk <= 15 && dp <= 15 && df <= 15 && dc <= 15;
    if (!inRange) fail(`сценарий 1: день ${day + 1} вне ±15% (Δk ${dk.toFixed(1)}% Δб ${dp.toFixed(1)}% Δж ${df.toFixed(1)}% Δу ${dc.toFixed(1)}%)`);
    console.log(
      `День ${day + 1}: ${totals.kcal.toFixed(0)} ккал (Δ${dk.toFixed(1)}%) Б ${totals.protein.toFixed(0)} (Δ${dp.toFixed(1)}%) Ж ${totals.fat.toFixed(0)} (Δ${df.toFixed(1)}%) У ${totals.carbs.toFixed(0)} (Δ${dc.toFixed(1)}%) | ≈${cost.toFixed(0)} ₽ ${inRange ? 'OK' : 'ВНЕ ±15%'}`
    );
  }

  const shopping = buildShoppingList(result.items, reqStore, matched);
  const total = shopping.reduce((s, x) => s + x.priceTotal, 0);
  console.log(`Список покупок: ${shopping.length} позиций, итог ${total.toFixed(2)} ₽ (7 дней)`);
  for (const s of shopping.slice(0, 5)) {
    console.log(`  ${s.product.name.slice(0, 48).padEnd(48)} ${s.product.weight_g} ${s.product.unit} ×${s.qty} = ${s.priceTotal.toFixed(2)} ₽`);
  }
  if (shopping.length === 0 || total <= 0) fail('сценарий 1: список покупок пуст или без цен');

  // need_g из buildShoppingList совпадает с buildIngredientNeeds (общая агрегация)
  const needs = buildIngredientNeeds(result.items, reqStore);
  let needMismatch = 0;
  for (const s of shopping) {
    const n = needs.get(s.ingredientId);
    if (n === undefined || Math.abs(n - s.needG) > 0.01) needMismatch++;
  }
  if (needMismatch > 0) fail(`сценарий 1: buildIngredientNeeds расходится со списком покупок (${needMismatch} позиций)`);
  else console.log('buildIngredientNeeds ≡ need_g списка покупок: OK');

  // ==== Сценарий 2: режим «без магазина» ====
  console.log('\n--- Сценарий 2: без магазина (карты цен/доступности не переданы) ---');
  const reqStorelessBase = {
    recipes, excludedIngredientIds: [], recipeIngredients, recipeServings,
    mealsPerDay: 3, targets,
  };
  const reqStoreless = { ...reqStorelessBase, days: 7, seed: 42 };

  // (2а) все рецепты нужного meal_type — кандидаты
  for (const type of MEAL_TYPES) {
    const expected = recipes.filter((r) => r.meal_types.includes(type)).length;
    const got = filterCandidates(type, reqStoreless).length;
    const line = `кандидаты ${type}: ${got} из ${expected} рецептов типа`;
    if (got !== expected) fail(`сценарий 2: ${line} — НЕ ВСЕ кандидаты`);
    else console.log(`  ✓ ${line}`);
  }

  // (2б) recipeCost === null для каждого рецепта
  const costs = recipes.filter((r) => recipeCost(r.id, reqStoreless, 1) !== null);
  if (costs.length > 0) fail(`сценарий 2: recipeCost не null у ${costs.length} рецептов`);
  else console.log('  ✓ recipeCost === null для всех рецептов (без цен)');

  // (2в) генерация успешна
  const t1 = Date.now();
  const resStoreless = generatePlan(reqStoreless);
  console.log(`Генерация storeless 7×3: ${Date.now() - t1} мс, слотов ${resStoreless.items.length}/21`);
  if (resStoreless.items.length !== 21) fail(`сценарий 2: слотов ${resStoreless.items.length}/21`);
  if (resStoreless.items.length === 0) fail(`сценарий 2: генерация не удалась: ${resStoreless.warning ?? ''}`);

  // (2г) бюджет без цен игнорируется: budgetPerDay не должен ломать/менять исход (передан, но цен нет)
  const resBudgetIgnored = generatePlan({ ...reqStorelessBase, days: 1, seed: 42, budgetPerDay: 1 });
  const resNoBudget = generatePlan({ ...reqStorelessBase, days: 1, seed: 42 });
  const samePlan =
    resBudgetIgnored.items.map((i) => i.recipe.id).join() === resNoBudget.items.map((i) => i.recipe.id).join();
  if (!samePlan) fail('сценарий 2: budgetPerDay без цен влияет на план (должен игнорироваться)');
  else console.log('  ✓ budgetPerDay без цен игнорируется (планы с ним и без него идентичны)');

  // (2д) в планах без магазина появляются рецепты с ингредиентами, недоступными в Ленте
  const unavailableUsed = new Set();
  for (const [rid, ings] of Object.entries(recipeIngredients)) {
    for (const ingId of Object.keys(ings)) {
      if (pricePer100g[ingId] === undefined) unavailableUsed.add(ingId);
    }
  }
  const recipesWithUnavailable = recipes.filter((r) =>
    Object.keys(recipeIngredients[r.id] ?? {}).some((ingId) => unavailableUsed.has(ingId)),
  );
  let plansWithUnavailable = 0;
  for (let s = 1; s <= 30; s++) {
    const res = generatePlan({ ...reqStorelessBase, days: 1, seed: s });
    if (res.items.some((it) => Object.keys(recipeIngredients[it.recipe.id] ?? {}).some((ingId) => unavailableUsed.has(ingId)))) {
      plansWithUnavailable++;
    }
  }
  console.log(`  Ингредиентов без покрытия в Ленте (используются в рецептах): ${unavailableUsed.size}, рецептов с ними: ${recipesWithUnavailable.length}`);
  console.log(`  Планов из 30 (1 день), содержащих «недоступный» рецепт: ${plansWithUnavailable}`);
  if (recipesWithUnavailable.length > 0 && plansWithUnavailable === 0) {
    fail('сценарий 2: рецепты с непокрытыми ингредиентами так и не попадают в план без магазина');
  }

  // ==== Сценарий 3: dislike исключает рецепт (30 сидов) ====
  console.log('\n--- Сценарий 3: dislike не появляется ни в одном из 30 сидов ---');
  // по одному самому «частотному» рецепту каждого типа — дизлайк к самым вероятным кандидатам
  const disliked = {};
  for (const type of ['breakfast', 'lunch', 'dinner']) {
    const pool = filterCandidates(type, reqStoreless);
    // частотность на 30 сид без оценок: берём самый частый в слоте соответствующего типа
    const slotIdx = slotsFor(3).indexOf(type);
    const freq = new Map();
    for (let s = 1; s <= 30; s++) {
      const res = generatePlan({ ...reqStorelessBase, days: 1, seed: s });
      const it = res.items.find((x) => x.slot === slotIdx);
      if (it) freq.set(it.recipe.id, (freq.get(it.recipe.id) ?? 0) + 1);
    }
    const top = [...freq.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top) disliked[top[0]] = 'dislike';
  }
  const dislikedTitles = Object.keys(disliked).map((id) => recipes.find((r) => r.id === id)?.title ?? id);
  console.log(`  Дизлайкаем: ${dislikedTitles.join(' · ')}`);

  for (const type of ['breakfast', 'lunch', 'dinner']) {
    const reqD = { ...reqStorelessBase, days: 1, seed: 1, recipeRatings: disliked };
    const pool = filterCandidates(type, reqD);
    const leaked = pool.filter((r) => disliked[r.id]);
    if (leaked.length > 0) fail(`сценарий 3: дизлайкнутые остались кандидатами «${type}» (${leaked.length})`);
  }
  let dislikeLeak = 0;
  for (let s = 1; s <= 30; s++) {
    const res = generatePlan({ ...reqStorelessBase, days: 2, seed: s, recipeRatings: disliked });
    if (res.items.some((it) => disliked[it.recipe.id])) dislikeLeak++;
  }
  if (dislikeLeak > 0) fail(`сценарий 3: дизлайкнутый рецепт появился в ${dislikeLeak}/30 планах`);
  else console.log('  ✓ 30 сидов × 2 дня: дизлайкнутые рецепты ни разу не появились');

  // ==== Сценарий 4: like повышает частоту ====
  console.log('\n--- Сценарий 4: like встречается чаще среднего нейтрального ---');
  const SEEDS = 300;
  // базовая частота завтраков (слот 0)
  const baseFreq = new Map();
  for (let s = 1; s <= SEEDS; s++) {
    const res = generatePlan({ ...reqStorelessBase, days: 1, seed: s });
    const it = res.items.find((x) => x.slot === 0);
    if (it) baseFreq.set(it.recipe.id, (baseFreq.get(it.recipe.id) ?? 0) + 1);
  }
  const [likedId, likedBase] = [...baseFreq.entries()].sort((a, b) => b[1] - a[1])[0];
  const likedTitle = recipes.find((r) => r.id === likedId)?.title ?? likedId;
  // прогон с лайком
  const likeFreq = new Map();
  for (let s = 1; s <= SEEDS; s++) {
    const res = generatePlan({ ...reqStorelessBase, days: 1, seed: s, recipeRatings: { [likedId]: 'like' } });
    const it = res.items.find((x) => x.slot === 0);
    if (it) likeFreq.set(it.recipe.id, (likeFreq.get(it.recipe.id) ?? 0) + 1);
  }
  const likedLike = likeFreq.get(likedId) ?? 0;
  const neutralEntries = [...likeFreq.entries()].filter(([id]) => id !== likedId);
  const neutralTotal = neutralEntries.reduce((s, [, c]) => s + c, 0);
  const neutralAvg = neutralTotal / neutralEntries.length;
  console.log(`  Лайк рецепту «${likedTitle}» (вес 3 vs 1), ${SEEDS} сидов, завтраки:`);
  console.log(`    частота с лайком: ${likedLike}/${SEEDS} (без лайка: ${likedBase}/${SEEDS})`);
  console.log(`    средняя частота нейтрального: ${neutralAvg.toFixed(1)}/${SEEDS}`);
  if (likedLike <= neutralAvg) {
    fail(`сценарий 4: like (${likedLike}) не чаще среднего нейтрального (${neutralAvg.toFixed(1)})`);
  } else {
    console.log('  ✓ like встречается чаще среднего нейтрального');
  }

  // ==== Сценарий 5: кастомные слоты slots: ['breakfast','dinner'] (PLAN3 §2.4.1) ====
  // Как в реальном потоке (PLAN3 §2.3): PlanNew масштабирует цель через scaleTargetsForSlots
  // ДО генерации — планировщик всегда получает уже масштабированные цели.
  console.log('\n--- Сценарий 5: slots [breakfast, dinner] — 2 приёма в день ---');
  const slotsTargets = scaleTargetsForSlots(targets, ['breakfast', 'dinner']);
  console.log(`  Масштаб 0.65: ${JSON.stringify(targets)} → ${JSON.stringify(slotsTargets)}`);
  const slotsReq = { ...reqStorelessBase, days: 7, seed: 42, slots: ['breakfast', 'dinner'], targets: slotsTargets };
  const resSlots = generatePlan(slotsReq);
  if (resSlots.items.length !== 14) fail(`сценарий 5: слотов ${resSlots.items.length}/14`);
  else console.log(`  ✓ ${resSlots.items.length}/14 слотов (7 дней × 2 приёма)`);
  let slotTypeBad = 0;
  for (let day = 0; day < 7; day++) {
    const it0 = resSlots.items.find((x) => x.day === day && x.slot === 0);
    const it1 = resSlots.items.find((x) => x.day === day && x.slot === 1);
    if (!it0 || !it1) { fail(`сценарий 5: день ${day} — пустой слот`); continue; }
    if (!it0.recipe.meal_types.includes('breakfast') || !it1.recipe.meal_types.includes('dinner')) slotTypeBad++;
  }
  if (slotTypeBad > 0) fail(`сценарий 5: неверный meal_type в слотах у ${slotTypeBad} дней`);
  else console.log('  ✓ слот 0 = завтрак-рецепт, слот 1 = ужин-рецепт во всех 7 днях');
  for (let day = 0; day < 7; day++) {
    const totals = { kcal: 0, protein: 0, fat: 0, carbs: 0 };
    for (const it of resSlots.items.filter((x) => x.day === day)) {
      totals.kcal += it.recipe.kcal * it.servings;
      totals.protein += it.recipe.protein * it.servings;
      totals.fat += it.recipe.fat * it.servings;
      totals.carbs += it.recipe.carbs * it.servings;
    }
    const dk = 100 * Math.abs(totals.kcal - slotsTargets.kcal) / slotsTargets.kcal;
    const dp = 100 * Math.abs(totals.protein - slotsTargets.protein) / slotsTargets.protein;
    const df = 100 * Math.abs(totals.fat - slotsTargets.fat) / slotsTargets.fat;
    const dc = 100 * Math.abs(totals.carbs - slotsTargets.carbs) / slotsTargets.carbs;
    if (dk > 15 || dp > 15 || df > 15 || dc > 15) {
      fail(`сценарий 5: день ${day + 1} вне ±15% (Δk ${dk.toFixed(1)}% Δб ${dp.toFixed(1)}% Δж ${df.toFixed(1)}% Δу ${dc.toFixed(1)}%)`);
    }
  }
  console.log('  ✓ масштабированная цель дня (±15%) при 2 приёмах — проверено по всем 7 дням');

  // ==== Сценарий 6: people 2 vs 1 (PLAN3 §2.4.2) ====
  console.log('\n--- Сценарий 6: people=2 vs people=1 (одинаковый seed) ---');
  const resP1 = generatePlan({ ...reqStorelessBase, days: 2, seed: 42 });
  const resP2 = generatePlan({ ...reqStorelessBase, days: 2, seed: 42, people: 2 });
  let peopleBad = 0;
  for (let day = 0; day < 2; day++) {
    for (let slot = 0; slot < 3; slot++) {
      const a = resP1.items.find((x) => x.day === day && x.slot === slot);
      const b = resP2.items.find((x) => x.day === day && x.slot === slot);
      if (!a || !b) { peopleBad++; continue; }
      if (a.recipe.id !== b.recipe.id) peopleBad++;
      else if (b.servings !== a.servings * 2) peopleBad++;
    }
  }
  if (peopleBad > 0) fail(`сценарий 6: расхождений рецептов/порций people=2 vs 1: ${peopleBad} из 6 слотов`);
  else console.log('  ✓ рецепты идентичны, servings ×2 (оптимизация per-person, score тот же)');
  const kcalP1 = resP1.items.reduce((s, x) => s + x.recipe.kcal * x.servings, 0);
  const kcalP2 = resP2.items.reduce((s, x) => s + x.recipe.kcal * x.servings, 0);
  if (Math.abs(kcalP2 - kcalP1 * 2) > 0.01) fail(`сценарий 6: сумма ккал ${kcalP2.toFixed(0)} ≠ ×2 (${(kcalP1 * 2).toFixed(0)})`);
  else console.log(`  ✓ дневная сумма ккал ×2: ${kcalP1.toFixed(0)} → ${kcalP2.toFixed(0)}`);

  // ==== Сценарий 7: scaleTargetsForSlots (PLAN3 §2.4.3) ====
  console.log('\n--- Сценарий 7: scaleTargetsForSlots ---');
  const mul = (t, k) => ({ kcal: Math.round(t.kcal * k), protein: Math.round(t.protein * k), fat: Math.round(t.fat * k), carbs: Math.round(t.carbs * k) });
  const scaleCases = [
    ['все 4 → ×1.0', ['breakfast', 'lunch', 'dinner', 'snack'], 1.0],
    ['3 основных → ×1.0', ['breakfast', 'lunch', 'dinner'], 1.0],
    ['завтрак+обед → ×0.65', ['breakfast', 'lunch'], 0.65],
    ['обед+ужин+перекус → ×0.73', ['lunch', 'dinner', 'snack'], 0.73],
  ];
  for (const [name, slots, k] of scaleCases) {
    const got = scaleTargetsForSlots(targets, slots);
    const exp = mul(targets, k);
    const ok = got.kcal === exp.kcal && got.protein === exp.protein && got.fat === exp.fat && got.carbs === exp.carbs;
    if (!ok) fail(`сценарий 7: ${name} — ${JSON.stringify(got)} ≠ ожидаемых ${JSON.stringify(exp)}`);
    else console.log(`  ✓ ${name}: kcal ${got.kcal}`);
  }

  // ==== Сценарий 8: dietExcludedIngredientIds (PLAN3 §2.4.4) ====
  console.log('\n--- Сценарий 8: dietExcludedIngredientIds ---');
  const ingBySlug = new Map(ingredients.map((i) => [i.slug, i]));
  const MEAT_C = 'Мясо и птица';
  const FISH_C = 'Рыба и морепродукты';
  const DAIRY_C = 'Яйца и молочные';
  const catIds = (c) => ingredients.filter((i) => i.category === c).map((i) => i.id);
  const excludedSet = (diet) => new Set(dietExcludedIngredientIds(ingredients, diet));

  const vegan = excludedSet('vegan');
  const veganMissing = [...catIds(MEAT_C), ...catIds(FISH_C), ...catIds(DAIRY_C)].filter((id) => !vegan.has(id));
  const medId = ingBySlug.get('med')?.id;
  if (veganMissing.length > 0) fail(`сценарий 8: vegan не исключил ${veganMissing.length} продуктов из Мясо/Рыба/Яйца и молочные`);
  else console.log(`  ✓ vegan: все Мясо(${catIds(MEAT_C).length})+Рыба(${catIds(FISH_C).length})+Яйца и молочные(${catIds(DAIRY_C).length}) исключены`);
  if (!vegan.has(medId)) fail('сценарий 8: vegan не исключил med (мёд)');
  else console.log('  ✓ vegan: мед исключён (+ майонез — яйца в составе)');

  const veg = excludedSet('vegetarian');
  const vegMeatFish = [...catIds(MEAT_C), ...catIds(FISH_C)].filter((id) => !veg.has(id));
  const vegDairyLeak = catIds(DAIRY_C).filter((id) => veg.has(id));
  if (vegMeatFish.length > 0) fail(`сценарий 8: vegetarian не исключил ${vegMeatFish.length} мясных/рыбных`);
  else if (vegDairyLeak.length > 0) fail(`сценарий 8: vegetarian исключил ${vegDairyLeak.length} молочных (не должен)`);
  else console.log('  ✓ vegetarian: мясо и рыба исключены, молочка осталась');

  const pesc = excludedSet('pescatarian');
  const pescMeat = catIds(MEAT_C).filter((id) => !pesc.has(id));
  const pescFishLeak = catIds(FISH_C).filter((id) => pesc.has(id));
  if (pescMeat.length > 0) fail(`сценарий 8: pescatarian не исключил ${pescMeat.length} мясных`);
  else if (pescFishLeak.length > 0) fail(`сценарий 8: pescatarian исключил ${pescFishLeak.length} рыбных (не должен)`);
  else console.log('  ✓ pescatarian: мясо исключено, рыба осталась');

  const omni = dietExcludedIngredientIds(ingredients, 'omnivore');
  if (omni.length !== 0) fail(`сценарий 8: omnivore вернул ${omni.length} исключений (ожидался [])`);
  else console.log('  ✓ omnivore: []');
  console.log(`  Метки: ${Object.entries(DIET_LABELS).map(([k, v]) => `${k}=«${v}»`).join(', ')}`);

  // ==== Сценарий 9: кухонный инвентарь (PLAN4.md §2.3) ====
  console.log('\n--- Сценарий 9: equipment ---');
  // Детерминированная разметка подмножества рецептов тестовыми тегами (в БД колонки
  // ещё может не быть — теги синтетические). Семантика: рецепт доступен ⇔ его
  // equipment ⊆ equipment пользователя; пустой req.equipment = фильтра нет.
  const recipesEq = recipes
    .slice()
    .sort((a, b) => a.slug.localeCompare(b.slug))
    .map((r, i) => {
      if (i % 7 === 0) return { ...r, equipment: ['oven'] };
      if (i % 11 === 0) return { ...r, equipment: ['blender'] };
      if (i % 13 === 0) return { ...r, equipment: ['stove'] };
      if (i % 17 === 0) return { ...r, equipment: ['stove', 'oven'] };
      return r;
    });
  // гарантия для проверки блокеров: хотя бы один завтрак требует oven
  const firstB = recipesEq.find((r) => r.meal_types.includes('breakfast') && !(r.equipment ?? []).length);
  if (firstB) firstB.equipment = ['oven'];
  const cnt = (t) => recipesEq.filter((r) => (r.equipment ?? []).includes(t)).length;
  const cntTwo = recipesEq.filter((r) => (r.equipment ?? []).length === 2).length;
  console.log(`  Теги в тестовых данных: oven ${cnt('oven')}, blender ${cnt('blender')}, stove ${cnt('stove')}, stove+oven ${cntTwo}`);

  const reqEqBase = { ...reqStorelessBase, recipes: recipesEq };

  // (а) equipment ['stove'] → oven/blender-рецепты недоступны ни в фильтре, ни в плане
  const reqStove = { ...reqEqBase, days: 7, seed: 42, equipment: ['stove'] };
  let equipLeak = 0;
  for (const type of MEAL_TYPES) {
    const bad = filterCandidates(type, reqStove).filter((r) => (r.equipment ?? []).some((e) => e !== 'stove'));
    equipLeak += bad.length;
  }
  if (equipLeak > 0) fail(`сценарий 9а: ${equipLeak} oven/blender-рецептов остались кандидатами при equipment ['stove']`);
  const resStove = generatePlan(reqStove);
  if (resStove.items.length !== 21) fail(`сценарий 9а: слотов ${resStove.items.length}/21`);
  equipLeak = resStove.items.filter((it) => (it.recipe.equipment ?? []).some((e) => e !== 'stove')).length;
  if (equipLeak > 0) fail(`сценарий 9а: ${equipLeak} item'ов плана требуют oven/blender при equipment ['stove']`);
  else console.log(`  ✓ equipment ['stove']: 7×3 план без oven/blender-рецептов (${resStove.items.length} слотов)`);
  // рецепты ['stove','oven'] при ['stove'] тоже исключены (⊆ — строго)
  const partialLeak = filterCandidates('lunch', reqStove).filter((r) => (r.equipment ?? []).length === 2);
  if (partialLeak.length > 0) fail(`сценарий 9а: stove+oven рецепты (${partialLeak.length}) доступны при equipment ['stove']`);
  else console.log('  ✓ stove+oven рецепты при [stove] исключены (подмножество строго)');

  // (б) equipment undefined → фильтра нет, oven-рецепты возможны (регресс легаси)
  for (const type of MEAL_TYPES) {
    const expected = recipesEq.filter((r) => r.meal_types.includes(type)).length;
    const got = filterCandidates(type, reqEqBase).length; // equipment не передан
    if (got !== expected) fail(`сценарий 9б: кандидаты ${type}: ${got} из ${expected} — фильтр применён без equipment`);
  }
  let ovenSeen = 0;
  for (let s = 1; s <= 30; s++) {
    const res = generatePlan({ ...reqEqBase, days: 1, seed: s });
    if (res.items.some((it) => (it.recipe.equipment ?? []).some((e) => e !== 'stove'))) ovenSeen++;
  }
  console.log(`  Планов из 30 (1 день) с oven/blender-рецептами при equipment undefined: ${ovenSeen}`);
  if (ovenSeen === 0) fail('сценарий 9б: за 30 сидов ни одного oven/blender-рецепта без фильтра');
  else console.log('  ✓ equipment undefined: фильтра нет, oven-рецепты попадают в план');

  // (в) equipment [] → идентично (б): те же кандидаты, тот же план по тому же сиду
  const reqEmpty = { ...reqEqBase, days: 7, seed: 42, equipment: [] };
  for (const type of MEAL_TYPES) {
    const a = filterCandidates(type, reqEqBase).map((r) => r.id).join();
    const b = filterCandidates(type, reqEmpty).map((r) => r.id).join();
    if (a !== b) fail(`сценарий 9в: кандидаты ${type} при equipment [] ≠ undefined`);
  }
  const resEmpty = generatePlan(reqEmpty);
  const resUndef = generatePlan({ ...reqEqBase, days: 7, seed: 42 });
  const same =
    resEmpty.items.map((i) => `${i.recipe.id}:${i.servings}`).join() ===
    resUndef.items.map((i) => `${i.recipe.id}:${i.servings}`).join();
  if (!same) fail('сценарий 9в: план при equipment [] ≠ плану при equipment undefined (один seed)');
  else console.log('  ✓ equipment [] идентично undefined (кандидаты и план по одному сиду)');

  // с ['stove','oven'] у пользователя oven-рецепты возвращаются, blender — нет
  const reqStoveOven = { ...reqEqBase, days: 1, seed: 42, equipment: ['stove', 'oven'] };
  const twoLeak = filterCandidates('lunch', reqStoveOven).filter((r) => (r.equipment ?? []).includes('blender'));
  const ovenBack = filterCandidates('lunch', reqStoveOven).some((r) => (r.equipment ?? []).includes('oven'));
  if (twoLeak.length > 0 || !ovenBack) {
    fail(`сценарий 9: equipment ['stove','oven']: blender-утечка ${twoLeak.length}, oven вернулся=${ovenBack}`);
  } else {
    console.log("  ✓ equipment ['stove','oven']: oven-рецепты вернулись, blender-рецепты исключены");
  }

  // (г) совместимость: dislike + equipment + diet — без пересечений потерь
  // (совместная фильтрация = пересечение индивидуальных; план удовлетворяет всем трём)
  const pescIds = new Set(dietExcludedIngredientIds(ingredients, 'pescatarian'));
  const dislikedEq = {};
  for (const type of ['breakfast', 'lunch', 'dinner']) {
    const pool = filterCandidates(type, reqStove);
    const top = pool[pool.length - 1]; // детерминированный выбор из пула
    if (top) dislikedEq[top.id] = 'dislike';
  }
  const reqCombo = {
    ...reqEqBase, days: 7, seed: 42, equipment: ['stove'],
    recipeRatings: dislikedEq,
  };
  // песскарианские исключения поверх ручных — как в generatePlanLocal
  reqCombo.excludedIngredientIds = [...new Set([...reqCombo.excludedIngredientIds, ...pescIds])];
  const resCombo = generatePlan(reqCombo);
  if (resCombo.items.length !== 21) fail(`сценарий 9г: слотов ${resCombo.items.length}/21: ${resCombo.warning ?? ''}`);
  let comboBad = 0;
  for (const it of resCombo.items) {
    if (dislikedEq[it.recipe.id]) comboBad++;
    if ([...pescIds].some((id) => Object.keys(recipeIngredients[it.recipe.id] ?? {}).includes(id))) comboBad++;
    if ((it.recipe.equipment ?? []).some((e) => !['stove'].includes(e))) comboBad++;
  }
  if (comboBad > 0) fail(`сценарий 9г: ${comboBad} нарушений (дизлайк/диета/инвентарь) в совместном плане`);
  else console.log(`  ✓ dislike(${Object.keys(dislikedEq).length}) + pescatarian + ['stove'] вместе: план чист по всем трём фильтрам`);

  // сообщение блокеров: инвентарь ['grill_pan'] + исключены ВСЕ ингредиенты — пустой
  // завтрак гарантирован при любом наполнении базы, «Нужный инвентарь» после списка
  // продуктов. (До этапа 5 хватало vegan + ['stove'] — теперь веганские завтраки
  // существуют, поэтому блокеры проверяем на полном исключении продуктов.)
  const ingNameById = new Map(ingredients.map((i) => [i.id, i.name]));
  const resVeganEq = generatePlan({
    ...reqEqBase, days: 1, seed: 42, equipment: ['grill_pan'],
    excludedIngredientIds: ingredients.map((i) => i.id),
    ingredientNames: Object.fromEntries(ingNameById),
  });
  const expectedEquip = [...new Set(recipesEq.filter((r) => r.meal_types.includes('breakfast')).flatMap((r) => (r.equipment ?? []).filter((e) => !['grill_pan'].includes(e))))].sort();
  const w = resVeganEq.warning ?? '';
  console.log(`  Блокеры vegan+['grill_pan']: ${w}`);
  if (resVeganEq.items.length !== 0) fail('сценарий 9г: vegan-план собрался (ожидался пустой с warning)');
  if (!w.includes('Чаще всего не хватает:')) fail('сценарий 9г: в warning нет списка нехватки продуктов');
  if (expectedEquip.length > 0 && !w.includes('Нужный инвентарь:')) {
    fail(`сценарий 9г: в warning нет «Нужный инвентарь» (ожидались: ${expectedEquip.join(', ')})`);
  } else if (expectedEquip.length > 0) {
    // в сообщении — человеческие названия из EQUIPMENT_LABELS, не enum-значения
    const expectedLabels = expectedEquip.map((e) => EQUIPMENT_LABELS[e] ?? e);
    const missing = expectedLabels.filter((e) => !w.includes(e));
    if (missing.length > 0) fail(`сценарий 9г: в «Нужный инвентарь» нет: ${missing.join(', ')}`);
    else console.log(`  ✓ «Нужный инвентарь: ${expectedLabels.join(', ')}» в сообщении блокеров (после продуктов)`);
  }

  // ==== Сценарий 10: maxRepeats — жёсткий кап повторов (PLAN5.md §В.1) ====
  console.log('\n--- Сценарий 10: maxRepeats (жёсткий кап повторов) ---');

  const usageStats = (items) => {
    const counts = new Map();
    for (const it of items) counts.set(it.recipe.id, (counts.get(it.recipe.id) ?? 0) + 1);
    return counts;
  };

  // (а) maxRepeats 1: 7×3, каждый рецепт не более 1 раза
  const resCap1 = generatePlan({ ...reqStorelessBase, days: 7, seed: 42, maxRepeats: 1 });
  if (resCap1.items.length !== 21) fail(`сценарий 10а: слотов ${resCap1.items.length}/21`);
  const u1 = usageStats(resCap1.items);
  const over1 = [...u1.values()].filter((c) => c > 1).length;
  if (over1 > 0) fail(`сценарий 10а: ${over1} рецептов повторились при maxRepeats=1`);
  else console.log(`  ✓ maxRepeats=1: ${u1.size} уникальных на 21 слот, повторов 0`);

  // (б) maxRepeats 2: каждый рецепт не более 2 раз
  const resCap2 = generatePlan({ ...reqStorelessBase, days: 7, seed: 42, maxRepeats: 2 });
  if (resCap2.items.length !== 21) fail(`сценарий 10б: слотов ${resCap2.items.length}/21`);
  const u2 = usageStats(resCap2.items);
  const over2 = [...u2.values()].filter((c) => c > 2).length;
  if (over2 > 0) fail(`сценарий 10б: ${over2} рецептов >2 раз при maxRepeats=2`);
  else console.log(`  ✓ maxRepeats=2: ${u2.size} уникальных на 21 слот, максимум ×2`);

  // (в) без капа — регресс: план собирается, разнообразие сохраняется (мягкий штраф жив)
  const resNoCap = generatePlan({ ...reqStorelessBase, days: 7, seed: 42 });
  if (resNoCap.items.length !== 21) fail(`сценарий 10в: слотов ${resNoCap.items.length}/21`);
  const distinctNoCap = usageStats(resNoCap.items).size;
  console.log(`  Без капа: ${distinctNoCap} уникальных рецептов на 21 слот (seed 42)`);
  if (distinctNoCap < 10) {
    fail(`сценарий 10в: без капа только ${distinctNoCap} уникальных рецептов из 21 слота — план однообразен`);
  } else {
    console.log('  ✓ без капа: план собирается, разнообразие на месте (мягкий штраф ≤3 дней не сломан)');
  }
  // мягкий штраф всё ещё в игре: за 30 сидов 1-дневных планов доля с повторами
  // соседних дней должна быть невелика (штраф 0.5 отбивает случайные повторы)
  let adjacentRepeatPlans = 0;
  for (let s = 1; s <= 30; s++) {
    const res = generatePlan({ ...reqStorelessBase, days: 2, seed: s });
    const day0 = res.items.filter((x) => x.day === 0).map((x) => x.recipe.id);
    const day1 = res.items.filter((x) => x.day === 1).map((x) => x.recipe.id);
    if (day0.some((id) => day1.includes(id))) adjacentRepeatPlans++;
  }
  const repeatShare = adjacentRepeatPlans / 30;
  console.log(`  Планов из 30 (2 дня) с повтором рецепта в соседнем дне: ${adjacentRepeatPlans} (${(repeatShare * 100).toFixed(0)}%)`);
  if (repeatShare > 0.5) {
    fail(`сценарий 10в: повторы в соседних днях в ${adjacentRepeatPlans}/30 планах — мягкий штраф, похоже, не работает`);
  }

  // (г) узкий пул + кап=1 → деградация: план собирается, warning «Повторы превышены»
  const narrow = [];
  for (const type of MEAL_TYPES) {
    const pool = recipes
      .filter((r) => r.meal_types.includes(type))
      .sort((a, b) => a.slug.localeCompare(b.slug))
      .slice(0, 2);
    narrow.push(...pool);
  }
  console.log(`  Узкий пул: ${narrow.length} рецептов (по 2 на meal_type)`);
  const resNarrow = generatePlan({
    ...reqStorelessBase, recipes: narrow, days: 7, seed: 42, maxRepeats: 1,
  });
  const narrowIds = new Set(narrow.map((r) => r.id));
  const leak = resNarrow.items.filter((it) => !narrowIds.has(it.recipe.id)).length;
  if (resNarrow.items.length !== 21) {
    fail(`сценарий 10г: план не собрался (${resNarrow.items.length}/21): ${resNarrow.warning ?? ''}`);
  } else if (leak > 0) {
    fail(`сценарий 10г: ${leak} item'ов вне узкого пула`);
  } else {
    const uN = usageStats(resNarrow.items);
    console.log(`  ✓ узкий пул + кап=1: план собран (${uN.size} уникальных на 21 слот), деградация честная`);
  }
  const wn = resNarrow.warning ?? '';
  if (!wn.includes('Повторы превышены')) {
    fail(`сценарий 10г: в warning нет «Повторы превышены» (фактически: «${wn}»)`);
  } else {
    console.log(`  ✓ warning: «${wn}»`);
  }

  // ==== Сценарий 11: speedMode — скорость готовки (PLAN6.md §Г) ====
  console.log('\n--- Сценарий 11: speedMode (скорость готовки) ---');

  // Детерминированный синтетический пул: на каждый meal_type по 2 рецепта с
  // minutes 10 / 2 с 50 / 2 с null (копии реальных рецептов с переписанными
  // minutes) — не зависит от фактического распределения minutes в живой БД.
  const speedPool = [];
  const speedByType = {};
  for (const type of MEAL_TYPES) {
    const six = recipes
      .filter((r) => r.meal_types.includes(type))
      .sort((a, b) => a.slug.localeCompare(b.slug))
      .slice(0, 6);
    if (six.length < 3) {
      fail(`сценарий 11: в тест-наборе меньше 3 рецептов типа ${type} (${six.length}) — пул не собрать`);
      continue;
    }
    speedByType[type] = six;
    six.forEach((r, i) => {
      const minutes = i % 3 === 0 ? 10 : i % 3 === 1 ? 50 : null;
      speedPool.push({ ...r, minutes });
    });
  }
  const fastCount = speedPool.filter((r) => r.minutes !== null && r.minutes <= 15).length;
  const slowCount = speedPool.filter((r) => r.minutes !== null && r.minutes > 45).length;
  const nullCount = speedPool.filter((r) => r.minutes === null).length;
  console.log(`  Синтетический пул: ${speedPool.length} рецептов (fast ${fastCount}, slow ${slowCount}, null ${nullCount})`);
  const speedBase = { ...reqStorelessBase, recipes: speedPool };

  // (а) fast → все item'ы minutes ≤ 15
  const resFast = generatePlan({ ...speedBase, days: 7, seed: 42, speedMode: 'fast' });
  if (resFast.items.length !== 21) fail(`сценарий 11а: слотов ${resFast.items.length}/21: ${resFast.warning ?? ''}`);
  const fastLeak = resFast.items.filter((it) => it.recipe.minutes === null || it.recipe.minutes > 15).length;
  if (fastLeak > 0) fail(`сценарий 11а: ${fastLeak} item'ов с minutes > 15 или null при speedMode fast`);
  else console.log(`  ✓ fast: 7×3 план, все minutes ≤ 15 (${resFast.items.length} слотов)`);

  // (б) normal → все ≤ 45, включая null-minutes (null считается обычным)
  const resNormal = generatePlan({ ...speedBase, days: 7, seed: 42, speedMode: 'normal' });
  if (resNormal.items.length !== 21) fail(`сценарий 11б: слотов ${resNormal.items.length}/21: ${resNormal.warning ?? ''}`);
  const normalLeak = resNormal.items.filter((it) => it.recipe.minutes !== null && it.recipe.minutes > 45).length;
  if (normalLeak > 0) fail(`сценарий 11б: ${normalLeak} item'ов с minutes > 45 при speedMode normal`);
  else console.log(`  ✓ normal: все minutes ≤ 45 или null (${resNormal.items.length} слотов)`);
  // null-minutes рецепты проходят normal-фильтр (на уровне кандидатов — детерминированно)
  const normalCands = filterCandidates('lunch', { ...speedBase, speedMode: 'normal' });
  const normalNulls = normalCands.filter((r) => r.minutes === null).length;
  // normal = null (2) + быстрые ≤45 (2); 50-минутные (2) исключаются
  if (normalCands.length !== 4 || normalNulls !== 2) {
    fail(`сценарий 11б: кандидаты lunch при normal = ${normalCands.length}/4 (2 fast + 2 null), null среди них ${normalNulls}/2`);
  } else {
    console.log('  ✓ normal: null-minutes рецепты остаются кандидатами (2 из 2), 50-минутные исключены');
  }

  // (в) slow → все > 45, null исключён
  const resSlow = generatePlan({ ...speedBase, days: 7, seed: 42, speedMode: 'slow' });
  if (resSlow.items.length !== 21) fail(`сценарий 11в: слотов ${resSlow.items.length}/21: ${resSlow.warning ?? ''}`);
  const slowLeak = resSlow.items.filter((it) => it.recipe.minutes === null || it.recipe.minutes <= 45).length;
  if (slowLeak > 0) fail(`сценарий 11в: ${slowLeak} item'ов с minutes ≤ 45 или null при speedMode slow`);
  else console.log(`  ✓ slow: все minutes > 45, null исключён (${resSlow.items.length} слотов)`);
  const slowCands = filterCandidates('lunch', { ...speedBase, speedMode: 'slow' });
  const slowNullLeak = slowCands.filter((r) => r.minutes === null || r.minutes <= 45).length;
  if (slowCands.length !== 2 || slowNullLeak > 0) {
    fail(`сценарий 11в: кандидаты lunch при slow = ${slowCands.length}/2 (ожидались только 50-минутные), утечка ${slowNullLeak}`);
  } else {
    console.log('  ✓ slow: кандидаты — только рецепты > 45 мин (null и быстрые исключены)');
  }

  // (г) 'any'/undefined → без фильтра (регресс): кандидаты совпадают с полным пулом,
  // план при 'any' и при undefined по одному сиду идентичен
  for (const type of MEAL_TYPES) {
    const full = speedPool.filter((r) => r.meal_types.includes(type)).length;
    const anyC = filterCandidates(type, { ...speedBase, speedMode: 'any' }).length;
    const undefC = filterCandidates(type, speedBase).length; // speedMode не передан
    if (anyC !== full || undefC !== full) {
      fail(`сценарий 11г: кандидаты ${type}: any ${anyC}/full ${full}, undefined ${undefC}/full ${full}`);
    }
  }
  const resAny = generatePlan({ ...speedBase, days: 7, seed: 42, speedMode: 'any' });
  const resSpeedUndef = generatePlan({ ...speedBase, days: 7, seed: 42 });
  const anySame =
    resAny.items.map((i) => `${i.recipe.id}:${i.servings}`).join() ===
    resSpeedUndef.items.map((i) => `${i.recipe.id}:${i.servings}`).join();
  if (resAny.items.length !== 21) fail(`сценарий 11г: слотов ${resAny.items.length}/21`);
  else if (!anySame) fail("сценарий 11г: план при speedMode 'any' ≠ плану без speedMode (один seed)");
  else console.log("  ✓ 'any' ≡ undefined: фильтра нет, планы по одному сиду идентичны");
  // и регресс на основной базе: сценарии 1–10 не передают speedMode — фильтра нет
  const mainUnfiltered = filterCandidates('lunch', reqStorelessBase).length;
  const mainFull = recipes.filter((r) => r.meal_types.includes('lunch')).length;
  if (mainUnfiltered !== mainFull) {
    fail(`сценарий 11г: на основной базе фильтр применился без speedMode (${mainUnfiltered}/${mainFull})`);
  } else {
    console.log('  ✓ основная база без speedMode: фильтра нет (регресс сценариев 1–10)');
  }

  // (д) empty-pool подсказка: fast + завтраки без быстрых → warning содержит «Скорость».
  // minutes=50 у ЛЮБОГО рецепта с 'breakfast' в meal_types (рецепт может принадлежать
  // нескольким типам — иначе он останется быстрым завтраком из чужого набора)
  const noFastPool = [];
  for (const type of MEAL_TYPES) {
    for (const r of speedByType[type] ?? []) {
      noFastPool.push({ ...r, minutes: r.meal_types.includes('breakfast') ? 50 : 10 });
    }
  }
  const resNoFast = generatePlan({
    ...speedBase, recipes: noFastPool, days: 1, seed: 42, speedMode: 'fast',
  });
  const wNoFast = resNoFast.warning ?? '';
  if (resNoFast.items.length !== 0) {
    fail(`сценарий 11д: план собрался (${resNoFast.items.length} слотов) — ожидался пустой с warning`);
  } else if (!wNoFast.includes('Скорость: попробуйте режим «Смешанный»')) {
    fail(`сценарий 11д: в warning нет подсказки «Скорость…» (фактически: «${wNoFast}»)`);
  } else {
    console.log(`  ✓ fast без быстрых завтраков: ${wNoFast}`);
  }

  // ==== Итог ====
  const uniq = new Set(result.items.map((x) => x.recipe.id)).size;
  console.log(`\nУникальных рецептов в плане с магазином: ${uniq} из ${result.items.length}`);
  if (problems.length === 0) {
    console.log('\nЧЕКПОИНТ ФАЗЫ 1 ЭТАПА 6 (speedMode): OK (сценарии 1–11)');
    process.exit(0);
  } else {
    console.log(`\nЧЕКПОИНТ ФАЗЫ 1 ЭТАПА 4: ЕСТЬ ПРОБЛЕМЫ (${problems.length}):`);
    for (const p of problems) console.log(`  - ${p}`);
    process.exit(1);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
