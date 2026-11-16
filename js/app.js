import * as store from './store.js';
import { CATEGORIES } from './dictionary.js';
import {
  norm, suggest, parseEntry, usualAccount, analyseItem, allCycles, describeEvery, describeWhen,
  guessCategory, startOfDay, analyseTask, payPeriod, forecastUntil, dueReminders, notificationDigest, remindsFor,
} from './brain.js';
import { budgetStatus, priceTrend, priceAlerts, monthlyCosts, monthSummary, parseCSV, detectColumns, statementRows } from './extras.js';

const DAY = 86400000;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const APP_VERSION = '0.4.0';
const ACC_TYPES = { cash: { name: 'Cash', icon: '💵' }, card: { name: 'Card', icon: '💳' }, bank: { name: 'Bank', icon: '🏦' } };
const CURRENCIES = ['EUR', 'USD', 'GBP', 'ALL', 'CHF', 'PLN', 'RON', 'HUF', 'CZK', 'SEK', 'NOK', 'DKK', 'TRY', 'RSD', 'MKD', 'BGN', 'CAD', 'AUD', 'INR', 'JPY'];

let state = null;
const ui = { tab: 'home', search: '', accFilter: null, month: null, sheet: null, failed: 0, waitUntil: 0, hiddenAt: 0, lastFocus: null, installEvt: null, counted: false };

// ---------- helpers ----------
function money(n, { sign = false } = {}) {
  const cur = state?.settings?.currency || 'EUR';
  let s;
  if (cur === 'ALL' || cur === 'HUF') {
    // Albanian lek and Hungarian forint: no decimals, written after the number.
    s = Math.round(Math.abs(n)).toLocaleString(cur === 'HUF' ? 'hu-HU' : 'en-US') + (cur === 'HUF' ? ' Ft' : ' L');
    if (n < 0 && Math.round(Math.abs(n))) return '−' + s;
    return sign && n > 0 ? '+' + s : s;
  }
  try {
    s = new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 2 }).format(Math.abs(n));
  } catch {
    s = Math.abs(n).toFixed(2) + ' ' + cur;
  }
  if (n < 0) return '−' + s;
  return sign && n > 0 ? '+' + s : s;
}
const fmtDate = (ts, opts = { day: 'numeric', month: 'short' }) => new Date(ts).toLocaleDateString(undefined, opts);
const dayLabel = (ts) => {
  const d = Math.round((startOfDay(Date.now()) - startOfDay(ts)) / DAY);
  if (d === 0) return 'Today';
  if (d === 1) return 'Yesterday';
  return fmtDate(ts, { weekday: 'short', day: 'numeric', month: 'short', year: new Date(ts).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
};
const toInputDate = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fromInputDate = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d, 12).getTime(); };
const cat = (id) => CATEGORIES[id] || CATEGORIES.other;
// Items by id, rebuilt only when the item list changes.
const itemIdx = { arr: null, len: -1, map: new Map() };
const itemById = (id) => {
  if (itemIdx.arr !== state.items || itemIdx.len !== state.items.length) {
    itemIdx.map = new Map(state.items.map((i) => [i.id, i]));
    itemIdx.arr = state.items;
    itemIdx.len = state.items.length;
  }
  return itemIdx.map.get(id);
};
const accById = (id) => state.accounts.find((a) => a.id === id);
const accIcon = (a) => ACC_TYPES[a?.type]?.icon || '👛';
const activeAccounts = () => state.accounts.filter((a) => !a.archived);

function persist() {
  store.save(state);
  if (state.settings.notify) store.putDigest(notificationDigest(state));
}

// A short buzz on phones that support it (Android). Quietly does nothing elsewhere.
const buzz = (ms = 10) => { try { navigator.vibrate?.(ms); } catch {} };

// Usage counts. Kept only inside your encrypted data on this device, never sent anywhere.
function count(key, n = 1) {
  if (!state) return;
  const u = (state.usage ||= { since: Date.now() });
  u[key] = (u[key] || 0) + n;
}

// Amounts can be little sums: "12+3.50", "3*2,40", "20-4.5".
function evalAmount(raw) {
  const s = String(raw ?? '').replace(/\s/g, '').replace(/,/g, '.').replace(/[×x]/gi, '*').replace(/÷/g, '/');
  if (!s) return NaN;
  if (!/^[\d.+\-*/]+$/.test(s)) return NaN;
  const tokens = s.match(/\d*\.?\d+|[+\-*/]/g);
  if (!tokens || tokens.join('') !== s) return NaN;
  // * and / first, then + and -
  const terms = [];
  let op = '+', i = 0;
  while (i < tokens.length) {
    let v = parseFloat(tokens[i++]);
    if (!Number.isFinite(v)) return NaN;
    while (tokens[i] === '*' || tokens[i] === '/') {
      const o = tokens[i++];
      const w = parseFloat(tokens[i++]);
      if (!Number.isFinite(w)) return NaN;
      v = o === '*' ? v * w : v / w;
    }
    terms.push(op === '-' ? -v : v);
    if (i < tokens.length) { op = tokens[i++]; if (op !== '+' && op !== '-') return NaN; }
  }
  const total = terms.reduce((a, b) => a + b, 0);
  return Number.isFinite(total) ? Math.round(total * 100) / 100 : NaN;
}

// In-app confirm / input dialog (native dialogs are ugly and blocked in some places).
function ask(message, { ok = 'OK', danger = false, input = null } = {}) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'dialog-wrap';
    wrap.innerHTML = `<div class="dialog" role="${danger ? 'alertdialog' : 'dialog'}" aria-modal="true" aria-labelledby="askMsg">
      <p id="askMsg">${esc(message).replace(/\n/g, '<br>')}</p>
      ${input ? `<input id="askIn" type="password" inputmode="numeric" autocomplete="off" placeholder="${esc(input)}" aria-label="${esc(input)}">` : ''}
      <div class="dialog-btns"><button id="askNo">Cancel</button><button id="askYes" class="${danger ? 'danger' : 'primary'}">${esc(ok)}</button></div>
    </div>`;
    document.body.appendChild(wrap);
    const before = document.activeElement;
    const done = (v) => { wrap.remove(); document.removeEventListener('keydown', onKey, true); before?.focus?.({ preventScroll: true }); resolve(v); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); done(input ? null : false); }
      else if (e.key === 'Enter' && input) { e.preventDefault(); done($('#askIn', wrap).value); }
    };
    document.addEventListener('keydown', onKey, true);
    $('#askNo', wrap).onclick = () => done(input ? null : false);
    $('#askYes', wrap).onclick = () => done(input ? $('#askIn', wrap).value : true);
    wrap.onclick = (e) => { if (e.target === wrap) done(input ? null : false); };
    setTimeout(() => ($('#askIn', wrap) || $('#askYes', wrap)).focus(), 50);
  });
}


function toast(msg, action = null) {
  const t = $('#toast');
  t.innerHTML = `<span>${msg}</span>${action ? `<button id="toastBtn">${esc(action.label)}</button>` : ''}`;
  t.classList.add('show');
  if (action) $('#toastBtn').onclick = () => { t.classList.remove('show'); action.run(); };
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), action ? 5000 : 3200);
}

// Small inline icons (crisp at any size, follow the text color)
const ICONS = {
  home: '<path d="M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1z"/>',
  history: '<path d="M7 4h10a1 1 0 0 1 1 1v15l-3-2-3 2-3-2-3 2V5a1 1 0 0 1 1-1z"/><path d="M9 9h6M9 13h4"/>',
  cycles: '<path d="M19 8a8 8 0 0 0-14 1.5M5 16a8 8 0 0 0 14-1.5"/><path d="M19 4v4h-4M5 20v-4h4"/>',
  insights: '<path d="M5 20V11M12 20V5M19 20v-6"/>',
  lock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  gear: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
};
const icon = (n) => `<svg viewBox="0 0 24 24" class="i" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${ICONS[n]}</svg>`;
const catTone = (id) => `tone-${CATEGORIES[id] ? id : 'other'}`;

// Friendly empty screens: a small drawing, one line of what to do, and a button.
const ART = {
  wallet: '<rect x="14" y="30" width="92" height="62" rx="14" class="a-fill"/><rect x="20" y="36" width="80" height="50" rx="10" class="a-stitch"/><path d="M74 52h32v20H74a10 10 0 0 1 0-20z" class="a-flap"/><circle cx="80" cy="62" r="3.5" class="a-dot"/><circle cx="44" cy="22" r="10" class="a-coin"/><path d="M44 17v10M41 20h5a2 2 0 0 1 0 4h-4a2 2 0 0 0 0 4h5" class="a-coin-line"/>',
  search: '<circle cx="54" cy="52" r="26" class="a-fill"/><circle cx="54" cy="52" r="18" class="a-stitch"/><path d="M74 72l20 20" class="a-handle"/>',
  cycle: '<circle cx="60" cy="58" r="34" class="a-fill"/><path d="M84 46a26 26 0 0 0-46-6M36 70a26 26 0 0 0 46 6" class="a-handle"/><path d="M86 34v12H74M34 82V70h12" class="a-handle"/>',
  chart: '<rect x="18" y="28" width="84" height="64" rx="14" class="a-fill"/><path d="M34 78V62M50 78V50M66 78V58M82 78V42" class="a-handle"/>',
};
const emptyState = (art, title, text, actions = '') => `<div class="empty-state"><svg viewBox="0 0 120 104" aria-hidden="true">${ART[art]}</svg><b>${title}</b><p>${text}</p>${actions}</div>`;

function balances() {
  const b = {};
  for (const a of state.accounts) b[a.id] = a.start || 0;
  for (const t of state.txs) {
    if (t.type === 'expense') b[t.accountId] -= t.amount;
    else if (t.type === 'income') b[t.accountId] += t.amount;
    else if (t.type === 'transfer') { b[t.accountId] -= t.amount; b[t.toAccountId] += t.amount; }
  }
  return b;
}

function txTitle(t) {
  if (t.type === 'transfer') return `${accById(t.accountId)?.name || '?'} → ${accById(t.toAccountId)?.name || '?'}`;
  return itemById(t.itemId)?.name || t.note || 'Something';
}
function txIcon(t) {
  if (t.type === 'transfer') return '🔄';
  return cat(itemById(t.itemId)?.cat).icon;
}

function txRow(t) {
  const acc = accById(t.accountId);
  const amt = t.type === 'expense' ? -t.amount : t.type === 'income' ? t.amount : 0;
  return `<button class="row" data-action="editTx" data-id="${t.id}">
    <span class="ico ${t.type === 'transfer' ? 'tone-transfer' : catTone(itemById(t.itemId)?.cat)}">${txIcon(t)}</span>
    <span class="grow"><b>${esc(txTitle(t))}</b><small>${t.type === 'transfer' ? 'Transfer' : `${accIcon(acc)} ${esc(acc?.name || '')}`}${t.note && t.type !== 'transfer' ? ' · ' + esc(t.note) : ''}</small></span>
    <span class="amt ${amt < 0 ? 'neg' : amt > 0 ? 'pos' : ''}">${t.type === 'transfer' ? money(t.amount) : money(amt, { sign: true })}</span>
  </button>`;
}

// ---------- PIN pad ----------
function pinPad({ title, subtitle = '', onDone, extra = '' }) {
  let digits = '';
  const root = $('#app');
  root.innerHTML = `<div class="lock">
    <div class="logo">👛</div>
    <h1>${title}</h1>
    <p class="muted" id="pinMsg">${subtitle}</p>
    <div class="dots" role="img" aria-label="0 of 6 digits entered">${'<i></i>'.repeat(6)}</div>
    <div class="pad" role="group" aria-label="PIN keypad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button data-k="${n}">${n}</button>`).join('')}<span></span><button data-k="0">0</button><button data-k="del" aria-label="Delete last digit">⌫</button></div>
    ${extra}
  </div>`;
  const dots = $$('.dots i', root);
  const show = () => {
    dots.forEach((d, i) => d.classList.toggle('on', i < digits.length));
    $('.dots', root)?.setAttribute('aria-label', `${digits.length} of 6 digits entered`);
  };
  const api = {
    error(msg) {
      $('#pinMsg').textContent = msg;
      $('.dots').classList.add('shake');
      buzz([30, 40, 30]);
      setTimeout(() => $('.dots')?.classList.remove('shake'), 400);
      digits = '';
      show();
    },
    message(msg) { $('#pinMsg').textContent = msg; },
  };
  const press = async (k) => {
    if (k === 'del') digits = digits.slice(0, -1);
    else if (digits.length < 6) { digits += k; buzz(5); }
    show();
    if (digits.length === 6) {
      const d = digits;
      setTimeout(() => onDone(d, api), 120);
    }
  };
  $$('.pad button', root).forEach((b) => b.addEventListener('click', () => press(b.dataset.k)));
  document.onkeydown = (e) => {
    if (!$('.pad')) return;
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') press('del');
  };
  return api;
}

// ---------- Unlock / onboarding ----------
async function showLock() {
  pinPad({
    title: 'Welcome back',
    subtitle: 'Enter your PIN',
    extra: `<button class="link" id="forgot">Forgot PIN?</button>`,
    onDone: async (pin, api) => {
      // The wrong-PIN counter survives closing the app, so guessing can't be sped up by reloading.
      const g = await store.getGuard();
      if (Date.now() < g.waitUntil) return api.error(`Too many tries. Wait ${Math.ceil((g.waitUntil - Date.now()) / 1000)}s`);
      api.message('Unlocking…');
      try {
        state = migrate(await store.unlock(pin));
        if (g.failed) store.setGuard({ failed: 0, waitUntil: 0 });
        startApp();
      } catch {
        g.failed++;
        // 30s after 5 wrong tries, then doubling, up to an hour.
        if (g.failed >= 5) g.waitUntil = Date.now() + Math.min(3600000, 30000 * 2 ** (g.failed - 5));
        await store.setGuard(g);
        api.error(g.failed >= 5 ? 'Wrong PIN. Wait a bit before trying again.' : 'Wrong PIN, try again');
      }
    },
  });
  $('#forgot').onclick = async () => {
    if (await ask('Your data is encrypted with your PIN, so without it nobody can open it, not even you.\n\nYou can erase everything and start fresh, then restore a backup file if you have one.', { ok: 'Erase and start fresh', danger: true })) {
      await store.wipe();
      showOnboarding();
    }
  };
}

function migrate(s) {
  s.settings ||= {};
  s.settings.currency ||= 'EUR';
  s.settings.autoLockMin ??= 1;
  s.accounts ||= [];
  s.items ||= [];
  s.txs ||= [];
  s.cycles ||= [];
  s.tasks ||= [];
  s.settings.payday ||= { mode: 'auto' };
  s.settings.notify ??= false;
  s.settings.theme ||= 'system';
  s.settings.receiptLang ||= s.settings.currency === 'HUF' ? 'hun' : 'sqi';
  s.usage ||= { since: Date.now() };
  return s;
}

function showOnboarding() {
  const guess = (() => {
    try {
      const loc = navigator.language || '';
      if (/-(US)$/.test(loc)) return 'USD';
      if (/-(GB)$/.test(loc)) return 'GBP';
      if (/^sq|-(AL)$/.test(loc)) return 'ALL';
      if (/^hu|-(HU)$/.test(loc)) return 'HUF';
      if (/-(CH)$/.test(loc)) return 'CHF';
    } catch {}
    return 'EUR';
  })();
  $('#app').innerHTML = `<div class="onboard">
    <div class="logo">👛</div>
    <h1>Your wallet with a brain</h1>
    <p class="muted">Type what you spent, like <b>sand 12</b>. It figures out what it was, and over time it learns how often you buy things, so you know what's coming up.</p>
    <div class="card form">
      <label>Currency
        <select id="obCur">${CURRENCIES.map((c) => `<option ${c === guess ? 'selected' : ''}>${c}</option>`).join('')}</select>
      </label>
      <p class="label">How much do you have right now? <span class="muted">(you can skip this)</span></p>
      ${Object.entries(ACC_TYPES).map(([k, v]) => `<label class="inline">${v.icon} ${v.name}<input id="ob_${k}" inputmode="decimal" placeholder="0"></label>`).join('')}
    </div>
    <button class="primary big" id="obNext">Continue</button>
    <p class="muted small">Your data stays on this device, encrypted with a PIN you choose next.</p>
  </div>`;
  $('#obNext').onclick = () => {
    const currency = $('#obCur').value;
    const accounts = Object.entries(ACC_TYPES).map(([k, v]) => ({
      id: uid(), name: v.name, type: k, start: parseFloat(($(`#ob_${k}`).value || '0').replace(',', '.')) || 0,
    }));
    choosePin((pin) => {
      state = migrate({ v: 1, settings: { currency }, accounts, items: [], txs: [], cycles: [] });
      store.create(pin, state).then(() => {
        startApp();
        toast('All set. Tap <b>+</b> to add your first expense.');
      });
    });
  };
}

