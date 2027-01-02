// The "brain": understands what you type and finds the rhythm of your purchases.
import { DICTIONARY } from './dictionary.js';
import { tr, trn } from './i18n.js';

const DAY = 86400000;

export function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9&\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function lev(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

// How well does the typed text q match one alias a? 0 = not at all.
function aliasScore(q, a) {
  if (!q || !a) return 0;
  if (a === q) return 100;
  if (a.startsWith(q) && q.length >= 2) return 82 - Math.min(20, (a.length - q.length) * 0.6);
  const aw = a.split(' ');
  const qw = q.split(' ');
  if (q.length >= 2 && aw.some((w) => w.startsWith(q))) return 68;
  if (qw.length > 1 && aw.length > 0 && aw.every((w) => qw.includes(w))) return 72;
  if (qw.some((w) => w.length >= 3 && aw.includes(w))) return 60;
  if (q.length >= 3 && a.includes(q)) return 52;
  if (q.length >= 4) {
    const d = lev(q, a);
    if (d === 1) return 58;
    if (d === 2 && q.length >= 7) return 46;
    for (const w of aw) if (w.length >= 4 && lev(q, w) === 1) return 50;
  }
  return 0;
}

// All the things the app knows: your own items first, then the built-in list.
export function knownItems(state) {
  const builtinByName = new Map(DICTIONARY.flatMap((d) => [[norm(d.name), d], [norm(tr(d.name)), d]]));
  const mine = state.items.map((it) => {
    const b = builtinByName.get(norm(it.name));
    return { ...it, aliases: b ? [...new Set([...(it.aliases || []), ...b.aliases])] : it.aliases || [], source: 'mine' };
  });
  const taken = new Set(mine.map((i) => norm(i.name)));
  const builtin = DICTIONARY.filter((d) => !taken.has(norm(d.name)) && !taken.has(norm(tr(d.name)))).map((d) => ({
    id: null,
    name: tr(d.name),
    cat: d.cat,
    aliases: d.aliases,
    source: 'builtin',
  }));
  return [...mine, ...builtin];
}

// Small caches so typing and drawing screens stay fast with years of entries. They are
// rebuilt whenever the list of entries changes.
const txKey = (state) => {
  const t = state.txs;
  const last = t[t.length - 1];
  return t.length + '|' + (last ? last.id + last.amount + last.date + (last.itemId || '') : '');
};
let byItemMemo = { txs: null, key: '', map: null };
export function txsByItem(state) {
  const key = txKey(state);
  if (byItemMemo.txs === state.txs && byItemMemo.key === key) return byItemMemo.map;
  const map = new Map();
  for (const t of state.txs) {
    if (!t.itemId) continue;
    let a = map.get(t.itemId);
    if (!a) map.set(t.itemId, (a = []));
    a.push(t);
  }
  byItemMemo = { txs: state.txs, key, map };
  return map;
}
const normCache = new Map();
function normC(s) {
  let v = normCache.get(s);
  if (v === undefined) {
    if (normCache.size > 5000) normCache.clear();
    normCache.set(s, (v = norm(s)));
  }
  return v;
}

let statsMemo = { txs: null, key: '', stats: null };
export function usageStats(state) {
  const key = txKey(state);
  if (statsMemo.txs === state.txs && statsMemo.key === key) return statsMemo.stats;
  const stats = computeUsage(state);
  statsMemo = { txs: state.txs, key, stats };
  return stats;
}
function computeUsage(state) {
  const stats = new Map();
  for (const t of state.txs) {
    if (!t.itemId) continue;
    const s = stats.get(t.itemId) || { count: 0, last: 0, accounts: {} };
    s.count++;
    s.last = Math.max(s.last, t.date);
    if (t.accountId) s.accounts[t.accountId] = (s.accounts[t.accountId] || 0) + 1;
    stats.set(t.itemId, s);
  }
  return stats;
}

// Suggest what the typed text means, best guess first.
export function suggest(state, text, { type = 'expense', limit = 4 } = {}) {
  const q = norm(text);
  const stats = usageStats(state);
  const items = knownItems(state);
  if (!q) {
    // Nothing typed yet: offer what you buy most.
    return items
      .filter((i) => i.id && stats.get(i.id))
      .filter((i) => (type === 'income') === (i.cat === 'income'))
      .sort((a, b) => stats.get(b.id).count - stats.get(a.id).count)
      .slice(0, limit);
  }
  const scored = [];
  for (const it of items) {
    let best = aliasScore(q, normC(it.name));
    for (const a of it.aliases || []) best = Math.max(best, aliasScore(q, normC(a)));
    if (best < 40) continue;
    const st = it.id ? stats.get(it.id) : null;
    if (st) best += Math.min(18, 4 * Math.log2(1 + st.count));
    if (it.source === 'mine') best += 4;
    if (type === 'income' && it.cat === 'income') best += 10;
    if (type === 'expense' && it.cat === 'income') best -= 15;
    scored.push({ ...it, score: best });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

export function usualAccount(state, itemId) {
  const st = usageStats(state).get(itemId);
  if (!st) return null;
  let best = null, n = 0;
  for (const [acc, c] of Object.entries(st.accounts)) {
    if (c > n && state.accounts.some((a) => a.id === acc && !a.archived)) { best = acc; n = c; }
  }
  return best;
}

// Turn "sand 12,50 cash" into { text: 'sand', amount: 12.5, accountId }
// "cash", "card", "bank" in English, Albanian and Hungarian pick the account.
const ACC_WORDS = { cash: 'cash', kesh: 'cash', keszpenz: 'cash', card: 'card', karte: 'card', karta: 'card', kartya: 'card', bank: 'bank', banka: 'bank' };

export function parseEntry(state, raw) {
  let s = String(raw || '').trim();
  let type = null;
  if (/^\+/.test(s)) { type = 'income'; s = s.slice(1); }
  let amount = null;
  // A little sum typed in the main box, like "kafe 100+50": add it up (150), don't keep only the last number.
  const sumM = s.match(/(\d+(?:[.,]\d{1,2})?)((?:\s*\+\s*\d+(?:[.,]\d{1,2})?)+)(?![\d\p{L}])/u);
  if (sumM) {
    const total = sumM[0].split('+').reduce((t, x) => t + parseFloat(x.trim().replace(',', '.')), 0);
    if (Number.isFinite(total)) {
      s = (s.slice(0, sumM.index) + ' ' + s.slice(sumM.index + sumM[0].length)).trim();
      const rest = parseEntry(state, s);
      return { ...rest, amount: Math.round(total * 100) / 100, type };
    }
  }
  const numRe = /(?:€|\$|£|lek|all|eur|huf)?\s*(\d{1,3}(?:[ .]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:€|\$|£|lekë|leke|lek|eur|ft|huf)?(?![\p{L}])/giu;
  const matches = [...s.matchAll(numRe)];
  if (matches.length) {
    const m = matches[matches.length - 1];
    let n = m[1];
    if (/[ .]\d{3}(?:[.,]|$)/.test(n) && /^\d{1,3}([ .]\d{3})+/.test(n)) {
      n = n.replace(/[ .](?=\d{3}\b)/g, '');
    }
    amount = parseFloat(n.replace(',', '.'));
    s = (s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length)).trim();
  }
  let accountId = null;
  const words = s.split(/\s+/).filter(Boolean);
  const keep = [];
  for (const w of words) {
    const nw = norm(w);
    const acc =
      state.accounts.find((a) => !a.archived && norm(a.name) === nw) ||
      (ACC_WORDS[nw] ? state.accounts.find((a) => !a.archived && a.type === ACC_WORDS[nw]) : null);
    if (acc && !accountId && words.length > 1) accountId = acc.id;
    else keep.push(w);
  }
  return { text: keep.join(' ').trim(), amount: Number.isFinite(amount) ? amount : null, accountId, type };
}

// ---------- Cycles ----------

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// Find the rhythm of one item from its purchase history.
export function analyseItem(state, item, now = Date.now()) {
  const txs = (txsByItem(state).get(item.id) || [])
    .filter((t) => t.type !== 'transfer')
    .sort((a, b) => a.date - b.date);
  const days = [...new Set(txs.map((t) => startOfDay(t.date)))];
  const manual = state.cycles.find((c) => c.itemId === item.id && c.active !== false);
  const total = txs.reduce((s, t) => s + t.amount, 0);
  const avg = txs.length ? total / days.length : manual?.amount || 0;
  const res = {
    item,
    count: txs.length,
    visits: days.length,
    total,
    avg,
    last: days.length ? days[days.length - 1] : null,
    first: days.length ? days[0] : null,
    manual: manual || null,
    every: null,
    detected: null,
    confidence: null,
    next: null,
    perMonth: null,
    status: 'none',
  };

  if (days.length >= 3) {
    const gaps = [];
    for (let i = 1; i < days.length; i++) gaps.push(Math.max(1, Math.round((days[i] - days[i - 1]) / DAY)));
    const recent = gaps.slice(-8);
    const med = median(recent);
    const mad = recent.reduce((s, g) => s + Math.abs(g - med), 0) / recent.length;
    const spread = mad / med;
    if (spread < 0.6) {
      res.detected = med;
      res.confidence = days.length >= 5 && spread < 0.3 ? 'high' : spread < 0.45 ? 'medium' : 'low';
    } else {
      res.status = 'irregular';
    }
    res.spread = spread;
  }

  // A "do" rule linked to this item (e.g. change cat sand every 8 days, a bag lasts 3 changes)
  // tells us how often you will need to buy it.
  const task = (state.tasks || []).find((t) => t.itemId === item.id && t.active !== false);
  if (task) {
    const ta = analyseTask(state, task, now);
    res.task = ta;
    if (!manual && ta.bagEvery) res.fromTask = ta.bagEvery;
  }
  res.every = manual ? manual.every : res.fromTask || res.detected;
  if (res.every) {
    const base = res.last ?? (manual?.start ? startOfDay(manual.start) : startOfDay(now));
    let next = base + res.every * DAY;
    if (res.last == null && manual?.start) next = startOfDay(manual.start);
    res.next = next;
    res.daysLeft = Math.round((next - startOfDay(now)) / DAY);
    const amt = manual?.amount || avg;
    res.perMonth = amt ? (amt * 30.44) / res.every : null;
    res.status = res.daysLeft < 0 ? 'overdue' : res.daysLeft <= 3 ? 'soon' : 'ok';
  } else if (days.length === 2 && res.status === 'none') {
    res.status = 'learning';
  }
  return res;
}

export function allCycles(state, now = Date.now()) {
  const out = [];
  for (const item of state.items) {
    if (item.cat === 'income') continue;
    out.push(analyseItem(state, item, now));
  }
  return out;
}

// approx: true gives "every ~2 weeks", for rhythms the app worked out itself.
export function describeEvery(days, approx = false) {
  if (!days) return '';
  const d = Math.round(days);
  const s = (() => {
    if (d === 1) return tr('every day');
    if (d === 7) return tr('every week');
    if (d % 7 === 0 && d <= 56) return tr('every {n} weeks', { n: d / 7 });
    if (d >= 28 && d <= 31) return tr('every month');
    if (d >= 58 && d <= 62) return tr('every {n} months', { n: 2 });
    if (d >= 88 && d <= 93) return tr('every {n} months', { n: 3 });
    if (d >= 360 && d <= 370) return tr('every year');
    return tr('every {n} days', { n: d });
  })();
  if (!approx) return s;
  // "every 2 weeks" -> "every ~2 weeks"; "every week" -> "every ~week"
  const w = tr('every day').split(' ')[0];
  return s.startsWith(w + ' ') ? w + ' ~' + s.slice(w.length + 1) : '~' + s;
}

export function describeWhen(daysLeft) {
  if (daysLeft == null) return '';
  if (daysLeft === 0) return tr('today');
  if (daysLeft === 1) return tr('tomorrow');
  if (daysLeft === -1) return tr('yesterday');
  if (daysLeft < 0) return tr('{n} days ago', { n: -daysLeft });
  if (daysLeft < 14) return tr('in {n} days', { n: daysLeft });
  if (daysLeft < 60) return trn(Math.round(daysLeft / 7), 'in {n} week', 'in {n} weeks');
  return trn(Math.round(daysLeft / 30), 'in {n} month', 'in {n} months');
}

// Guess a category for something the app has never seen.
export function guessCategory(text) {
  const s = suggest({ items: [], txs: [], accounts: [], cycles: [] }, text, { limit: 1 });
  return s[0] && s[0].score >= 55 ? s[0].cat : 'other';
}


// ---------- Rules for things you do (change cat sand every 8 days) ----------

function rhythmOf(days) {
  if (days.length < 3) return null;
  const gaps = [];
  for (let i = 1; i < days.length; i++) gaps.push(Math.max(1, Math.round((days[i] - days[i - 1]) / DAY)));
  const recent = gaps.slice(-8);
  return median(recent);
}

export function analyseTask(state, task, now = Date.now()) {
  const days = [...new Set((task.log || []).map(startOfDay))].sort((a, b) => a - b);
  const last = days.length ? days[days.length - 1] : null;
  const next = last != null ? last + task.every * DAY : startOfDay(task.start || now);
  const daysLeft = Math.round((next - startOfDay(now)) / DAY);
  const res = {
    task,
    done: days.length,
    last,
    next,
    daysLeft,
    actual: rhythmOf(days),
    status: daysLeft < 0 ? 'overdue' : daysLeft <= 1 ? 'soon' : 'ok',
    perBag: null,
    perBagLearned: false,
    bagEvery: null,
  };
  if (task.itemId) {
    // How many times you do it per purchase of the linked item.
    const buys = [...new Set((txsByItem(state).get(task.itemId) || []).filter((t) => t.type === 'expense').map((t) => startOfDay(t.date)))].sort((a, b) => a - b);
    if (buys.length >= 2 && days.length >= 3) {
      const from = buys[0];
      const to = buys[buys.length - 1];
      const doneBetween = days.filter((d) => d >= from && d < to).length;
      if (doneBetween >= 2) {
        res.perBag = Math.round((doneBetween / (buys.length - 1)) * 10) / 10;
        res.perBagLearned = true;
      }
    }
    if (task.perItem > 0) { res.perBag = task.perItem; res.perBagLearned = false; }
    if (res.perBag) res.bagEvery = Math.max(1, Math.round(task.every * res.perBag));
  }
  return res;
}

// ---------- Payday ----------

function addMonthsClamped(y, m, day) {
  const last = new Date(y, m + 1, 0).getDate();
  return new Date(y, m, Math.min(day, last)).getTime();
}

// Work out the current pay period. Uses your setting, or spots your salary.
export function payPeriod(state, now = Date.now()) {
  const today = startOfDay(now);
  let rule = state.settings.payday && state.settings.payday.mode !== 'auto' ? state.settings.payday : null;
  let auto = false;
  let salaryItem = null;
  const incomeTx = state.txs.filter((t) => t.type === 'income').sort((a, b) => b.date - a.date);
  const incomeItems = state.items.filter((i) => i.cat === 'income');
  // Biggest regular income = the paycheck.
  let best = null;
  for (const it of incomeItems) {
    const tx = incomeTx.filter((t) => t.itemId === it.id);
    if (tx.length < 2) continue;
    const total = tx.reduce((s, t) => s + t.amount, 0);
    if (!best || total > best.total) best = { it, tx, total };
  }
  if (best) salaryItem = best.it;
  if (!rule && best) {
    const days = [...new Set(best.tx.map((t) => startOfDay(t.date)))].sort((a, b) => a - b);
    const every = rhythmOf(days) || Math.round((days[days.length - 1] - days[0]) / DAY / Math.max(1, days.length - 1));
    if (every >= 27 && every <= 32) rule = { mode: 'monthly', day: new Date(days[days.length - 1]).getDate() };
    else if (every >= 5) rule = { mode: 'every', days: every, start: days[days.length - 1] };
    auto = !!rule;
  }
  if (!rule) return null;
  let start, end;
  if (rule.mode === 'monthly') {
    const d = new Date(today);
    let s0 = addMonthsClamped(d.getFullYear(), d.getMonth(), rule.day);
    if (s0 > today) s0 = addMonthsClamped(d.getFullYear(), d.getMonth() - 1, rule.day);
    const sd = new Date(s0);
    start = s0;
    end = addMonthsClamped(sd.getFullYear(), sd.getMonth() + 1, rule.day);
  } else {
    const every = rule.days || 14;
    const anchor = startOfDay(rule.start || today);
    const n = Math.floor((today - anchor) / (every * DAY));
    start = anchor + n * every * DAY;
    end = start + every * DAY;
  }
  const lastPays = salaryItem ? incomeTx.filter((t) => t.itemId === salaryItem.id).slice(0, 3) : [];
  const income = lastPays.length ? lastPays.reduce((s, t) => s + t.amount, 0) / lastPays.length : null;
  return { start, end, rule, auto, salaryItem, income, daysLeft: Math.round((end - today) / DAY) };
}

// What your regular things will cost from today until the next payday.
export function forecastUntil(state, end, now = Date.now()) {
  const today = startOfDay(now);
  const rows = [];
  for (const c of allCycles(state, now)) {
    if (!c.every || c.next == null) continue;
    let d = Math.max(c.next, today);
    let n = 0;
    // Something overdue counts once now, then follows its rhythm.
    for (; d < end && n < 400; d += c.every * DAY) n++;
    if (!n) continue;
    const amt = c.manual?.amount || c.avg || 0;
    rows.push({ c, count: n, cost: n * amt, firstDate: Math.max(c.next, today) });
  }
  rows.sort((a, b) => b.cost - a.cost);
  return { rows, total: rows.reduce((s, r) => s + r.cost, 0) };
}

// Remind for rules you set, and for clear habits that happen weekly or less often
// (no point nagging about coffee every 2 days). You can switch a habit off or on per item.
export function remindsFor(c) {
  if (c.item.remind === false) return false;
  if (c.manual || c.fromTask || c.item.remind === true) return true;
  return c.every >= 7 && (c.confidence === 'high' || c.confidence === 'medium');
}

// Everything that needs your attention now (due today, overdue, or within its heads-up days).
export function dueReminders(state, now = Date.now()) {
  const out = [];
  const today = startOfDay(now);
  for (const t of state.tasks || []) {
    if (t.active === false || (t.snoozeUntil && t.snoozeUntil > now)) continue;
    const a = analyseTask(state, t, now);
    if (a.daysLeft <= (t.remindBefore ?? 0)) out.push({ kind: 'do', id: t.id, title: t.title, daysLeft: a.daysLeft, a });
  }
  for (const c of allCycles(state, now)) {
    const rule = c.manual;
    if (!c.every || c.next == null) continue;
    if (!remindsFor(c)) continue;
    if (rule && rule.snoozeUntil && rule.snoozeUntil > now) continue;
    if (c.item.snoozeUntil && c.item.snoozeUntil > now) continue;
    if (c.daysLeft <= (rule?.remindBefore ?? 0) && c.daysLeft >= -60) out.push({ kind: 'buy', id: c.item.id, title: c.item.name, daysLeft: c.daysLeft, c });
  }
  return out.sort((a, b) => a.daysLeft - b.daysLeft);
}

// A small, readable schedule the phone can use to notify you while the app is closed.
export function notificationDigest(state, now = Date.now()) {
  const list = [];
  for (const t of state.tasks || []) {
    if (t.active === false) continue;
    const a = analyseTask(state, t, now);
    list.push({ title: t.title, next: a.next - (t.remindBefore || 0) * DAY, every: t.every, snoozeUntil: t.snoozeUntil || 0 });
  }
  for (const c of allCycles(state, now)) {
    if (!c.every || c.next == null || !remindsFor(c)) continue;
    list.push({ title: tr('Buy {what}', { what: c.item.name }), next: c.next - (c.manual?.remindBefore || 0) * DAY, every: c.every, snoozeUntil: Math.max(c.manual?.snoozeUntil || 0, c.item.snoozeUntil || 0) });
  }
  return list;
}