function choosePin(done, title = 'Choose a 6-digit PIN') {
  pinPad({
    title,
    subtitle: 'You will use it to open the app',
    onDone: (pin, api) => {
      if (/^(\d)\1{5}$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) return api.error('Too easy to guess. Try another.');
      pinPad({
        title: 'Enter it again',
        subtitle: 'Just to be sure',
        onDone: (pin2, api2) => {
          if (pin2 !== pin) { api2.error("They didn't match. Start over."); setTimeout(() => choosePin(done, title), 900); return; }
          done(pin);
        },
      });
    },
  });
}

// ---------- App shell ----------
function startApp() {
  document.onkeydown = null;
  if (!ui.counted) { count('opens'); ui.counted = true; }
  window.applyTheme?.(state.settings.theme);
  $('#app').innerHTML = `
    <a class="skip" href="#view">Skip to content</a>
    <header class="top"><h1 id="title">Wallet</h1>
      <div class="actions"><button data-action="lock" aria-label="Lock the app">${icon('lock')}</button><button data-action="settings" aria-label="Settings">${icon('gear')}</button></div>
    </header>
    <main id="view" tabindex="-1"></main>
    <button class="fab" data-action="add" aria-label="Add an expense">${icon('plus')}</button>
    <nav class="tabs" aria-label="Sections">
      ${[['home', 'Home'], ['history', 'History'], ['cycles', 'Cycles'], ['insights', 'Insights']]
        .map(([k, n]) => `<button data-tab="${k}">${icon(k)}<span>${n}</span></button>`).join('')}
    </nav>
    <div id="sheetWrap" class="sheet-wrap" aria-hidden="true"><div class="sheet" id="sheet" role="dialog" aria-modal="true" aria-labelledby="sheetTitle"></div></div>`;
  $$('.tabs button').forEach((b) => (b.onclick = () => goTab(b.dataset.tab)));
  $('#sheetWrap').addEventListener('click', (e) => { if (e.target.id === 'sheetWrap') closeSheet(); });
  sheetGestures();
  ui.countUp = true;
  ui.enter = true;
  render();
  // Home-screen shortcuts: open straight into adding or scanning.
  const launch = ui.launch; ui.launch = null;
  if (launch === 'add') openEntry();
  if (launch === 'scan') { openEntry(); setTimeout(() => $('#picIn')?.click(), 400); }
}

// Switch tabs with a soft cross-fade where the browser supports it.
function goTab(tab) {
  if (tab === ui.tab) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  ui.tab = tab;
  ui.enter = true;
  const swap = () => { render(); window.scrollTo(0, 0); };
  if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.startViewTransition(swap);
  else swap();
}

function render() {
  if (!state) return;
  $$('.tabs button').forEach((b) => {
    const on = b.dataset.tab === ui.tab;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  const titles = { home: 'Wallet', history: 'History', cycles: 'Cycles', insights: 'Insights' };
  $('#title').textContent = titles[ui.tab];
  const v = $('#view');
  v.innerHTML = { home: homeView, history: historyView, cycles: cyclesView, insights: insightsView }[ui.tab]();
  v.classList.toggle('enter', !!ui.enter);
  ui.enter = false;
  if (ui.tab === 'history') {
    const s = $('#search');
    let t = null;
    // Wait for a pause in typing so long histories don't redraw on every letter.
    s.oninput = () => { clearTimeout(t); t = setTimeout(() => { ui.search = s.value; $('#histList').innerHTML = historyList(); }, 120); };
  }
  if (ui.countUp && ui.tab === 'home') countUp($('.hero .big-num'));
  ui.countUp = false;
}

// The balance rolls up to its value when the app opens.
function countUp(el) {
  if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const final = el.textContent;
  const target = +el.dataset.value;
  if (!Number.isFinite(target) || Math.abs(target) < 1) return;
  const t0 = performance.now(), dur = 650;
  const step = (now) => {
    const p = Math.min(1, (now - t0) / dur);
    const e = 1 - (1 - p) ** 3;
    el.textContent = p < 1 ? money(target * e) : final;
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ---------- Home ----------
function homeView() {
  const bal = balances();
  const accs = activeAccounts();
  const total = accs.reduce((s, a) => s + bal[a.id], 0);
  const due = dueReminders(state);
  const dueIds = new Set(due.map((r) => r.id));
  const cycles = allCycles(state).filter((c) => c.next && c.daysLeft <= 7 && !dueIds.has(c.item.id)).sort((a, b) => a.daysLeft - b.daysLeft).slice(0, 4);
  const pp = payPeriod(state);
  const fc = pp ? forecastUntil(state, pp.end) : null;
  const budgets = budgetStatus(state);
  const repeats = quickRepeats();
  const now = new Date();
  const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const summaryKey = `${lastMonth.getFullYear()}-${lastMonth.getMonth()}`;
  const showSummary = now.getDate() <= 7 && state.settings.summarySeen !== summaryKey && state.txs.some((t) => t.date >= lastMonth.getTime() && t.date < new Date(now.getFullYear(), now.getMonth(), 1).getTime());
  const needBackup = state.txs.filter((t) => !t.demo).length >= 20 && Date.now() - (state.settings.lastBackup || 0) > 30 * DAY && (state.settings.backupNudgeUntil || 0) < Date.now();
  const recent = [...state.txs].sort((a, b) => b.date - a.date || b.created - a.created).slice(0, 8);
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
  const spentMonth = state.txs.filter((t) => t.type === 'expense' && t.date >= monthStart.getTime()).reduce((s, t) => s + t.amount, 0);
  return `
    <section class="hero">
      <small>Total balance</small>
      <div class="big-num" data-value="${total}">${money(total)}</div>
      <small>Spent this month: <b>${money(spentMonth)}</b></small>
      ${pp ? `<button class="hero-link" data-action="tab" data-tab="cycles">Payday ${describeWhen(pp.daysLeft)} · regular costs until then ≈ <b>${money(fc.total)}</b> ›</button>` : ''}
    </section>
    <div class="accounts">${accs.map((a) => `<button class="acc" data-action="editAccount" data-id="${a.id}"><span>${accIcon(a)} ${esc(a.name)}</span><b class="${bal[a.id] < 0 ? 'neg' : ''}">${money(bal[a.id])}</b></button>`).join('')}</div>
    <button class="quick" data-action="add"><span>✏️</span> What did you spend? <i>e.g. sand 12</i></button>
    ${repeats.length ? `<div class="repeat"><small>Again</small><div class="chips scroll">${repeats.map((r) => `<button class="chip rep" data-action="repeat" data-id="${r.item.id}">${cat(r.item.cat).icon} ${esc(r.item.name)} <b>${money(r.amount)}</b></button>`).join('')}</div></div>` : ''}
    ${showSummary ? `<button class="card summary-cta" data-action="summary" data-y="${lastMonth.getFullYear()}" data-m="${lastMonth.getMonth()}"><span class="big-emoji">🗓️</span><span class="grow"><b>Your ${lastMonth.toLocaleDateString(undefined, { month: 'long' })} in review</b><small>Where the money went and what changed</small></span><span>›</span></button>` : ''}
    ${installCard()}
    ${needBackup ? `<div class="card nudge"><span class="grow"><b>Back up your wallet</b><small>Everything lives only on this phone. Save an encrypted copy to Google Drive in two taps.</small></span><div class="remind-btns"><button class="primary sm" data-action="backup">Back up</button><button class="sm" data-action="backupLater">Later</button></div></div>` : ''}
    ${due.length ? `<h2>Reminders</h2><div class="reminders">${due.map(reminderCard).join('')}</div>` : ''}
    ${budgets.length ? `<h2>Budgets this month</h2><button class="card budgets" data-action="budgets">${budgets.map(budgetRow).join('')}</button>` : ''}
    ${cycles.length ? `<h2>Coming up</h2><div class="list">${cycles.map(cycleRow).join('')}</div>` : ''}
    <h2>Recent</h2>
    ${recent.length ? `<div class="list">${recent.map(txRow).join('')}</div>` : emptyState('wallet', 'Your wallet is empty', 'Tap <b>＋</b> and type something like <b>coffee 2</b>. The app works out the rest.', '<div class="empty-btns"><button class="primary sm" data-action="add">Add an expense</button><button class="sm" data-action="demo">Try sample data</button></div>')}
  `;
}

// ---------- History ----------
function historyView() {
  const accs = activeAccounts();
  return `
    <input id="search" class="search" type="search" placeholder="Search, e.g. sand" value="${esc(ui.search)}">
    <div class="chips scroll">
      <button class="chip ${!ui.accFilter ? 'on' : ''}" data-action="accFilter" data-id="">All</button>
      ${accs.map((a) => `<button class="chip ${ui.accFilter === a.id ? 'on' : ''}" data-action="accFilter" data-id="${a.id}">${accIcon(a)} ${esc(a.name)}</button>`).join('')}
    </div>
    <div id="histList">${historyList()}</div>`;
}

function historyList() {
  const q = norm(ui.search);
  let txs = [...state.txs].sort((a, b) => b.date - a.date || b.created - a.created);
  if (ui.accFilter) txs = txs.filter((t) => t.accountId === ui.accFilter || t.toAccountId === ui.accFilter);
  if (q) {
    txs = txs.filter((t) => {
      const it = itemById(t.itemId);
      const hay = norm([txTitle(t), t.note, it ? cat(it.cat).name : '', ...(it?.aliases || [])].join(' '));
      return hay.includes(q);
    });
  }
  if (!txs.length) return q ? emptyState('search', 'Nothing found', `No entries match “${esc(ui.search)}”. Try a shorter word.`) : emptyState('wallet', 'No entries yet', 'Everything you add shows up here, newest first.', '<div class="empty-btns"><button class="primary sm" data-action="add">Add an expense</button></div>');
  const groups = [];
  for (const t of txs.slice(0, 400)) {
    const d = startOfDay(t.date);
    if (!groups.length || groups[groups.length - 1].d !== d) groups.push({ d, txs: [] });
    groups[groups.length - 1].txs.push(t);
  }
  const sumLine = q ? (() => {
    const spent = txs.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
    return `<div class="note">${txs.length} entries · ${money(spent)} spent in total</div>`;
  })() : '';
  return sumLine + groups.map((g) => {
    const spent = g.txs.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
    return `<div class="day"><span>${dayLabel(g.d)}</span><span>${spent ? money(-spent) : ''}</span></div><div class="list">${g.txs.map(txRow).join('')}</div>`;
  }).join('');
}

function spark(vals) {
  const w = 300, h = 54, pad = 6;
  const min = Math.min(...vals), max = Math.max(...vals);
  const x = (i) => pad + (i * (w - pad * 2)) / Math.max(1, vals.length - 1);
  const y = (v) => (max === min ? h / 2 : h - pad - ((v - min) * (h - pad * 2)) / (max - min));
  const pts = vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts} ${x(vals.length - 1)},${h} ${x(0)},${h}" class="spark-fill"/><polyline points="${pts}" class="spark-line"/><circle cx="${x(vals.length - 1)}" cy="${y(vals[vals.length - 1])}" r="3.5" class="spark-dot"/></svg>`;
}

// ---------- Quick repeats & budgets ----------
function quickRepeats() {
  const since = Date.now() - 60 * DAY;
  const counts = new Map();
  for (const t of state.txs) {
    if (t.type !== 'expense' || !t.itemId || t.date < since) continue;
    const c = counts.get(t.itemId) || { n: 0, last: null };
    c.n++;
    if (!c.last || t.date > c.last.date) c.last = t;
    counts.set(t.itemId, c);
  }
  return [...counts.entries()]
    .filter(([, c]) => c.n >= 2)
    .sort((a, b) => b[1].n - a[1].n)
    .slice(0, 6)
    .map(([id, c]) => ({ item: itemById(id), amount: c.last.amount, accountId: usualAccount(state, id) || c.last.accountId }))
    .filter((r) => r.item);
}

function repeatPurchase(id) {
  const r = quickRepeats().find((x) => x.item.id === id);
  if (!r) return;
  const tx = { id: uid(), type: 'expense', amount: r.amount, itemId: id, accountId: r.accountId, toAccountId: null, date: Date.now(), note: '', created: Date.now() };
  state.txs.push(tx);
  count('repeats');
  buzz(12);
  persist(); render();
  toast(`Added <b>${esc(r.item.name)}</b> ${money(r.amount)} · ${esc(accById(r.accountId)?.name || '')}`, { label: 'Undo', run: () => { state.txs = state.txs.filter((t) => t.id !== tx.id); persist(); render(); } });
}

function budgetRow(b) {
  const pct = Math.min(100, (b.spent / b.limit) * 100);
  const msg = b.status === 'over' ? `<span class="neg">${money(b.spent - b.limit)} over</span>`
    : b.status === 'pace' ? `${money(b.left)} left · <span class="warn">on pace to go over by ${money(b.projected - b.limit)}</span>`
    : `${money(b.left)} left · about ${money(b.perDayLeft)} a day`;
  return `<div class="budget ${b.status}"><div class="budget-top"><span>${cat(b.cat).icon} ${cat(b.cat).name}</span><b>${money(b.spent)} <small>/ ${money(b.limit)}</small></b></div><div class="meter"><i style="width:${pct}%"></i></div><small>${msg}</small></div>`;
}

function openBudgets() {
  const bs = state.settings.budgets || {};
  const exp = state.txs.filter((t) => t.type === 'expense' && t.date > Date.now() - 92 * DAY);
  const avg = {};
  for (const t of exp) { const c = itemById(t.itemId)?.cat || 'other'; avg[c] = (avg[c] || 0) + t.amount / 3; }
  const cats = Object.entries(CATEGORIES).filter(([k]) => k !== 'income').sort((a, b) => (avg[b[0]] || 0) - (avg[a[0]] || 0));
  openSheet(`
    <div class="sheet-head"><h2>Monthly budgets</h2><button class="x" data-action="close">✕</button></div>
    <p class="muted small">Set a limit for the categories you want to keep an eye on. Leave the rest empty. The grey number is what you usually spend in a month.</p>
    <div class="card form budget-form">${cats.map(([k, c]) => `<label class="inline"><span>${c.icon} ${c.name}${avg[k] ? `<small> · usually ${money(avg[k])}</small>` : ''}</span><input inputmode="decimal" data-bcat="${k}" value="${bs[k] || ''}" placeholder="${avg[k] ? Math.ceil(avg[k] / 10) * 10 : '—'}"></label>`).join('')}</div>
    <button class="primary big" id="bSave">Save budgets</button>
  `, (root) => {
    $('#bSave', root).onclick = () => {
      const out = {};
      $$('[data-bcat]', root).forEach((i) => { const v = parseFloat(i.value.replace(',', '.')); if (v > 0) out[i.dataset.bcat] = v; });
      state.settings.budgets = out;
      persist(); closeSheet(); render();
      toast(Object.keys(out).length ? 'Budgets saved' : 'Budgets cleared');
    };
  });
}

// ---------- Month in review ----------
function openSummary(y, m) {
  const sm = monthSummary(state, y, m, (c) => cat(c).name);
  const name = new Date(y, m, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const diff = sm.prev ? ((sm.spent - sm.prev) / sm.prev) * 100 : null;
  const max = sm.catRows[0]?.now || 1;
  state.settings.summarySeen = `${y}-${m}`; persist();
  openSheet(`
    <div class="sheet-head"><h2>${name}</h2><button class="x" data-action="close">✕</button></div>
    <section class="review-hero">
      <small>You spent</small>
      <div class="big-num">${money(sm.spent)}</div>
      <small>${diff != null ? `${diff > 0 ? '▲' : '▼'} ${Math.abs(diff).toFixed(0)}% vs the month before (${money(sm.prev)})` : `${sm.count} entries`}</small>
    </section>
    <div class="stats three">
      <div class="stat"><small>Came in</small><b>${money(sm.income)}</b></div>
      <div class="stat"><small>${sm.saved >= 0 ? 'Kept' : 'Short by'}</small><b class="${sm.saved < 0 ? 'neg' : 'pos'}">${money(Math.abs(sm.saved))}</b></div>
      <div class="stat"><small>Per day</small><b>${money(sm.perDay)}</b></div>
    </div>
    ${sm.tips.length ? `<h3>Worth knowing</h3><div class="tips">${sm.tips.map((t) => `<div class="tip"><span>${t.icon}</span><p>${esc(t.text)} <b>${money(Math.abs(t.amount))}</b></p></div>`).join('')}</div>` : ''}
    <h3>Where it went</h3>
    <div class="card">${sm.catRows.filter((c) => c.now > 0).map((c) => `<div class="bar"><span>${cat(c.cat).icon} ${cat(c.cat).name}${c.prev ? ` <em class="${c.diff > 0 ? 'neg' : 'pos'}">${c.diff > 0 ? '+' : '−'}${money(Math.abs(c.diff))}</em>` : ''}</span><b>${money(c.now)}</b><i style="width:${(c.now / max) * 100}%"></i></div>`).join('') || '<p class="muted">Nothing spent.</p>'}</div>
    ${sm.topItems.length ? `<h3>Top things</h3><div class="list">${sm.topItems.map((r) => `<button class="row" data-action="item" data-id="${r.item?.id}"><span class="ico ${catTone(r.item?.cat)}">${cat(r.item?.cat).icon}</span><span class="grow"><b>${esc(r.item?.name || '?')}</b><small>${r.count === 1 ? 'once' : r.count + ' times'}</small></span><span class="amt">${money(r.total)}</span></button>`).join('')}</div>` : ''}
    ${sm.biggest ? `<p class="muted small center">Biggest single purchase: ${esc(txTitle(sm.biggest))}, ${money(sm.biggest.amount)} on ${fmtDate(sm.biggest.date)}</p>` : ''}
  `);
}

// ---------- Backup ----------
async function backupNow() {
  const data = JSON.stringify(await store.exportBackup(state));
  const name = `wallet-backup-${toInputDate(Date.now())}.json`;
  const file = new File([data], name, { type: 'application/json' });
  let shared = false;
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Wallet backup' });
      shared = true;
    }
  } catch (e) {
    if (e.name === 'AbortError') return;
  }
  if (!shared) download(name, data, 'application/json');
  state.settings.lastBackup = Date.now();
  persist(); render();
  toast(shared ? 'Backup shared. Pick Google Drive to keep it safe.' : 'Backup saved to your downloads.');
}

// ---------- Bank statement import ----------
function openImport() {
  let rows = [];
  let accountId = (activeAccounts().find((a) => a.type === 'bank') || activeAccounts()[0])?.id;
  openSheet(`
    <div class="sheet-head"><h2>Import bank statement</h2><button class="x" data-action="close">✕</button></div>
    <p class="muted small">Download a CSV statement from your bank's app or website, then pick it here. The app reads it on this phone, sorts each line into a category, and skips lines you already have.</p>
    <button class="primary big" id="imPick">Choose CSV file</button>
    <input type="file" id="imFile" accept=".csv,text/csv,text/plain" hidden>
    <div id="imBody"></div>
  `, (root) => {
    $('#imPick', root).onclick = () => $('#imFile', root).click();
    const draw = () => {
      const inc = rows.filter((r) => r.include);
      const dupes = rows.filter((r) => r.duplicate).length;
      $('#imBody', root).innerHTML = `
        <p class="label">Into which account?</p>
        <div class="chips">${activeAccounts().map((a) => `<button class="chip ${a.id === accountId ? 'on' : ''}" data-acc="${a.id}">${accIcon(a)} ${esc(a.name)}</button>`).join('')}</div>
        <p class="note">Found ${rows.length} lines${dupes ? `, ${dupes} already in the app` : ''}. Untick any you don't want.</p>
        <div class="list import-list">${rows.slice(0, 300).map((r, i) => `<label class="row imrow ${r.duplicate ? 'dup' : ''}">
          <input type="checkbox" data-i="${i}" ${r.include ? 'checked' : ''}>
          <span class="grow"><b>${r.match ? `${cat(r.match.cat).icon} ${esc(r.match.name)}` : `✨ ${esc(r.name)}`}</b><small>${fmtDate(r.date)} · ${esc(r.desc.slice(0, 48))}${r.duplicate ? ' · already in the app' : ''}</small></span>
          <span class="amt ${r.type === 'expense' ? 'neg' : 'pos'}">${money(r.type === 'expense' ? -r.amount : r.amount, { sign: true })}</span>
        </label>`).join('')}</div>
        <button class="primary big" id="imGo" ${inc.length ? '' : 'disabled'}>Import ${inc.length} entries</button>`;
      $$('[data-acc]', root).forEach((b) => (b.onclick = () => { accountId = b.dataset.acc; draw(); }));
      $$('.imrow input', root).forEach((c) => (c.onchange = () => { rows[+c.dataset.i].include = c.checked; $('#imGo', root).textContent = `Import ${rows.filter((r) => r.include).length} entries`; }));
      $('#imGo', root).onclick = () => {
        let n = 0;
        for (const r of rows.filter((x) => x.include)) {
          let item = r.match?.id ? itemById(r.match.id) : state.items.find((i) => norm(i.name) === norm(r.match?.name || r.name));
          if (!item) {
            item = r.match ? { id: uid(), name: r.match.name, cat: r.match.cat, aliases: [...(r.match.aliases || [])] } : { id: uid(), name: r.name, cat: r.type === 'income' ? 'income' : guessCategory(r.name), aliases: [] };
            state.items.push(item);
          }
          state.txs.push({ id: uid(), type: r.type, amount: r.amount, itemId: item.id, accountId, toAccountId: null, date: r.date, note: r.desc.slice(0, 80), created: Date.now(), importKey: r.key });
          n++;
        }
        count('imported', n);
        persist(); closeSheet(); ui.tab = 'history'; render();
        toast(`Imported ${n} entries. Tap any of them to fix the category.`);
      };
    };
    $('#imFile', root).onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        const table = parseCSV(await f.text());
        if (table.length < 2) throw new Error('empty');
        const det = detectColumns(table);
        if (det.cols.date < 0 || (det.cols.amount < 0 && det.cols.debit < 0)) throw new Error('cols');
        rows = statementRows(state, table, det).sort((a, b) => b.date - a.date);
        if (!rows.length) throw new Error('none');
        draw();
      } catch {
        $('#imBody', root).innerHTML = `<p class="note">I couldn't find dates and amounts in that file. Make sure it's the CSV export of your statement, not a PDF.</p>`;
      }
    };
  });
}

// ---------- Reminders ----------
function dueText(n) {
  if (n < 0) return `Was due ${describeWhen(n)}`;
  if (n === 0) return 'Due today';
  return `Due ${describeWhen(n)}`;
}

function reminderCard(r) {
  const icon = r.kind === 'do' ? (r.a.task.itemId ? cat(itemById(r.a.task.itemId)?.cat).icon : '⏰') : cat(r.c.item.cat).icon;
  const sub = r.kind === 'do' ? describeEvery(r.a.task.every) : `you buy it ${describeEvery(r.c.every)}`;
  return `<div class="remind ${r.daysLeft < 0 ? 'late' : r.daysLeft === 0 ? 'today' : ''}">
    <button class="remind-main" data-action="${r.kind === 'do' ? 'task' : 'item'}" data-id="${r.id}">
      <span class="ico">${icon}</span>
      <span class="grow"><b>${esc(r.kind === 'buy' ? 'Buy ' + r.title.toLowerCase() : r.title)}</b><small>${dueText(r.daysLeft)} · ${sub}</small></span>
    </button>
    <div class="remind-btns">
      ${r.kind === 'do' ? `<button class="primary sm" data-action="taskDone" data-id="${r.id}">Done</button>` : `<button class="primary sm" data-action="bought" data-id="${r.id}">Bought it</button>`}
      <button class="sm" data-action="later" data-kind="${r.kind}" data-id="${r.id}">Later</button>
    </div>
  </div>`;
}

function calendarUrl(title, every, next) {
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (ts) => { const d = new Date(ts); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`; };
  const start = Math.max(startOfDay(next), startOfDay(Date.now()));
  const recur = every % 30 === 0 ? `RRULE:FREQ=MONTHLY;INTERVAL=${every / 30}` : every % 7 === 0 ? `RRULE:FREQ=WEEKLY;INTERVAL=${every / 7}` : `RRULE:FREQ=DAILY;INTERVAL=${every}`;
  const q = new URLSearchParams({ action: 'TEMPLATE', text: title, dates: `${ymd(start)}/${ymd(start + DAY + 3600000)}`, recur, details: `Reminder from Wallet (${describeEvery(every)})` });
  return 'https://calendar.google.com/calendar/render?' + q.toString();
}

function taskRow(a) {
  const t = a.task;
  const st = a.daysLeft < 0 ? 'late' : a.daysLeft <= 1 ? 'soon' : '';
  const item = t.itemId ? itemById(t.itemId) : null;
  const actual = a.actual && Math.abs(a.actual - t.every) >= 1 ? ` · you: ${describeEvery(a.actual).replace('every ', 'every ~')}` : '';
  return `<button class="row" data-action="task" data-id="${t.id}">
    <span class="ico">${item ? cat(item.cat).icon : '⏰'}</span>
    <span class="grow"><b>${esc(t.title)}</b><small>rule: ${describeEvery(t.every)}${actual}</small></span>
    <span class="right"><span class="pill ${st}">${a.daysLeft < 0 ? 'due ' + describeWhen(a.daysLeft) : 'next ' + describeWhen(a.daysLeft)}</span>${a.bagEvery ? `<small>new ${esc(item?.name.toLowerCase() || '')} ${describeEvery(a.bagEvery).replace('every ', 'every ~')}</small>` : ''}</span>
  </button>`;
}

function paydayCard() {
  const pp = payPeriod(state);
  if (!pp) {
    return `<button class="card pay pay-empty" data-action="payday"><b>💸 Until your next paycheck</b><span class="muted small">Tell the app when you get paid and it shows what your regular things will cost before then. It can also spot your salary once you log it twice.</span><span class="link">Set my payday ›</span></button>`;
  }
  const fc = forecastUntil(state, pp.end);
  const left = pp.income != null ? pp.income - fc.total : null;
  const spentSoFar = state.txs.filter((t) => t.type === 'expense' && t.date >= pp.start).reduce((s, t) => s + t.amount, 0);
  const len = Math.max(1, Math.round((pp.end - pp.start) / DAY));
  const gone = Math.min(1, (len - pp.daysLeft) / len);
  return `<section class="card pay">
    <div class="pay-head"><b>💸 Until payday</b><button class="small link" data-action="payday">${fmtDate(pp.end, { weekday: 'short', day: 'numeric', month: 'short' })} · ${describeWhen(pp.daysLeft)}${pp.auto ? ' (from your salary)' : ''} ›</button></div>
    <div class="pay-track"><i style="width:${gone * 100}%"></i></div>
    <div class="pay-nums">
      <div><small>Spent since payday</small><b>${money(spentSoFar)}</b></div>
      <div><small>Regular costs still coming</small><b>${money(fc.total)}</b></div>
      ${pp.income != null ? `<div><small>Paycheck</small><b>${money(pp.income)}</b></div>` : ''}
    </div>
    ${fc.rows.length ? `<div class="pay-rows">${fc.rows.slice(0, 8).map((r) => `<button class="pay-row" data-action="item" data-id="${r.c.item.id}"><span>${cat(r.c.item.cat).icon} ${esc(r.c.item.name)}${r.count > 1 ? ` <em>×${r.count}</em>` : ''}</span><small>${r.count === 1 ? fmtDate(r.firstDate) : 'from ' + fmtDate(r.firstDate)}</small><b>${r.cost ? money(r.cost) : '–'}</b></button>`).join('')}${fc.rows.length > 8 ? `<small class="muted">and ${fc.rows.length - 8} more</small>` : ''}</div>` : '<p class="muted small">Nothing regular is due before payday.</p>'}
    ${left != null ? `<p class="pay-left">After regular costs, about <b class="${left - spentSoFar < 0 ? 'neg' : ''}">${money(pp.income - spentSoFar - fc.total)}</b> of this paycheck is left for everything else.</p>` : ''}
  </section>`;
}

// ---------- Cycles ----------
function cycleRow(c) {
  const st = { overdue: 'late', soon: 'soon', ok: '' }[c.status] || '';
  const when = c.daysLeft < 0 ? `due ${describeWhen(c.daysLeft)}` : `next ${describeWhen(c.daysLeft)}`;
  return `<button class="row" data-action="item" data-id="${c.item.id}">
    <span class="ico ${catTone(c.item.cat)}">${cat(c.item.cat).icon}</span>
    <span class="grow"><b>${esc(c.item.name)}</b><small>${describeEvery(c.every)}${c.manual ? ' · set by you' : c.fromTask ? ' · from your rule' : c.confidence ? ` · ${{ high: 'sure', medium: 'fairly sure', low: 'rough guess' }[c.confidence]}` : ''}</small></span>
    <span class="right"><span class="pill ${st}">${when}</span>${c.perMonth ? `<small>≈ ${money(c.perMonth)}/mo</small>` : ''}</span>
  </button>`;
}

function cyclesView() {
  const all = allCycles(state);
  const active = all.filter((c) => c.every).sort((a, b) => a.daysLeft - b.daysLeft);
  const learning = all.filter((c) => c.status === 'learning');
  const irregular = all.filter((c) => c.status === 'irregular' && !c.every);
  const monthly = active.reduce((s, c) => s + (c.perMonth || 0), 0);
  const tasks = state.tasks.filter((t) => t.active !== false).map((t) => analyseTask(state, t)).sort((a, b) => a.daysLeft - b.daysLeft);
  return `
    <section class="hero small">
      <small>Your regular things cost about</small>
      <div class="big-num">${money(monthly)}<span class="unit"> / month</span></div>
      <small>${active.length} rhythm${active.length === 1 ? '' : 's'} found</small>
    </section>
    ${paydayCard()}
    <h2>Your rules</h2>
    ${tasks.length ? `<div class="list">${tasks.map(taskRow).join('')}</div>` : ''}
    <button class="quick" data-action="newRule"><span>➕</span> Add a rule <i>e.g. change cat sand every 8 days</i></button>
    <h2>Habits & cycles</h2>
    ${active.length ? `<div class="list">${active.map(cycleRow).join('')}</div>` : emptyState('cycle', 'No rhythms yet', 'When you buy the same thing 3 times, the app works out how often it happens.', state.txs.length ? '' : '<div class="empty-btns"><button class="sm" data-action="demo">Try sample data</button></div>')}
    ${learning.length ? `<h2>Learning</h2><p class="muted small">Bought twice. One more time and the app will know the rhythm.</p><div class="list">${learning.map((c) => `<button class="row" data-action="item" data-id="${c.item.id}"><span class="ico ${catTone(c.item.cat)}">${cat(c.item.cat).icon}</span><span class="grow"><b>${esc(c.item.name)}</b><small>last ${dayLabel(c.last).toLowerCase()}</small></span></button>`).join('')}</div>` : ''}
    ${irregular.length ? `<h2>No clear rhythm</h2><div class="list">${irregular.map((c) => `<button class="row" data-action="item" data-id="${c.item.id}"><span class="ico ${catTone(c.item.cat)}">${cat(c.item.cat).icon}</span><span class="grow"><b>${esc(c.item.name)}</b><small>${c.visits} times · on and off</small></span><span class="amt">${money(c.total)}</span></button>`).join('')}</div>` : ''}
  `;
}

// ---------- Insights ----------
function insightsView() {
  const now = new Date();
  const m = ui.month ?? { y: now.getFullYear(), m: now.getMonth() };
  ui.month = m;
  const from = new Date(m.y, m.m, 1).getTime();
  const to = new Date(m.y, m.m + 1, 1).getTime();
  const pFrom = new Date(m.y, m.m - 1, 1).getTime();
  const inMonth = state.txs.filter((t) => t.date >= from && t.date < to);
  const exp = inMonth.filter((t) => t.type === 'expense');
  const spent = exp.reduce((s, t) => s + t.amount, 0);
  const income = inMonth.filter((t) => t.type === 'income').reduce((s, t) => s + t.amount, 0);
  const isNowM = m.y === now.getFullYear() && m.m === now.getMonth();
  const pTo = isNowM ? Math.min(from, pFrom + (Date.now() - from)) : from; // same days of last month
  const prev = state.txs.filter((t) => t.type === 'expense' && t.date >= pFrom && t.date < pTo).reduce((s, t) => s + t.amount, 0);
  const byCat = {};
  const byItem = {};
  const byAcc = {};
  for (const t of exp) {
    const it = itemById(t.itemId);
    const c = it?.cat || 'other';
    byCat[c] = (byCat[c] || 0) + t.amount;
    byItem[t.itemId] = (byItem[t.itemId] || 0) + t.amount;
    byAcc[t.accountId] = (byAcc[t.accountId] || 0) + t.amount;
  }
  const cats = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
  const max = cats[0]?.[1] || 1;
  const items = Object.entries(byItem).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const isNow = m.y === now.getFullYear() && m.m === now.getMonth();
  const daysIn = isNow ? now.getDate() : new Date(m.y, m.m + 1, 0).getDate();
  const diff = prev ? ((spent - prev) / prev) * 100 : null;
  return `
    <div class="month-nav"><button data-action="month" data-d="-1">‹</button><b>${new Date(m.y, m.m, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</b><button data-action="month" data-d="1" ${isNow ? 'disabled' : ''}>›</button></div>
    <div class="stats">
      <div class="stat"><small>Spent</small><b>${money(spent)}</b>${diff != null ? `<small class="${diff > 0 ? 'neg' : 'pos'}">${diff > 0 ? '▲' : '▼'} ${Math.abs(diff).toFixed(0)}% vs ${isNowM ? 'same days last month' : 'last month'}</small>` : ''}</div>
      <div class="stat"><small>Came in</small><b>${money(income)}</b><small>per day spent ${money(spent / Math.max(1, daysIn))}</small></div>
    </div>
    <div class="insight-actions">
      <button class="card cta" data-action="summary" data-y="${m.y}" data-m="${m.m}"><span class="big-emoji">🗓️</span><b>Month in review</b><small>tips and changes</small></button>
      <button class="card cta" data-action="budgets"><span class="big-emoji">🎯</span><b>Budgets</b><small>${Object.keys(state.settings.budgets || {}).length ? Object.keys(state.settings.budgets).length + ' set' : 'set limits'}</small></button>
    </div>
    ${exp.length ? `<h2>Day by day</h2>${dayChart(exp, m, isNow ? now.getDate() : null)}` : ''}
    <h2>Where it went</h2>
    ${cats.length ? `<div class="card">${cats.map(([c, v]) => `<div class="bar"><span>${cat(c).icon} ${cat(c).name}</span><b>${money(v)}</b><i style="width:${(v / max) * 100}%"></i></div>`).join('')}</div>` : emptyState('chart', 'No spending this month', 'Once you add expenses, this shows where the money went.')}
    ${items.length ? `<h2>Top things</h2><div class="list">${items.map(([id, v]) => { const it = itemById(id); return `<button class="row" data-action="item" data-id="${id}"><span class="ico ${catTone(it?.cat)}">${cat(it?.cat).icon}</span><span class="grow"><b>${esc(it?.name || '?')}</b><small>${((n) => n === 1 ? 'once' : n + ' times')(exp.filter((t) => t.itemId === id).length)}</small></span><span class="amt">${money(v)}</span></button>`; }).join('')}</div>` : ''}
    ${(() => { const pa = priceAlerts(state).filter((p) => p.change > 0).slice(0, 5); return pa.length ? `<h2>Prices going up</h2><div class="list">${pa.map((p) => `<button class="row" data-action="item" data-id="${p.item.id}"><span class="ico ${catTone(p.item.cat)}">${cat(p.item.cat).icon}</span><span class="grow"><b>${esc(p.item.name)}</b><small>was ${money(p.was)}, now ${money(p.now)}</small></span><span class="pill late">+${Math.round(p.change * 100)}%</span></button>`).join('')}</div>` : ''; })()}
    ${(() => { const mc = monthlyCosts(state).slice(0, 8); return mc.length ? `<h2>What things really cost</h2><div class="list">${mc.map((r) => `<button class="row" data-action="item" data-id="${r.item.id}"><span class="ico ${catTone(r.item.cat)}">${cat(r.item.cat).icon}</span><span class="grow"><b>${esc(r.item.name)}</b><small>${money(r.perYear)} a year</small></span><span class="right"><b class="amt">${money(r.perMonth)}</b><small>a month</small></span></button>`).join('')}</div>` : ''; })()}
    ${Object.keys(byAcc).length ? `<h2>Paid with</h2><div class="card">${Object.entries(byAcc).map(([id, v]) => `<div class="kv"><span>${accIcon(accById(id))} ${esc(accById(id)?.name || '?')}</span><b>${money(v)}</b></div>`).join('')}</div>` : ''}
  `;
}

// Spending per day for the month, with a dashed line for the daily average.
function dayChart(exp, m, today) {
  const days = new Date(m.y, m.m + 1, 0).getDate();
  const per = new Array(days).fill(0);
  for (const t of exp) per[new Date(t.date).getDate() - 1] += t.amount;
  const max = Math.max(...per) || 1;
  const upto = today || days;
  const avg = per.slice(0, upto).reduce((a, b) => a + b, 0) / upto;
  const W = 300, H = 92, gap = 2, bw = (W - gap * (days - 1)) / days;
  const y = (v) => H - Math.max(v > 0 ? 3 : 0, (v / max) * (H - 6));
  const bars = per.map((v, i) => {
    const cls = today && i + 1 === today ? 'today' : today && i + 1 > today ? 'future' : '';
    return `<rect class="${cls}" x="${(i * (bw + gap)).toFixed(2)}" y="${y(v).toFixed(1)}" width="${bw.toFixed(2)}" height="${(H - y(v)).toFixed(1)}" rx="${Math.min(3, bw / 2).toFixed(1)}"><title>${fmtDate(new Date(m.y, m.m, i + 1).getTime())}: ${money(v)}</title></rect>`;
  }).join('');
  const busiest = per.indexOf(Math.max(...per));
  return `<div class="card daychart">
    <div class="daychart-top"><small>Each day</small><small>about <b>${money(avg)}</b> a day</small></div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Spending per day. Busiest day: ${fmtDate(new Date(m.y, m.m, busiest + 1).getTime())}, ${money(per[busiest])}. Average ${money(avg)} a day.">${bars}<line x1="0" x2="${W}" y1="${y(avg).toFixed(1)}" y2="${y(avg).toFixed(1)}" class="avg"/></svg>
    <div class="daychart-axis"><small>1</small><small>${Math.ceil(days / 2)}</small><small>${days}</small></div>
  </div>`;
}

// ---------- Sheets ----------
function openSheet(html, onMount) {
  const wrap = $('#sheetWrap');
  if (!wrap.classList.contains('open')) ui.lastFocus = document.activeElement;
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="grab" aria-hidden="true"></div>${html}`;
  const h = $('.sheet-head h2', sheet);
  if (h) h.id = 'sheetTitle';
  $$('.x', sheet).forEach((x) => x.setAttribute('aria-label', 'Close'));
  sheet.scrollTop = 0;
  sheet.style.transform = '';
  wrap.classList.add('open');
  wrap.removeAttribute('aria-hidden');
  $$('#view, header.top, .tabs, .fab').forEach((el) => el.setAttribute('inert', ''));
  document.body.classList.add('noscroll');
  onMount && onMount(sheet);
  // Move keyboard focus into the sheet (unless something inside already took it).
  if (!sheet.contains(document.activeElement)) { sheet.setAttribute('tabindex', '-1'); sheet.focus({ preventScroll: true }); }
}
function closeSheet() {
  const wrap = $('#sheetWrap');
  if (!wrap) return;
  const wasOpen = wrap.classList.contains('open');
  wrap.classList.remove('open');
  wrap.setAttribute('aria-hidden', 'true');
  $$('#view, header.top, .tabs, .fab').forEach((el) => el.removeAttribute('inert'));
  document.body.classList.remove('noscroll');
  ui.sheet = null;
  if (wasOpen && ui.lastFocus?.isConnected) ui.lastFocus.focus({ preventScroll: true });
  ui.lastFocus = null;
}

// Pull a sheet down to close it, like a native app.
function sheetGestures() {
  const sheet = $('#sheet');
  let y0 = null, dy = 0, t0 = 0, dragging = false;
  sheet.addEventListener('touchstart', (e) => {
    const fromTop = e.target.closest('.grab, .sheet-head');
    if (!fromTop && sheet.scrollTop > 0) { y0 = null; return; }
    if (e.target.closest('input, select, textarea, .chips.scroll')) { y0 = null; return; }
    y0 = e.touches[0].clientY; dy = 0; t0 = Date.now(); dragging = false;
  }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (y0 == null) return;
    dy = e.touches[0].clientY - y0;
    if (!dragging && dy > 8 && sheet.scrollTop <= 0) { dragging = true; sheet.classList.add('dragging'); }
    if (dragging) {
      if (e.cancelable) e.preventDefault();
      sheet.style.transform = `translateY(${Math.max(0, dy)}px)`;
    }
  }, { passive: false });
  const end = () => {
    if (!dragging) { y0 = null; return; }
    sheet.classList.remove('dragging');
    const fast = dy / Math.max(1, Date.now() - t0) > 0.6;
    if (dy > 120 || (fast && dy > 40)) closeSheet();
    sheet.style.transform = '';
    y0 = null; dragging = false;
  };
  sheet.addEventListener('touchend', end);
  sheet.addEventListener('touchcancel', end);
}

// Escape closes the open sheet.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#sheetWrap.open') && !$('.dialog-wrap')) closeSheet();
});

// ----- Add / edit entry -----
function openEntry(tx = null, preset = {}) {
  const d = {
    id: tx?.id || null,
    type: tx?.type || preset.type || 'expense',
    text: tx ? (tx.type === 'transfer' ? tx.note || '' : itemById(tx.itemId)?.name || '') : preset.text || '',
    amount: tx?.amount ?? preset.amount ?? null,
    amountTouched: !!tx,
    accountId: tx?.accountId || null,
    toAccountId: tx?.toAccountId || null,
    accountTouched: !!tx,
    date: tx?.date || preset.date || Date.now(),
    pick: tx?.itemId ? { ...itemById(tx.itemId), source: 'mine' } : null,
    pickTouched: !!tx?.itemId,
    newCat: null,
    note: tx?.note || '',
    sugs: [],
  };
  if (!d.accountId) d.accountId = (activeAccounts().find((a) => a.type === 'cash') || activeAccounts()[0])?.id;
  if (!d.toAccountId) d.toAccountId = activeAccounts().find((a) => a.id !== d.accountId)?.id;

  openSheet(`
    <div class="sheet-head"><h2>${tx ? 'Edit' : 'Add'}</h2><button class="x" data-action="close">✕</button></div>
    <div class="seg" id="seg" role="group" aria-label="Kind of entry">${['expense', 'income', 'transfer'].map((t) => `<button data-t="${t}">${{ expense: 'Spent', income: 'Got', transfer: 'Move' }[t]}</button>`).join('')}</div>
    <div class="entry">
      <input id="entry" autocomplete="off" autocapitalize="off" enterkeyhint="done" aria-label="What and how much" placeholder="What and how much?  e.g. sand 12" value="${esc(d.text)}">
      <button class="cam" data-action="scan" title="Scan a receipt" aria-label="Scan a receipt">📷</button>
    </div>
    <div id="scanPick" class="scan-pick" hidden><button class="chip" id="scanCam">📸 Take a photo</button><button class="chip" id="scanPic">🖼️ Choose a picture</button></div>
    <div id="scanMsg" class="muted small" role="status" aria-live="polite"></div>
    <div id="sugs" class="chips"></div>
    <div id="newCat"></div>
    <div class="amount-row"><span id="cur" aria-hidden="true"></span><input id="amount" inputmode="decimal" aria-label="Amount" aria-describedby="calc" placeholder="0.00" value="${d.amount ?? ''}"><output id="calc" class="calc"></output></div>
    <div id="accs"></div>
    <div class="chips" id="dates">
      <button class="chip" data-day="0">Today</button><button class="chip" data-day="1">Yesterday</button>
      <label class="chip date-chip">📅 <input type="date" id="date" aria-label="Pick a date" max="${toInputDate(Date.now())}"></label>
    </div>
    <input id="note" class="note-in" aria-label="Note" placeholder="Note (optional)" value="${esc(tx?.type !== 'transfer' ? d.note : '')}">
    <button class="primary big" id="save">Save</button>
    ${tx ? '<button class="danger-link" id="del">Delete this entry</button>' : ''}
    <input type="file" id="camIn" accept="image/*" capture="environment" hidden>
    <input type="file" id="picIn" accept="image/*" hidden>
  `, (root) => {
    const entry = $('#entry', root);
    const amount = $('#amount', root);
    $('#cur', root).textContent = money(0).replace(/[\d.,\s]/g, '').replace('−', '') || state.settings.currency;

    const renderSeg = () => $$('#seg button', root).forEach((b) => b.classList.toggle('on', b.dataset.t === d.type));
    const renderDates = () => {
      const days = Math.round((startOfDay(Date.now()) - startOfDay(d.date)) / DAY);
      $$('#dates [data-day]', root).forEach((b) => b.classList.toggle('on', +b.dataset.day === days));
      $('.date-chip', root).classList.toggle('on', days > 1);
      $('#date', root).value = toInputDate(d.date);
    };
    const renderAccs = () => {
      const accs = activeAccounts();
      const chip = (a, key) => `<button class="chip ${d[key] === a.id ? 'on' : ''}" data-acc="${a.id}" data-key="${key}">${accIcon(a)} ${esc(a.name)}</button>`;
      $('#accs', root).innerHTML = d.type === 'transfer'
        ? `<p class="label">From</p><div class="chips">${accs.map((a) => chip(a, 'accountId')).join('')}</div><p class="label">To</p><div class="chips">${accs.map((a) => chip(a, 'toAccountId')).join('')}</div>`
        : `<p class="label">${d.type === 'income' ? 'Into' : 'Paid with'}</p><div class="chips">${accs.map((a) => chip(a, 'accountId')).join('')}</div>`;
      $$('#accs [data-acc]', root).forEach((b) => (b.onclick = () => { d[b.dataset.key] = b.dataset.acc; d.accountTouched = true; renderAccs(); }));
    };
    const renderSugs = () => {
      if (d.type === 'transfer') { $('#sugs', root).innerHTML = ''; $('#newCat', root).innerHTML = ''; entry.placeholder = 'Amount and a note, e.g. 50 ATM'; return; }
      entry.placeholder = d.type === 'income' ? 'What came in?  e.g. salary 1200' : 'What and how much?  e.g. sand 12';
      const parsed = parseEntry(state, entry.value);
      d.sugs = suggest(state, parsed.text, { type: d.type });
      if (!d.pickTouched) d.pick = parsed.text && d.sugs[0] && d.sugs[0].score >= 50 ? d.sugs[0] : null;
      const pickKey = (s) => s && (s.id || 'b:' + s.name);
      let list = d.sugs;
      if (d.pick && !list.some((s) => pickKey(s) === pickKey(d.pick))) list = [d.pick, ...list].slice(0, 4);
      const showNew = parsed.text && !list.some((s) => norm(s.name) === norm(parsed.text));
      $('#sugs', root).innerHTML = list.map((s, i) => `<button class="chip ${pickKey(d.pick) === pickKey(s) ? 'on' : ''}" data-sug="${i}">${cat(s.cat).icon} ${esc(s.name)}</button>`).join('')
        + (showNew ? `<button class="chip ${!d.pick ? 'on' : ''}" data-sug="new">✨ New: ${esc(cap(parsed.text))}</button>` : '');
      $$('#sugs [data-sug]', root).forEach((b) => (b.onclick = () => {
        d.pickTouched = true;
        d.pick = b.dataset.sug === 'new' ? null : list[+b.dataset.sug];
        if (d.pick?.id && !d.accountTouched) { const ua = usualAccount(state, d.pick.id); if (ua) { d.accountId = ua; renderAccs(); } }
        renderSugs();
      }));
      if (!d.pick && parsed.text) {
        const guess = d.newCat || guessCategory(parsed.text) || 'other';
        $('#newCat', root).innerHTML = `<p class="label">Something new. What kind?</p><div class="chips scroll">${Object.entries(CATEGORIES).filter(([k]) => (d.type === 'income') === (k === 'income') || k === 'other').map(([k, c]) => `<button class="chip ${guess === k ? 'on' : ''}" data-cat="${k}">${c.icon} ${c.name}</button>`).join('')}</div>`;
        d.newCat = guess;
        $$('#newCat [data-cat]', root).forEach((b) => (b.onclick = () => { d.newCat = b.dataset.cat; d.newCatTouched = true; renderSugs(); }));
      } else $('#newCat', root).innerHTML = '';
      if (d.pick?.id && !d.accountTouched) { const ua = usualAccount(state, d.pick.id); if (ua && ua !== d.accountId) { d.accountId = ua; renderAccs(); } }
    };

    entry.addEventListener('input', () => {
      const p = parseEntry(state, entry.value);
      if (p.amount != null && !d.amountTouched) amount.value = p.amount;
      if (p.amount == null && !d.amountTouched) amount.value = '';
      if (p.accountId) { d.accountId = p.accountId; d.accountTouched = true; renderAccs(); }
      if (p.type === 'income' && d.type !== 'income') { d.type = 'income'; renderSeg(); renderAccs(); }
      d.pickTouched = false;
      if (!d.newCatTouched) d.newCat = null;
      renderSugs();
    });
    entry.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#save', root).click(); } });
    // Little sums in the amount box: "12+3.50" shows "= 15.50".
    const showCalc = () => {
      const v = amount.value;
      const out = $('#calc', root);
      out.textContent = /[+\-*/×x÷]/.test(v.replace(/^-/, '')) && Number.isFinite(evalAmount(v)) ? '= ' + money(evalAmount(v)) : '';
    };
    amount.addEventListener('input', () => { d.amountTouched = amount.value !== ''; showCalc(); });
    amount.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#save', root).click(); } });
    $$('#seg button', root).forEach((b) => (b.onclick = () => { d.type = b.dataset.t; d.pickTouched = false; renderSeg(); renderAccs(); renderSugs(); }));
    $$('#dates [data-day]', root).forEach((b) => (b.onclick = () => { d.date = Date.now() - +b.dataset.day * DAY; renderDates(); }));
    $('#date', root).onchange = (e) => { if (e.target.value) { d.date = fromInputDate(e.target.value); renderDates(); } };

    // Receipt
    const handleFile = async (file) => {
      if (!file) return;
      const msg = $('#scanMsg', root);
      try {
        const { scanReceipt } = await import('./receipt.js');
        $('.entry', root).classList.add('scanning');
        count('scans');
        const r = await scanReceipt(file, (m) => (msg.textContent = m), { lang: state.settings.receiptLang });
        if (r.total != null) count('scansFound');
        const name = r.merchant ? r.merchant.toLowerCase() : '';
        entry.value = [name, r.total != null ? r.total.toFixed(2) : ''].filter(Boolean).join(' ');
        if (r.date) { d.date = r.date; renderDates(); }
        d.amountTouched = false;
        entry.dispatchEvent(new Event('input'));
        msg.textContent = r.total != null ? 'Found it. Check the amount and what it was, then save.' : "Couldn't find the total. Type it in please, or try a photo in brighter light with the receipt flat.";
        if (r.total != null) buzz(15);
      } catch (err) {
        msg.textContent = err.message || 'Scanning failed.';
      } finally {
        $('.entry', root)?.classList.remove('scanning');
      }
    };
    $('#scanCam', root).onclick = () => { $('#scanPick', root).hidden = true; $('#camIn', root).click(); };
    $('#scanPic', root).onclick = () => { $('#scanPick', root).hidden = true; $('#picIn', root).click(); };
    $('#camIn', root).onchange = (e) => handleFile(e.target.files[0]);
    $('#picIn', root).onchange = (e) => handleFile(e.target.files[0]);

    $('#save', root).onclick = () => saveEntry(d, entry.value, amount.value, $('#note', root).value);
    $('#del', root) && ($('#del', root).onclick = () => {
      // Delete straight away, with a few seconds to undo.
      const gone = state.txs.find((t) => t.id === d.id);
      state.txs = state.txs.filter((t) => t.id !== d.id);
      persist(); closeSheet(); render();
      toast('Entry deleted', { label: 'Undo', run: () => { if (gone && !state.txs.some((t) => t.id === gone.id)) { state.txs = [...state.txs, gone]; persist(); render(); } } });
    });

    renderSeg(); renderAccs(); renderDates();
    if (d.text) entry.dispatchEvent(new Event('input'));
    if (tx) { d.pickTouched = !!tx.itemId; d.pick = tx.itemId ? { ...itemById(tx.itemId), source: 'mine' } : null; amount.value = tx.amount; d.amountTouched = true; d.accountId = tx.accountId; renderAccs(); }
    showCalc();
    renderSugs();
    if (!tx) setTimeout(() => entry.focus(), 250);
  });
}

function saveEntry(d, rawText, rawAmount, note) {
  const parsed = parseEntry(state, rawText);
  const amount = evalAmount(rawAmount);
  if (!(amount > 0)) return toast('How much was it? Add an amount.');
  if (!d.accountId) return toast('Pick an account.');
  let itemId = null;
  if (d.type === 'transfer') {
    if (d.accountId === d.toAccountId) return toast('Pick two different accounts.');
  } else {
    const text = parsed.text;
    let item = null;
    if (d.pick?.id) item = itemById(d.pick.id);
    else if (d.pick) {
      item = state.items.find((i) => norm(i.name) === norm(d.pick.name));
      if (!item) { item = { id: uid(), name: d.pick.name, cat: d.pick.cat, aliases: [...(d.pick.aliases || [])] }; state.items.push(item); }
    } else {
      if (!text) return toast('What was it? Type a word, like "coffee".');
      item = state.items.find((i) => norm(i.name) === norm(text));
      if (!item) { item = { id: uid(), name: cap(text), cat: d.newCat || (d.type === 'income' ? 'income' : 'other'), aliases: [] }; state.items.push(item); }
    }
    // Learn: remember that this word means this item.
    const nt = norm(text);
    if (nt.length >= 2 && nt !== norm(item.name) && !item.aliases.map(norm).includes(nt)) item.aliases.push(nt);
    itemId = item.id;
    delete item.snoozeUntil;
    state.cycles.forEach((cy) => { if (cy.itemId === item.id) cy.snoozeUntil = 0; });
  }
  const tx = {
    id: d.id || uid(),
    type: d.type,
    amount: Math.round(amount * 100) / 100,
    itemId,
    accountId: d.accountId,
    toAccountId: d.type === 'transfer' ? d.toAccountId : null,
    date: d.date,
    note: d.type === 'transfer' ? (note || parsed.text || '') : note || '',
    created: d.id ? state.txs.find((t) => t.id === d.id)?.created || Date.now() : Date.now(),
  };
  if (d.id) state.txs = state.txs.map((t) => (t.id === d.id ? tx : t));
  else { state.txs.push(tx); count('added'); }
  buzz(12);
  persist();
  closeSheet();
  render();
  if (itemId) {
    const c = analyseItem(state, itemById(itemId));
    if (c.every && c.visits >= 3) toast(`Saved. You buy <b>${esc(c.item.name)}</b> ${describeEvery(c.every)}.`);
    else if (c.visits >= 2 && c.status !== 'irregular') {
      const gap = Math.round((startOfDay(tx.date) - (c.first ?? tx.date)) / DAY);
      toast(gap > 0 ? `Saved. Last <b>${esc(c.item.name)}</b> was ${gap} day${gap === 1 ? '' : 's'} before. Learning the rhythm…` : `Saved <b>${esc(c.item.name)}</b> ${money(tx.amount)}`);
    } else toast(`Saved <b>${esc(txTitle(tx))}</b> ${money(tx.amount)}`);
  } else toast('Saved');
}

// ----- Item detail -----
function openItem(id) {
  const item = itemById(id);
  if (!item) return;
  const c = analyseItem(state, item);
  const txs = state.txs.filter((t) => t.itemId === id).sort((a, b) => b.date - a.date);
  const every = c.manual?.every || c.detected || 30;
  const unit = every % 30 === 0 ? 30 : every % 7 === 0 ? 7 : 1;
  openSheet(`
    <div class="sheet-head"><h2>${cat(item.cat).icon} ${esc(item.name)}</h2><button class="x" data-action="close">✕</button></div>
    ${c.every ? `<div class="rhythm ${c.status}">
        <div><small>Rhythm</small><b>${describeEvery(c.every)}</b></div>
        <div><small>Next time</small><b>${describeWhen(c.daysLeft)}</b><small>${fmtDate(c.next, { weekday: 'short', day: 'numeric', month: 'short' })}</small></div>
        <div><small>Costs you</small><b>${c.perMonth ? money(c.perMonth) : '–'}</b><small>a month</small></div>
      </div>` : `<div class="note">${c.status === 'irregular' ? "You buy this on and off, so there's no clear rhythm yet." : c.visits >= 2 ? 'One more purchase and the app will know the rhythm.' : 'Buy it a few times and the app will learn how often.'}</div>`}
    ${(() => { const p = priceTrend(state, id); if (p.history.length < 2) return ''; const vals = p.history.slice(-12).map((t) => t.amount); return `<div class="card price"><div class="price-top"><span><small>Price</small><b>${money(vals[vals.length - 1])}</b></span>${p.change != null && Math.abs(p.change) >= 0.03 ? `<span class="pill ${p.change > 0 ? 'late' : 'on'}">${p.change > 0 ? '+' : '−'}${Math.abs(Math.round(p.change * 100))}% since ${fmtDate(p.since, { month: 'short', year: '2-digit' })}</span>` : '<span class="pill">steady</span>'}</div>${spark(vals)}</div>`; })()}
    <div class="stats three">
      <div class="stat"><small>Times</small><b>${c.visits}</b></div>
      <div class="stat"><small>Average</small><b>${c.avg ? money(c.avg) : '–'}</b></div>
      <div class="stat"><small>Total</small><b>${money(c.total)}</b></div>
    </div>
    <h3>${c.manual ? 'Your cycle' : 'Set the cycle yourself'}</h3>
    <div class="card form">
      <div class="inline-form">Every <input id="cyN" inputmode="numeric" value="${Math.round(every / unit)}"> <select id="cyU"><option value="1" ${unit === 1 ? 'selected' : ''}>days</option><option value="7" ${unit === 7 ? 'selected' : ''}>weeks</option><option value="30" ${unit === 30 ? 'selected' : ''}>months</option></select></div>
      <div class="inline-form">Usually costs <input id="cyA" inputmode="decimal" placeholder="${c.avg ? c.avg.toFixed(2) : '0'}" value="${c.manual?.amount ?? ''}"></div>
      <div class="row-btns"><button class="primary" id="cySave">${c.manual ? 'Update' : 'Save cycle'}</button>${c.manual ? '<button id="cyDel">Let the app decide</button>' : ''}</div>
    </div>
    ${c.every ? `<a class="cal-link" href="${calendarUrl('Buy ' + item.name.toLowerCase(), Math.round(c.every), c.next)}" target="_blank" rel="noopener">📅 Add to Google Calendar <small>repeats ${describeEvery(c.every)}</small></a>` : ''}
    <h3>Details</h3>
    <div class="card form">
      <label>Remind me when it's due<select id="itRemind"><option value="auto" ${item.remind == null ? 'selected' : ''}>Automatic (${remindsFor({ ...c, item: { ...item, remind: undefined } }) ? 'on' : 'off'} for this one)</option><option value="on" ${item.remind === true ? 'selected' : ''}>Always</option><option value="off" ${item.remind === false ? 'selected' : ''}>Never</option></select></label>
      <label>Name<input id="itName" value="${esc(item.name)}"></label>
      <label>Category<select id="itCat">${Object.entries(CATEGORIES).map(([k, v]) => `<option value="${k}" ${k === item.cat ? 'selected' : ''}>${v.icon} ${v.name}</option>`).join('')}</select></label>
      ${item.aliases.length ? `<p class="label">Words that mean this</p><div class="chips">${item.aliases.map((a, i) => `<button class="chip" data-alias="${i}">${esc(a)} ✕</button>`).join('')}</div>` : ''}
    </div>
    ${txs.length ? `<h3>History</h3><div class="list">${txs.map((t, i) => {
      const next = txs[i + 1];
      const gap = next ? Math.round((startOfDay(t.date) - startOfDay(next.date)) / DAY) : null;
      return `<button class="row" data-action="editTx" data-id="${t.id}"><span class="grow"><b>${dayLabel(t.date)}</b><small>${gap == null ? 'first time' : gap === 0 ? 'same day as the one before' : gap === 1 ? '1 day after the one before' : `${gap} days after the one before`}</small></span><span class="amt">${money(t.amount)}</span></button>`;
    }).join('')}</div>` : ''}
    <button class="danger-link" id="itDel">Delete “${esc(item.name)}”${txs.length ? ' and its ' + txs.length + ' entries' : ''}</button>
  `, (root) => {
    $('#cySave', root).onclick = () => {
      const n = parseInt($('#cyN', root).value, 10);
      if (!(n > 0)) return toast('How often? Enter a number.');
      const days = n * +$('#cyU', root).value;
      const amt = parseFloat(($('#cyA', root).value || '').replace(',', '.'));
      let cy = state.cycles.find((x) => x.itemId === id);
      if (!cy) { cy = { id: uid(), itemId: id, start: Date.now() }; state.cycles.push(cy); }
      Object.assign(cy, { every: days, amount: amt > 0 ? amt : null, active: true });
      persist(); render(); openItem(id); toast('Cycle saved');
    };
    $('#cyDel', root) && ($('#cyDel', root).onclick = () => { state.cycles = state.cycles.filter((x) => x.itemId !== id); persist(); render(); openItem(id); });
    $('#itRemind', root).onchange = (e) => { const v = e.target.value; if (v === 'auto') delete item.remind; else item.remind = v === 'on'; persist(); render(); };
    $('#itName', root).onchange = (e) => { const v = e.target.value.trim(); if (v) { item.name = v; persist(); render(); } };
    $('#itCat', root).onchange = (e) => { item.cat = e.target.value; persist(); render(); openItem(id); };
    $$('[data-alias]', root).forEach((b) => (b.onclick = () => { item.aliases.splice(+b.dataset.alias, 1); persist(); openItem(id); }));
    $('#itDel', root).onclick = async () => {
      if (!(await ask(`Delete ${item.name}${txs.length ? ' and all ' + txs.length + ' of its entries' : ''}?`, { ok: 'Delete', danger: true }))) return;
      state.items = state.items.filter((i) => i.id !== id);
      state.txs = state.txs.filter((t) => t.itemId !== id);
      state.cycles = state.cycles.filter((x) => x.itemId !== id);
      persist(); closeSheet(); render();
    };
  });
}

// ----- New cycle (manual) -----
function openNewCycle() {
  let pick = null;
  openSheet(`
    <div class="sheet-head"><h2>New rule</h2><button class="x" data-action="close">✕</button></div>
    <div class="seg"><button data-action="newRule">Do something</button><button class="on">Buy or pay</button></div>
    <p class="muted small">For things you pay regularly, like rent, a subscription or the barber. The app reminds you when it's coming up.</p>
    <div class="entry"><input id="cyText" autocomplete="off" placeholder="What is it?  e.g. rent"></div>
    <div id="cySugs" class="chips"></div>
    <div class="card form">
      <div class="inline-form">Every <input id="cyN" inputmode="numeric" value="1"> <select id="cyU"><option value="1">days</option><option value="7">weeks</option><option value="30" selected>months</option></select></div>
      <div class="inline-form">Costs about <input id="cyA" inputmode="decimal" placeholder="0"></div>
      <label>Next one is on<input type="date" id="cyStart" value="${toInputDate(Date.now() + 30 * DAY)}"></label>
      <p class="label">Remind me</p>${remindChips(0)}
    </div>
    <button class="primary big" id="cySave">Save cycle</button>
  `, (root) => {
    const input = $('#cyText', root);
    const draw = () => {
      const sugs = suggest(state, input.value, { limit: 4 });
      if (!input.value.trim()) { $('#cySugs', root).innerHTML = ''; pick = null; return; }
      if (!pick || !sugs.includes(pick)) pick = sugs[0]?.score >= 50 ? sugs[0] : null;
      $('#cySugs', root).innerHTML = sugs.map((s, i) => `<button class="chip ${pick === s ? 'on' : ''}" data-i="${i}">${cat(s.cat).icon} ${esc(s.name)}</button>`).join('')
        + `<button class="chip ${!pick ? 'on' : ''}" data-i="new">✨ ${esc(cap(input.value.trim()))}</button>`;
      $$('#cySugs [data-i]', root).forEach((b) => (b.onclick = () => { pick = b.dataset.i === 'new' ? null : sugs[+b.dataset.i]; $$('#cySugs .chip', root).forEach((x) => x.classList.toggle('on', x === b)); }));
    };
    input.oninput = () => { pick = null; draw(); };
    wireRemindChips(root);
    $('#cySave', root).onclick = () => {
      const text = input.value.trim();
      if (!text) return toast('What is it? Type a name.');
      const n = parseInt($('#cyN', root).value, 10);
      if (!(n > 0)) return toast('How often? Enter a number.');
      let item = pick?.id ? itemById(pick.id) : state.items.find((i) => norm(i.name) === norm(pick?.name || text));
      if (!item) {
        item = pick ? { id: uid(), name: pick.name, cat: pick.cat, aliases: [...(pick.aliases || [])] } : { id: uid(), name: cap(text), cat: guessCategory(text), aliases: [] };
        state.items.push(item);
      }
      const amt = parseFloat(($('#cyA', root).value || '').replace(',', '.'));
      const start = $('#cyStart', root).value ? fromInputDate($('#cyStart', root).value) : Date.now();
      state.cycles = state.cycles.filter((x) => x.itemId !== item.id);
      state.cycles.push({ id: uid(), itemId: item.id, every: n * +$('#cyU', root).value, amount: amt > 0 ? amt : null, start, active: true, remindBefore: +($('#remindChips .on', root)?.dataset.rb || 0) });
      persist(); closeSheet(); ui.tab = 'cycles'; render(); toast(`Cycle saved for <b>${esc(item.name)}</b>`);
    };
    setTimeout(() => input.focus(), 250);
  });
}


// ----- Rules for things you do -----
function remindChips(sel) {
  return `<div class="chips" id="remindChips">${[[0, 'On the day'], [1, '1 day before'], [2, '2 days before']].map(([v, n]) => `<button class="chip ${+sel === v ? 'on' : ''}" data-rb="${v}">${n}</button>`).join('')}</div>`;
}
function wireRemindChips(root) {
  $$('#remindChips .chip', root).forEach((b) => (b.onclick = () => $$('#remindChips .chip', root).forEach((x) => x.classList.toggle('on', x === b))));
}
function unitOf(days) { return days % 30 === 0 ? 30 : days % 7 === 0 ? 7 : 1; }

function openRule(id = null) {
  const t = id ? state.tasks.find((x) => x.id === id) : null;
  let link = t?.itemId ? { ...itemById(t.itemId), source: 'mine' } : null;
  let linkTouched = !!t;
  const every = t?.every || 8;
  const unit = unitOf(every);
  openSheet(`
    <div class="sheet-head"><h2>${t ? 'Edit rule' : 'New rule'}</h2><button class="x" data-action="close">✕</button></div>
    ${t ? '' : '<div class="seg"><button class="on">Do something</button><button data-action="newCycle">Buy or pay</button></div>'}
    <p class="muted small">A reminder for something you do regularly. Link it to what it uses up, and the app works out how often you need to buy more.</p>
    <div class="entry"><input id="ruTitle" autocomplete="off" placeholder="e.g. Change cat sand" value="${esc(t?.title || '')}"></div>
    <div class="card form">
      <div class="inline-form">Every <input id="ruN" inputmode="numeric" value="${Math.round(every / unit)}"> <select id="ruU"><option value="1" ${unit === 1 ? 'selected' : ''}>days</option><option value="7" ${unit === 7 ? 'selected' : ''}>weeks</option><option value="30" ${unit === 30 ? 'selected' : ''}>months</option></select></div>
      ${t ? '' : `<label>Next time is on<input type="date" id="ruStart" value="${toInputDate(Date.now() + 8 * DAY)}"></label>`}
      <p class="label">Remind me</p>${remindChips(t?.remindBefore || 0)}
    </div>
    <h3>Uses up something you buy?</h3>
    <div id="ruLink" class="chips"></div>
    <div id="ruPer" class="card form"></div>
    <button class="primary big" id="ruSave">${t ? 'Save' : 'Add rule'}</button>
    ${t ? '<button class="danger-link" id="ruDel">Delete this rule</button>' : ''}
  `, (root) => {
    const title = $('#ruTitle', root);
    wireRemindChips(root);
    const drawPer = () => {
      $('#ruPer', root).hidden = !link;
      if (!link) return;
      const a = t ? analyseTask(state, { ...t, perItem: 0, itemId: link.id }) : null;
      $('#ruPer', root).innerHTML = `<div class="inline-form">Each ${esc(link.name.toLowerCase())} you buy lasts <input id="ruPerN" inputmode="decimal" value="${t?.perItem || ''}" placeholder="${a?.perBag ? a.perBag : '?'}"> times</div>
        <p class="muted small">${a?.perBagLearned ? `From your history it lasts about ${a.perBag} times.` : 'Leave it empty and the app will learn it from when you buy it.'}</p>`;
    };
    const drawLink = () => {
      const sugs = suggest(state, title.value.replace(/^(change|clean|refill|replace|buy|pay|do)\s+/i, ''), { limit: 3 }).filter((x) => x.cat !== 'income');
      // Only link on its own to things you have actually bought; otherwise let you choose.
      const bought = new Set(state.txs.map((x) => x.itemId));
      if (!linkTouched) link = sugs[0] && sugs[0].score >= 50 && sugs[0].id && bought.has(sugs[0].id) ? sugs[0] : null;
      const key = (x) => x && (x.id || 'b:' + x.name);
      let list = sugs;
      if (link && !list.some((x) => key(x) === key(link))) list = [link, ...list].slice(0, 3);
      $('#ruLink', root).innerHTML = list.map((x, i) => `<button class="chip ${key(link) === key(x) ? 'on' : ''}" data-i="${i}">${cat(x.cat).icon} ${esc(x.name)}</button>`).join('') + `<button class="chip ${!link ? 'on' : ''}" data-i="none">No</button>`;
      $$('#ruLink [data-i]', root).forEach((b) => (b.onclick = () => { linkTouched = true; link = b.dataset.i === 'none' ? null : list[+b.dataset.i]; drawLink(); }));
      drawPer();
    };
    title.oninput = () => { if (!t) linkTouched = false; drawLink(); };
    drawLink();
    $('#ruSave', root).onclick = () => {
      const name = title.value.trim();
      if (!name) return toast('What is the rule? e.g. "Change cat sand"');
      const n = parseInt($('#ruN', root).value, 10);
      if (!(n > 0)) return toast('How often? Enter a number.');
      let itemId = null;
      if (link) {
        let item = link.id ? itemById(link.id) : state.items.find((i) => norm(i.name) === norm(link.name));
        if (!item) { item = { id: uid(), name: link.name, cat: link.cat, aliases: [...(link.aliases || [])] }; state.items.push(item); }
        itemId = item.id;
      }
      const per = parseFloat(($('#ruPerN', root)?.value || '').replace(',', '.'));
      const data = { title: cap(name), every: n * +$('#ruU', root).value, itemId, perItem: per > 0 ? per : null, remindBefore: +($('#remindChips .on', root)?.dataset.rb || 0), active: true };
      if (t) Object.assign(t, data);
      else state.tasks.push({ id: uid(), log: [], start: $('#ruStart', root).value ? fromInputDate($('#ruStart', root).value) : Date.now(), ...data });
      persist(); closeSheet(); ui.tab = 'cycles'; render(); toast(t ? 'Rule saved' : `Rule added. I'll remind you ${describeEvery(data.every)}.`);
    };
    $('#ruDel', root) && ($('#ruDel', root).onclick = async () => {
      if (!(await ask(`Delete the rule "${t.title}"?`, { ok: 'Delete', danger: true }))) return;
      state.tasks = state.tasks.filter((x) => x.id !== t.id);
      persist(); closeSheet(); render();
    });
    if (!t) setTimeout(() => title.focus(), 250);
  });
}

function openTask(id) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  const a = analyseTask(state, t);
  const item = t.itemId ? itemById(t.itemId) : null;
  const ic = item ? analyseItem(state, item) : null;
  const log = [...(t.log || [])].sort((x, y) => y - x);
  const price = ic ? ic.manual?.amount || ic.avg : 0;
  openSheet(`
    <div class="sheet-head"><h2>${esc(t.title)}</h2><button class="x" data-action="close">✕</button></div>
    <div class="rhythm ${a.status}">
      <div><small>Your rule</small><b>${describeEvery(t.every)}</b></div>
      <div><small>You actually</small><b>${a.actual ? describeEvery(a.actual) : '–'}</b><small>${a.actual ? '' : 'after 3 times'}</small></div>
      <div><small>Next time</small><b>${describeWhen(a.daysLeft)}</b><small>${fmtDate(a.next, { weekday: 'short', day: 'numeric', month: 'short' })}</small></div>
    </div>
    <div class="row-btns spaced"><button class="primary" id="tkDone">✓ Done today</button><label class="chip date-chip">Done another day <input type="date" id="tkPast" max="${toInputDate(Date.now())}"></label></div>
    ${item ? `<h3>${cat(item.cat).icon} ${esc(item.name)}</h3><div class="card">
      ${a.perBag ? `<p class="tight">Each ${esc(item.name.toLowerCase())} you buy lasts about <b>${a.perBag} times</b> ${a.perBagLearned ? '(learned from your history)' : '(you set this)'}.</p>
        <p class="tight">At ${describeEvery(t.every)}, you need a new one <b>${describeEvery(a.bagEvery).replace('every ', 'about every ')}</b>${price ? `, about <b>${money((price * 30.44) / a.bagEvery)}</b> a month` : ''}.</p>
        ${ic?.next ? `<p class="tight">Next purchase: <b>${describeWhen(ic.daysLeft)}</b> (${fmtDate(ic.next)}).</p>` : ''}`
      : `<p class="tight muted">Keep marking it done and logging when you buy ${esc(item.name.toLowerCase())}. After a couple of purchases the app knows how long one lasts.</p>`}
    </div>` : ''}
    <a class="cal-link" href="${calendarUrl(t.title, t.every, a.next)}" target="_blank" rel="noopener">📅 Add to Google Calendar <small>repeats ${describeEvery(t.every)}, for a reminder that always goes off</small></a>
    ${log.length ? `<h3>Done</h3><div class="list">${log.slice(0, 30).map((d, i) => { const prev = log[i + 1]; const gap = prev ? Math.round((startOfDay(d) - startOfDay(prev)) / DAY) : null; return `<div class="row"><span class="grow"><b>${dayLabel(d)}</b><small>${gap == null ? 'first time' : gap === 1 ? '1 day after the one before' : `${gap} days after the one before`}</small></span><button class="x" data-log="${d}" aria-label="Remove">✕</button></div>`; }).join('')}</div>` : ''}
    <button class="link" id="tkEdit">Edit rule</button>
  `, (root) => {
    $('#tkDone', root).onclick = () => { markDone(t, Date.now()); openTask(id); };
    $('#tkPast', root).onchange = (e) => { if (e.target.value) { markDone(t, fromInputDate(e.target.value)); openTask(id); } };
    $$('[data-log]', root).forEach((b) => (b.onclick = () => { t.log = t.log.filter((x) => x !== +b.dataset.log); persist(); render(); openTask(id); }));
    $('#tkEdit', root).onclick = () => openRule(id);
  });
}

function markDone(t, when) {
  t.log ||= [];
  t.log.push(when);
  t.snoozeUntil = 0;
  persist(); render();
  const a = analyseTask(state, t);
  toast(`Done. Next time ${describeWhen(a.daysLeft)} (${fmtDate(a.next)}).`);
}

function snooze(kind, id) {
  const until = startOfDay(Date.now()) + DAY;
  if (kind === 'do') { const t = state.tasks.find((x) => x.id === id); if (t) t.snoozeUntil = until; }
  else {
    const cy = state.cycles.find((c) => c.itemId === id && c.active !== false);
    if (cy) cy.snoozeUntil = until; else { const it = itemById(id); if (it) it.snoozeUntil = until; }
  }
  persist(); render(); toast("OK, I'll remind you tomorrow.");
}

// ----- Payday -----
function openPayday() {
  const p = state.settings.payday || { mode: 'auto' };
  const auto = payPeriod({ ...state, settings: { ...state.settings, payday: { mode: 'auto' } } });
  let mode = p.mode;
  openSheet(`
    <div class="sheet-head"><h2>Payday</h2><button class="x" data-action="close">✕</button></div>
    <p class="muted small">The app uses this to show what's due before your next paycheck.</p>
    <div class="seg" id="pdSeg"><button data-m="auto">Spot it</button><button data-m="monthly">Monthly</button><button data-m="every">Every few weeks</button></div>
    <div class="card form" id="pdBody"></div>
    <button class="primary big" id="pdSave">Save</button>
  `, (root) => {
    const draw = () => {
      $$('#pdSeg button', root).forEach((b) => b.classList.toggle('on', b.dataset.m === mode));
      $('#pdBody', root).innerHTML = mode === 'auto'
        ? `<p class="tight">${auto ? `Found it: your ${esc(auto.salaryItem?.name.toLowerCase() || 'income')} comes ${auto.rule.mode === 'monthly' ? `around day ${auto.rule.day} of each month` : describeEvery(auto.rule.days)}. Next one ${describeWhen(auto.daysLeft)}.` : "Log your salary when it comes in (tap ＋, then Got). After two paychecks the app knows your payday."}</p>`
        : mode === 'monthly'
          ? `<div class="inline-form">On day <input id="pdDay" inputmode="numeric" value="${p.day || auto?.rule.day || 1}"> of each month</div>`
          : `<div class="inline-form">Every <input id="pdDays" inputmode="numeric" value="${(p.days || 14) / 7}"> weeks</div><label>Last payday was<input type="date" id="pdStart" value="${toInputDate(p.start || Date.now())}" max="${toInputDate(Date.now())}"></label>`;
    };
    $$('#pdSeg button', root).forEach((b) => (b.onclick = () => { mode = b.dataset.m; draw(); }));
    draw();
    $('#pdSave', root).onclick = () => {
      if (mode === 'monthly') {
        const day = parseInt($('#pdDay', root).value, 10);
        if (!(day >= 1 && day <= 31)) return toast('Enter a day between 1 and 31.');
        state.settings.payday = { mode, day };
      } else if (mode === 'every') {
        const w = parseInt($('#pdDays', root).value, 10);
        if (!(w > 0)) return toast('How many weeks?');
        state.settings.payday = { mode, days: w * 7, start: fromInputDate($('#pdStart', root).value) };
      } else state.settings.payday = { mode: 'auto' };
      persist(); closeSheet(); render(); toast('Payday saved');
    };
  });
}

// ----- Notifications -----
function withTimeout(promise, ms) { return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]); }

async function enableNotifications() {
  if (isIOS() && !isInstalled()) return toast('On iPhone, add Wallet to your Home Screen first (Share ⬆︎ → Add to Home Screen), then turn notifications on from there.');
  if (!('Notification' in window) || !('serviceWorker' in navigator)) return toast("This browser can't show notifications. Use “Add to Google Calendar” on a rule instead.");
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return toast('Notifications are blocked. Allow them for this app in Chrome, then try again.');
  state.settings.notify = true;
  persist();
  let periodic = false;
  try {
    const reg = await withTimeout(navigator.serviceWorker.ready, 3000);
    if ('periodicSync' in reg) { await reg.periodicSync.register('wallet-reminders', { minInterval: 12 * 3600 * 1000 }); periodic = true; }
    reg.active?.postMessage('check-reminders');
  } catch {}
  openSettings();
  toast(periodic ? 'Notifications on. Your phone checks for due reminders about once a day.' : isIOS() ? 'Notifications on. iPhones only let Wallet check when you open it, so also add your rules to Google Calendar for nudges while it is closed.' : 'Notifications on. Install the app on your phone so it can notify you while closed.');
}

async function disableNotifications() {
  state.settings.notify = false;
  persist();
  await store.putDigest(null);
  try { const reg = await withTimeout(navigator.serviceWorker.ready, 2000); await reg.periodicSync?.unregister('wallet-reminders'); } catch {}
  openSettings();
  toast('Notifications off');
}

// ----- Accounts -----
function openAccount(id) {
  const a = id ? accById(id) : { id: null, name: '', type: 'card', start: 0 };
  const bal = id ? balances()[id] : 0;
  let type = a.type;
  openSheet(`
    <div class="sheet-head"><h2>${id ? esc(a.name) : 'New account'}</h2><button class="x" data-action="close">✕</button></div>
    <div class="seg" id="aType">${Object.entries(ACC_TYPES).map(([k, v]) => `<button data-t="${k}">${v.icon} ${v.name}</button>`).join('')}</div>
    <div class="card form">
      <label>Name<input id="aName" value="${esc(a.name)}" placeholder="e.g. Visa, Wallet, Savings"></label>
      <label>Balance right now<input id="aBal" inputmode="decimal" value="${Math.round(bal * 100) / 100}"></label>
    </div>
    <button class="primary big" id="aSave">Save</button>
    ${id ? `<button class="link" id="aHist">See its entries</button><button class="danger-link" id="aArch">Hide this account</button>` : ''}
  `, (root) => {
    const seg = () => $$('#aType button', root).forEach((b) => b.classList.toggle('on', b.dataset.t === type));
    $$('#aType button', root).forEach((b) => (b.onclick = () => { type = b.dataset.t; seg(); }));
    seg();
    $('#aSave', root).onclick = () => {
      const name = $('#aName', root).value.trim() || ACC_TYPES[type].name;
      const want = parseFloat(($('#aBal', root).value || '0').replace(',', '.')) || 0;
      if (id) {
        a.name = name; a.type = type;
        a.start = (a.start || 0) + (want - bal); // keep history, shift the starting point
      } else state.accounts.push({ id: uid(), name, type, start: want });
      persist(); closeSheet(); render(); toast('Account saved');
    };
    if (id) {
      $('#aHist', root).onclick = () => { ui.accFilter = id; ui.tab = 'history'; closeSheet(); render(); };
      $('#aArch', root).onclick = async () => {
        if (activeAccounts().length <= 1) return toast('You need at least one account.');
        if (!(await ask(`Hide ${a.name}? Its past entries stay in your history.`, { ok: 'Hide' }))) return;
        a.archived = true; persist(); closeSheet(); render();
      };
    }
  });
}

// ----- Look, install and usage -----
function setTheme(theme) {
  state.settings.theme = theme;
  persist();
  try { localStorage.setItem('wallet-theme', theme); } catch {}
  const apply = () => window.applyTheme?.(theme);
  if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.startViewTransition(apply);
  else apply();
}

const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function installRow() {
  if (isInstalled()) return '';
  if (ui.installEvt) return `<button class="row" id="sInstall"><span class="ico">📲</span><span class="grow"><b>Install the app</b><small>Opens full screen from your home screen and works offline</small></span></button>`;
  if (isIOS()) return `<div class="row static"><span class="ico">📲</span><span class="grow"><b>Add to Home Screen</b><small>In Safari, tap the Share button <span aria-hidden="true">⬆︎</span>, then “Add to Home Screen”. Wallet then opens full screen like an app.</small></span></div>`;
  return '';
}

async function installApp() {
  const evt = ui.installEvt;
  if (!evt) return;
  ui.installEvt = null;
  evt.prompt();
  const { outcome } = await evt.userChoice.catch(() => ({}));
  if (outcome === 'accepted') { count('installs'); persist(); toast('Installed. Find Wallet on your home screen.'); }
  render();
  if ($('#sheetWrap.open') && $('#sInstall')) openSettings();
}

function usageText() {
  const u = state.usage || {};
  const n = (k) => u[k] || 0;
  const parts = [`Opened ${n('opens')} time${n('opens') === 1 ? '' : 's'}`, `${n('added')} entries typed`];
  if (n('repeats')) parts.push(`${n('repeats')} one-tap repeats`);
  if (n('scans')) parts.push(`${n('scans')} receipts scanned, ${n('scansFound')} read`);
  if (n('imported')) parts.push(`${n('imported')} imported from the bank`);
  return `${parts.join(' · ')}. Counted since ${fmtDate(u.since || Date.now(), { day: 'numeric', month: 'short', year: 'numeric' })}, only on this device.`;
}

// A one-time card on the home screen that explains how to install on iPhone, or offers
// the install button on Android.
function installCard() {
  if (isInstalled() || state.settings.installHidden || state.txs.length < 3) return '';
  if (ui.installEvt) return `<div class="card nudge"><span class="grow"><b>Put Wallet on your home screen</b><small>It opens full screen, works offline and can remind you when things are due.</small></span><div class="remind-btns"><button class="primary sm" data-action="install">Install</button><button class="sm" data-action="installHide">Not now</button></div></div>`;
  if (isIOS()) return `<div class="card nudge"><span class="grow"><b>Add Wallet to your Home Screen</b><small>Tap the Share button <span aria-hidden="true">⬆︎</span> at the bottom of Safari, then “Add to Home Screen”. It then opens full screen, like an app.</small></span><div class="remind-btns"><button class="sm" data-action="installHide">Got it</button></div></div>`;
  return '';
}

// ----- Settings -----
function openSettings() {
  const hasDemo = state.txs.some((t) => t.demo);
  openSheet(`
    <div class="sheet-head"><h2>Settings</h2><button class="x" data-action="close">✕</button></div>
    <h3>Accounts</h3>
    <div class="list">${activeAccounts().map((a) => `<button class="row" data-action="editAccount" data-id="${a.id}"><span class="ico">${accIcon(a)}</span><span class="grow"><b>${esc(a.name)}</b><small>${ACC_TYPES[a.type]?.name}</small></span><span class="amt">${money(balances()[a.id])}</span></button>`).join('')}
      <button class="row" data-action="newAccount"><span class="ico">➕</span><span class="grow"><b>Add account</b><small>another card, savings, …</small></span></button></div>
    <h3>General</h3>
    <div class="card form">
      <label>Currency<select id="sCur">${CURRENCIES.map((c) => `<option ${c === state.settings.currency ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
      <label>Look<select id="sTheme">${[['system', 'Same as my phone'], ['light', 'Light'], ['dark', 'Dark']].map(([v, n]) => `<option value="${v}" ${state.settings.theme === v ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <label>Receipt language<select id="sRcpt">${[['sqi', 'Albanian and English'], ['hun', 'Hungarian and English']].map(([v, n]) => `<option value="${v}" ${state.settings.receiptLang === v ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <label>Lock the app when I leave it for<select id="sLock">${[[0, 'right away'], [1, '1 minute'], [5, '5 minutes'], [15, '15 minutes']].map(([v, n]) => `<option value="${v}" ${+state.settings.autoLockMin === v ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    </div>
    <h3>Reminders</h3>
    <div class="list">
      <button class="row" id="sPay"><span class="ico">💸</span><span class="grow"><b>Payday</b><small>${(() => { const pp = payPeriod(state); return pp ? `next ${fmtDate(pp.end)}${pp.auto ? ' (spotted from your salary)' : ''}` : 'not set yet'; })()}</small></span></button>
      <button class="row" id="sNotify"><span class="ico">🔔</span><span class="grow"><b>Phone notifications</b><small>${state.settings.notify ? 'On. Reminder names and dates are kept readable on this phone so it can notify you while the app is locked.' : 'Off. Turn on to get a daily nudge when something is due.'}</small></span><span class="pill ${state.settings.notify ? 'on' : ''}">${state.settings.notify ? 'On' : 'Off'}</span></button>
    </div>
    <h3>Money</h3>
    <div class="list">
      <button class="row" data-action="budgets"><span class="ico">🎯</span><span class="grow"><b>Budgets</b><small>${Object.keys(state.settings.budgets || {}).length ? Object.keys(state.settings.budgets).length + ' categories with a limit' : 'Set a monthly limit per category'}</small></span></button>
      <button class="row" data-action="import"><span class="ico">🏦</span><span class="grow"><b>Import bank statement</b><small>A CSV file from your bank</small></span></button>
    </div>
    <h3>Security & backup</h3>
    <div class="list">
      <button class="row" id="sPin"><span class="ico">🔑</span><span class="grow"><b>Change PIN</b></span></button>
      <button class="row" id="sBackup"><span class="ico">💾</span><span class="grow"><b>Back up now</b><small>${state.settings.lastBackup ? 'Last backup ' + dayLabel(state.settings.lastBackup).toLowerCase() + '. ' : ''}Encrypted, only your PIN opens it. Send it to Google Drive.</small></span></button>
      <button class="row" id="sRestore"><span class="ico">📂</span><span class="grow"><b>Restore a backup</b><small>Replaces what is on this device</small></span></button>
      <button class="row" id="sCsv"><span class="ico">📄</span><span class="grow"><b>Export to spreadsheet</b><small>CSV file, not encrypted</small></span></button>
    </div>
    <h3>Try it out</h3>
    <div class="list">
      ${hasDemo ? `<button class="row" id="sDemoOff"><span class="ico">🧹</span><span class="grow"><b>Remove sample data</b></span></button>` : `<button class="row" data-action="demo"><span class="ico">🧪</span><span class="grow"><b>Add sample data</b><small>5 months of made-up entries, to see cycles</small></span></button>`}
    </div>
    <h3>App</h3>
    <div class="list">
      ${installRow()}
      <div class="row static"><span class="ico">📊</span><span class="grow"><b>Your usage</b><small>${usageText()}</small></span></div>
    </div>
    <button class="danger-link" id="sWipe">Erase everything on this device</button>
    <p class="muted small center">Wallet · your data never leaves this device<br>v${APP_VERSION}</p>
    <input type="file" id="restoreIn" accept=".json,application/json" hidden>
  `, (root) => {
    $('#sPay', root).onclick = openPayday;
    $('#sNotify', root).onclick = () => (state.settings.notify ? disableNotifications() : enableNotifications());
    $('#sCur', root).onchange = (e) => {
      state.settings.currency = e.target.value;
      if (e.target.value === 'HUF') state.settings.receiptLang = 'hun';
      if (e.target.value === 'ALL') state.settings.receiptLang = 'sqi';
      persist(); render(); openSettings();
    };
    $('#sLock', root).onchange = (e) => { state.settings.autoLockMin = +e.target.value; persist(); };
    $('#sTheme', root).onchange = (e) => { setTheme(e.target.value); };
    $('#sRcpt', root).onchange = (e) => { state.settings.receiptLang = e.target.value; persist(); toast('Receipts will be read in ' + (e.target.value === 'hun' ? 'Hungarian' : 'Albanian') + ' and English'); };
    $('#sInstall', root) && ($('#sInstall', root).onclick = installApp);
    $('#sPin', root).onclick = () => {
      closeSheet();
      const keep = state;
      choosePin(async (pin) => { await store.changePin(keep, pin); state = keep; startApp(); toast('PIN changed'); }, 'Choose a new PIN');
    };
    $('#sBackup', root).onclick = backupNow;
    $('#sRestore', root).onclick = () => $('#restoreIn', root).click();
    $('#restoreIn', root).onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      const text = await f.text();
      const pin = await ask('Enter the PIN that was used when this backup was made.', { ok: 'Open backup', input: '6-digit PIN' });
      if (!pin) return;
      try {
        const restored = migrate(await store.readBackup(text, pin));
        if (!(await ask(`Restore ${restored.txs.length} entries? What is on this device now will be replaced.`, { ok: 'Restore', danger: true }))) return;
        state = restored; persist(); closeSheet(); render(); toast('Backup restored. Your PIN stays the same.');
      } catch (err) {
        toast(err.message?.includes('Wallet') ? err.message : 'Wrong PIN or damaged file.');
      }
    };
    $('#sCsv', root).onclick = () => {
      const rows = [['date', 'type', 'item', 'category', 'amount', 'account', 'to account', 'note']];
      for (const t of [...state.txs].sort((a, b) => a.date - b.date)) {
        const it = itemById(t.itemId);
        rows.push([toInputDate(t.date), t.type, it?.name || '', it ? cat(it.cat).name : '', t.amount, accById(t.accountId)?.name || '', accById(t.toAccountId)?.name || '', t.note || '']);
      }
      download(`wallet-${toInputDate(Date.now())}.csv`, rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n'), 'text/csv');
    };
    $('#sDemoOff', root) && ($('#sDemoOff', root).onclick = () => {
      state.txs = state.txs.filter((t) => !t.demo);
      state.tasks = state.tasks.filter((t) => !t.demo);
      const used = new Set(state.txs.map((t) => t.itemId));
      state.items = state.items.filter((i) => !i.demo || used.has(i.id));
      persist(); closeSheet(); render(); toast('Sample data removed');
    });
    $('#sWipe', root).onclick = async () => {
      if (!(await ask('Erase all your entries, accounts and settings on this device? This cannot be undone.', { ok: 'Erase everything', danger: true }))) return;
      await store.wipe(); state = null; closeSheet(); showOnboarding();
    };
  });
}

function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ----- Sample data -----
function addDemo() {
  const now = Date.now();
  const acc = (t) => (state.accounts.find((a) => a.type === t && !a.archived) || activeAccounts()[0]).id;
  const mk = (name, catId, aliases = []) => {
    let it = state.items.find((i) => norm(i.name) === norm(name));
    if (!it) { it = { id: uid(), name, cat: catId, aliases, demo: true }; state.items.push(it); }
    return it.id;
  };
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const series = (name, catId, every, jitter, price, accType, aliases, rise = 0) => {
    const id = mk(name, catId, aliases);
    let t = now - 150 * DAY + rnd() * every * DAY;
    while (t < now - DAY) {
      const grow = 1 + rise * ((t - (now - 150 * DAY)) / (150 * DAY));
      state.txs.push({ id: uid(), type: catId === 'income' ? 'income' : 'expense', amount: Math.round(price * grow * (0.97 + rnd() * 0.06) * 100) / 100, itemId: id, accountId: acc(accType), date: Math.round(t), note: '', created: Math.round(t), demo: true });
      t += (every + (rnd() * 2 - 1) * jitter) * DAY;
    }
  };
  series('Cat sand', 'pets', 21, 3, 11, 'card', ['sand', 'litter'], 0.25);
  series('Cat food', 'pets', 10, 2, 18, 'card', []);
  series('Barber', 'care', 35, 5, 15, 'cash', ['haircut']);
  series('Groceries', 'groceries', 4, 2, 38, 'card', []);
  series('Coffee', 'coffee', 1.5, 1, 1.6, 'cash', []);
  series('Fuel', 'transport', 11, 3, 55, 'card', []);
  series('Rent', 'home', 30.4, 0.5, 450, 'bank', []);
  series('Salary', 'income', 30.4, 0.5, 1500, 'bank', []);
  series('Pizza', 'eating', 9, 7, 14, 'cash', []);
  // Move money around like a real month: bank tops up the card and cash.
  const move = (every, amount, toType) => {
    for (let t = now - 150 * DAY + 2 * DAY; t < now; t += every * DAY) {
      state.txs.push({ id: uid(), type: 'transfer', amount, itemId: null, accountId: acc('bank'), toAccountId: acc(toType), date: Math.round(t), note: toType === 'cash' ? 'ATM' : 'Top up', created: Math.round(t), demo: true });
    }
  };
  move(30.4, 480, 'card');
  const sandId = state.items.find((i) => i.name === 'Cat sand')?.id;
  if (sandId && !state.tasks.some((t) => t.itemId === sandId)) {
    const log = [];
    for (let t = now - 150 * DAY + 3 * DAY; t < now - 2 * DAY; t += (7 + Math.round(rnd() * 2)) * DAY) log.push(Math.round(t));
    state.tasks.push({ id: uid(), title: 'Change cat sand', every: 8, itemId: sandId, perItem: null, remindBefore: 0, active: true, start: now, log, demo: true });
  }
  move(7, 45, 'cash');
  state.settings.budgets = { ...(state.settings.budgets || {}), groceries: 220, eating: 60, coffee: 40 };
  persist(); closeSheet(); render(); toast('Sample data added. Open <b>Cycles</b> to see what it found.');
}

// ---------- Global actions ----------
const actions = {
  add: () => openEntry(),
  close: closeSheet,
  editTx: (el) => openEntry(state.txs.find((t) => t.id === el.dataset.id)),
  item: (el) => openItem(el.dataset.id),
  newCycle: openNewCycle,
  newRule: () => openRule(),
  repeat: (el) => repeatPurchase(el.dataset.id),
  budgets: openBudgets,
  summary: (el) => openSummary(+el.dataset.y, +el.dataset.m),
  backup: backupNow,
  install: installApp,
  installHide: () => { state.settings.installHidden = true; persist(); render(); },
  backupLater: () => { state.settings.backupNudgeUntil = Date.now() + 7 * DAY; persist(); render(); },
  import: openImport,
  task: (el) => openTask(el.dataset.id),
  taskDone: (el) => { const t = state.tasks.find((x) => x.id === el.dataset.id); if (t) markDone(t, Date.now()); },
  bought: (el) => {
    const c = analyseItem(state, itemById(el.dataset.id));
    openEntry(null, { text: c.item.name, amount: c.manual?.amount || (c.avg ? Math.round(c.avg * 100) / 100 : null) });
  },
  later: (el) => snooze(el.dataset.kind, el.dataset.id),
  payday: openPayday,
  tab: (el) => goTab(el.dataset.tab),
  editAccount: (el) => openAccount(el.dataset.id),
  newAccount: () => openAccount(null),
  settings: openSettings,
  lock: lockApp,
  demo: addDemo,
  scan: () => { const p = $('#scanPick'); p.hidden = !p.hidden; },
  accFilter: (el) => { ui.accFilter = el.dataset.id || null; render(); },
  month: (el) => {
    const d = +el.dataset.d;
    const m = new Date(ui.month.y, ui.month.m + d, 1);
    ui.month = { y: m.getFullYear(), m: m.getMonth() };
    render();
  },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || !state) return;
  const fn = actions[el.dataset.action];
  if (fn) { e.preventDefault(); fn(el); }
});

async function lockApp() {
  if (!state) return;
  await store.flush();
  store.lock();
  state = null;
  closeSheet();
  showLock();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { ui.hiddenAt = Date.now(); store.flush(); return; }
  if (state && ui.hiddenAt && Date.now() - ui.hiddenAt >= (state.settings.autoLockMin || 0) * 60000) lockApp();
});
window.addEventListener('pagehide', () => store.flush());

// Android/desktop Chrome offers installing; keep the offer for our own button.
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); ui.installEvt = e; if (state && ui.tab === 'home' && !$('#sheetWrap.open')) render(); });
window.addEventListener('appinstalled', () => { ui.installEvt = null; if (state) render(); });

// ---------- Boot ----------
(async function boot() {
  try {
    const a = new URLSearchParams(location.search).get('action');
    if (a === 'add' || a === 'scan') { ui.launch = a; history.replaceState(null, '', location.pathname); }
  } catch {}
  if (!window.crypto?.subtle || !window.indexedDB) {
    $('#app').innerHTML = '<div class="onboard"><h1>Not supported</h1><p>This browser cannot keep your data safe. Please open the app over https in Chrome.</p></div>';
    return;
  }
  if (await store.hasVault()) showLock();
  else showOnboarding();
  if ('serviceWorker' in navigator && window.isSecureContext) {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      // Look for a new version when the app comes back to the front.
      document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    }).catch(() => {});
    // A new version was installed in the background: offer to switch now.
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || ui.reloading) return;
      const reload = async () => { ui.reloading = true; await store.flush(); location.reload(); };
      if (!state) reload();
      else toast('A new version of Wallet is ready.', { label: 'Reload', run: reload });
    });
  }
})();
