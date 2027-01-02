import * as store from './store.js';
import { CATEGORIES, shownName } from './dictionary.js';
import {
  norm, suggest, parseEntry, usualAccount, analyseItem, allCycles, describeEvery, describeWhen,
  guessCategory, startOfDay, analyseTask, payPeriod, forecastUntil, dueReminders, notificationDigest, remindsFor,
} from './brain.js';
import { tr, trn, getLang, setLang, LANGS, formatDate } from './i18n.js';
import { initKuponUI, scanKupons, openKupon, kuponOf, openKuponImport, fuelItem } from './kupon-ui.js';
import { openKuponCamera } from './camera.js';
import { isFuelName } from './fuel.js';
import { initFuelUI, mountFuelBox, newFuel, cleanFuel, carCard, openCar } from './fuel-ui.js';
import { readQty, parseQtyText, qtyText, unitPrice, baseName } from './amounts.js';
import { initPricesUI, pricesCard, openPrices, openProduct } from './prices-ui.js';
import { initBillsUI, billsCard, billActions } from './bills-ui.js';
import { billItemIds, billsUntil, freeToSpend, unpaidBills } from './bills.js';
import { budgetStatus, priceTrend, priceAlerts, monthlyCosts, monthSummary, monthMoney, parseCSV, detectColumns, statementRows } from './extras.js';

const DAY = 86400000;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const APP_VERSION = '0.8.4';
// PIN lock. It is a setting on each device: on by default in the live app, off by default in
// the test app (window.WALLET_TEST, set in theme.js). Without a PIN the data is still encrypted,
// with a random key kept on the device, so the app can open by itself.
let USE_PIN = !window.WALLET_TEST;
// Which lock: 'pin' (6 digits) or 'pattern' (connect at least 4 of 9 dots). A pattern is kept as
// the secret "pattern:" + the dot numbers 1-9 in order (top left is 1, bottom right is 9).
let LOCK_KIND = 'pin';
const lockWord = (k = LOCK_KIND) => (k === 'pattern' ? tr('pattern') : tr('PIN'));
const ACC_TYPES = { cash: { en: 'Cash', icon: '💵' }, card: { en: 'Card', icon: '💳' }, bank: { en: 'Bank', icon: '🏦' }, savings: { en: 'Savings', icon: '🐷' } };
for (const v of Object.values(ACC_TYPES)) Object.defineProperty(v, 'name', { get() { return tr(v.en); } });
const CURRENCIES = ['EUR', 'USD', 'GBP', 'ALL', 'CHF', 'PLN', 'RON', 'HUF', 'CZK', 'SEK', 'NOK', 'DKK', 'TRY', 'RSD', 'MKD', 'BGN', 'CAD', 'AUD', 'INR', 'JPY'];

let state = null;
const ui = { tab: 'home', search: '', accFilter: null, month: null, histMonth: null, sheet: null, failed: 0, waitUntil: 0, hiddenAt: 0, lastFocus: null, installEvt: null, counted: false };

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
const fmtDate = (ts, opts = { day: 'numeric', month: 'short' }) => formatDate(ts, opts);
const monthName = (y, m, opts = { month: 'long', year: 'numeric' }) => cap(formatDate(new Date(y, m, 1).getTime(), opts));
// A month name inside a sentence: Albanian writes month names in small letters ("në shkurt").
const monthWord = (y, m) => (getLang() === 'sq' ? formatDate(new Date(y, m, 1).getTime(), { month: 'long' }) : monthName(y, m, { month: 'long' }));
const dayLabel = (ts) => {
  const d = Math.round((startOfDay(Date.now()) - startOfDay(ts)) / DAY);
  if (d === 0) return tr('Today');
  if (d === 1) return tr('Yesterday');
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
// The name to show for an item or account (built-in names follow the app language).
const nm = (o) => shownName(o?.name) || '';
const accIcon = (a) => ACC_TYPES[a?.type]?.icon || '👛';
const activeAccounts = () => state.accounts.filter((a) => !a.archived);

function persist() {
  store.save(state);
  if (state.settings.notify) store.putDigest(notificationDigest(state), getLang());
}

// A short buzz on phones that support it (Android). Quietly does nothing elsewhere.
const buzz = (ms = 10) => { try { navigator.vibrate?.(ms); } catch {} };

// Usage counts. Kept only inside your encrypted data on this device, never sent anywhere.
function count(key, n = 1) {
  if (!state) return;
  const u = (state.usage ||= { since: Date.now() });
  u[key] = (u[key] || 0) + n;
}

initKuponUI({
  getState: () => state, persist, render: () => render(), openSheet, closeSheet, toast, money, esc, uid, cat, activeAccounts, accIcon, buzz, count, toInputDate, fromInputDate, evalAmount,
});
initFuelUI({ getState: () => state, persist, render: () => render(), openSheet, toast, money, esc });
initPricesUI({ getState: () => state, openSheet, money, esc });
initBillsUI({
  getState: () => state, persist, render: () => render(), openSheet, closeSheet, toast, ask, money, esc, uid, cat, activeAccounts, accIcon, buzz, count, evalAmount,
  itemById: (id) => itemById(id), nm: (o) => nm(o), monthWord: (y, m) => monthWord(y, m),
  isSheetOpen: () => $('#sheetWrap')?.classList.contains('open'),
  monthLeft: () => { const d = new Date(); const mm = monthMoney(state, d.getFullYear(), d.getMonth()); return { left: mm.left, show: mm.income > 0 || mm.brought !== 0 || mm.start > 0 }; },
});

// Regular costs until payday: learned rhythms plus bills still to pay. An item that is a bill
// is counted from the bill only, so rent is not counted twice.
function forecastWithBills(end) {
  const billIds = billItemIds(state);
  const base = forecastUntil(state, end);
  const rows = base.rows.filter((r) => !billIds.has(r.c.item.id));
  for (const b of billsUntil(state, end)) {
    const item = itemById(b.bill.itemId) || { id: b.bill.itemId, name: b.bill.name, cat: 'bills' };
    rows.push({ c: { item }, count: 1, cost: b.amount, firstDate: b.due, bill: b.bill });
  }
  rows.sort((a, b) => b.cost - a.cost);
  return { rows, total: rows.reduce((t, r) => t + r.cost, 0) };
}

// Scan kupons with the app's own camera screen: take one or many in a row, then they are read.
// "Choose pictures" on that screen picks photos you already have instead.
function cameraKupons() {
  openKuponCamera({
    onDone: (files) => scanKupons(files, () => closeSheet()),
    onPick: () => pickKupons(false),
    onFallback: () => { toast(tr("The camera didn't open, so the phone's camera app is used.")); pickKupons(true); },
    buzz,
  });
}

// Pick one or many kupon photos and read them one after another.
function pickKupons(camera = false) {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = 'image/*';
  if (camera) inp.capture = 'environment';
  else inp.multiple = true;
  inp.onchange = () => scanKupons(inp.files, () => closeSheet());
  inp.click();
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
function ask(message, { ok = tr('OK'), cancel = tr('Cancel'), danger = false, input = null } = {}) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'dialog-wrap';
    wrap.innerHTML = `<div class="dialog" role="${danger ? 'alertdialog' : 'dialog'}" aria-modal="true" aria-labelledby="askMsg">
      <p id="askMsg">${esc(message).replace(/\n/g, '<br>')}</p>
      ${input ? `<input id="askIn" type="password" inputmode="numeric" autocomplete="off" placeholder="${esc(input)}" aria-label="${esc(input)}">` : ''}
      <div class="dialog-btns"><button id="askNo">${esc(cancel)}</button><button id="askYes" class="${danger ? 'danger' : 'primary'}">${esc(ok)}</button></div>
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
  calendar: '<rect x="4" y="5.5" width="16" height="14.5" rx="2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
  home: '<path d="M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1z"/>',
  history: '<path d="M7 4h10a1 1 0 0 1 1 1v15l-3-2-3 2-3-2-3 2V5a1 1 0 0 1 1-1z"/><path d="M9 9h6M9 13h4"/>',
  cycles: '<path d="M19 8a8 8 0 0 0-14 1.5M5 16a8 8 0 0 0 14-1.5"/><path d="M19 4v4h-4M5 20v-4h4"/>',
  insights: '<path d="M5 20V11M12 20V5M19 20v-6"/>',
  lock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  gear: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  receipt: '<path d="M6 3.5h12v17l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4-2 1.4z"/><path d="M9 8h6M9 11.5h6M9 15h3"/>',
  pen: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  wallet: '<path d="M4 8.5A2.5 2.5 0 0 1 6.5 6H18a2 2 0 0 1 2 2v1.5h-4.5a2.5 2.5 0 0 0 0 5H20V16a2 2 0 0 1-2 2H6.5A2.5 2.5 0 0 1 4 15.5z"/><circle cx="15.8" cy="12" r=".9" fill="currentColor"/>',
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
  if (t.type === 'transfer') return `${nm(accById(t.accountId)) || '?'} → ${nm(accById(t.toAccountId)) || '?'}`;
  return nm(itemById(t.itemId)) || t.note || tr('Something');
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
    <span class="grow"><b>${esc(txTitle(t))}${t.receiptId ? ' <span class="kupon-badge" title="' + tr('From a kupon') + '">🧾</span>' : ''}</b><small>${t.type === 'transfer' ? tr('Transfer') : `${accIcon(acc)} ${esc(nm(acc) || '')}`}${t.note && t.type !== 'transfer' ? ' · ' + esc(t.note) : ''}</small></span>
    <span class="amt ${amt < 0 ? 'neg' : amt > 0 ? 'pos' : ''}">${t.type === 'transfer' ? money(t.amount) : money(amt, { sign: true })}</span>
  </button>`;
}

// ---------- PIN pad ----------
function pinPad({ title, subtitle = '', onDone, extra = '' }) {
  let digits = '';
  const root = $('#app');
  root.innerHTML = `<div class="lock">
    <div class="logo">${icon('wallet')}</div>
    <h1>${title}</h1>
    <p class="muted" id="pinMsg">${subtitle}</p>
    <div class="dots" role="img" aria-label="${tr('{n} of 6 digits entered', { n: 0 })}">${'<i></i>'.repeat(6)}</div>
    <div class="pad" role="group" aria-label="${tr('PIN keypad')}">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button data-k="${n}">${n}</button>`).join('')}<span></span><button data-k="0">0</button><button data-k="del" aria-label="${tr('Delete last digit')}">⌫</button></div>
    ${extra}
  </div>`;
  const dots = $$('.dots i', root);
  const show = () => {
    dots.forEach((d, i) => d.classList.toggle('on', i < digits.length));
    $('.dots', root)?.setAttribute('aria-label', tr('{n} of 6 digits entered', { n: digits.length }));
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

// Pattern pad: draw a line through at least 4 of the 9 dots. Same api as pinPad.
function patternPad({ title, subtitle = '', onDone, extra = '' }) {
  const root = $('#app');
  const pos = (i) => [40 + (i % 3) * 80, 40 + Math.floor(i / 3) * 80];
  root.innerHTML = `<div class="lock">
    <div class="logo">${icon('wallet')}</div>
    <h1>${title}</h1>
    <p class="muted" id="pinMsg">${subtitle}</p>
    <svg class="pattern" id="pattern" viewBox="0 0 240 240" role="img" aria-label="${tr('Pattern grid, 9 dots')}">
      <polyline id="patLine" points="" />
      <line id="patTail" x1="0" y1="0" x2="0" y2="0" style="display:none" />
      ${[...Array(9)].map((_, i) => `<circle class="dot" data-i="${i}" cx="${pos(i)[0]}" cy="${pos(i)[1]}" r="9" /><circle class="hit" cx="${pos(i)[0]}" cy="${pos(i)[1]}" r="30" />`).join('')}
    </svg>
    ${extra}
  </div>`;
  const svg = $('#pattern', root);
  let seq = [];
  let drawing = false;
  let busy = false;
  const pt = (e) => { const r = svg.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * 240, ((e.clientY - r.top) / r.height) * 240]; };
  const paint = (tail) => {
    $('#patLine', svg).setAttribute('points', seq.map((i) => pos(i).join(',')).join(' '));
    $$('.dot', svg).forEach((d) => d.classList.toggle('on', seq.includes(+d.dataset.i)));
    const t = $('#patTail', svg);
    if (tail && seq.length) { const [x, y] = pos(seq[seq.length - 1]); t.setAttribute('x1', x); t.setAttribute('y1', y); t.setAttribute('x2', tail[0]); t.setAttribute('y2', tail[1]); t.style.display = ''; }
    else t.style.display = 'none';
  };
  const add = (i) => {
    if (seq.includes(i)) return;
    // Passing over a dot in the middle (e.g. 1 → 3 passes 2) picks it up too, like on Android.
    if (seq.length) {
      const last = seq[seq.length - 1];
      const mid = (last + i) / 2;
      if (Number.isInteger(mid) && (last % 3) + (i % 3) === 2 * (mid % 3) && !seq.includes(mid)) seq.push(mid);
    }
    seq.push(i);
    buzz(5);
  };
  const near = ([x, y]) => { for (let i = 0; i < 9; i++) { const [cx, cy] = pos(i); if ((x - cx) ** 2 + (y - cy) ** 2 < 30 * 30) return i; } return -1; };
  svg.addEventListener('pointerdown', (e) => {
    if (busy) return;
    e.preventDefault();
    svg.setPointerCapture?.(e.pointerId);
    drawing = true; seq = []; svg.classList.remove('bad');
    const i = near(pt(e)); if (i >= 0) add(i);
    paint(pt(e));
  });
  svg.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const p2 = pt(e); const i = near(p2); if (i >= 0) add(i);
    paint(p2);
  });
  const end = () => {
    if (!drawing) return;
    drawing = false; paint(null);
    if (!seq.length) return;
    if (seq.length < 4) return api.error(tr('Connect at least 4 dots.'));
    busy = true;
    const code = seq.map((i) => i + 1).join('');
    setTimeout(() => { busy = false; onDone(code, api); }, 120);
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  const api = {
    error(msg) {
      $('#pinMsg').textContent = msg;
      svg.classList.add('bad', 'shake');
      buzz([30, 40, 30]);
      setTimeout(() => { svg.classList.remove('shake'); if (!drawing) { seq = []; paint(null); svg.classList.remove('bad'); } }, 700);
    },
    message(msg) { $('#pinMsg').textContent = msg; },
  };
  return api;
}

// A small chooser: PIN, pattern, and (in Settings) off.
function pickLockKind(allowOff = false) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'dialog-wrap';
    wrap.innerHTML = `<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="lkMsg">
      <p id="lkMsg"><b>${tr('How do you want to open the app?')}</b><br><small class="muted">${tr('A pattern is quicker to draw. A PIN is harder for someone else to guess.')}</small></p>
      <div class="lock-pick">
        <button data-k="pattern">${tr('Draw a pattern')}</button>
        <button data-k="pin">${tr('6-digit PIN')}</button>
        ${allowOff ? `<button data-k="off">${tr('No lock')}</button>` : ''}
      </div>
      <div class="dialog-btns"><button data-k="">${tr('Cancel')}</button></div>
    </div>`;
    document.body.appendChild(wrap);
    const done = (v) => { wrap.remove(); resolve(v || null); };
    wrap.querySelectorAll('button[data-k]').forEach((b) => (b.onclick = () => done(b.dataset.k)));
    wrap.onclick = (e) => { if (e.target === wrap) done(null); };
  });
}

// Draw a new pattern twice. Gives "pattern:<dots>" to done.
function choosePattern(done, title = tr('Draw a pattern'), onCancel = null) {
  const cancelBtn = onCancel ? `<button class="link" id="pinCancel">${tr('Cancel')}</button>` : '';
  const bindCancel = () => { if (onCancel && $('#pinCancel')) $('#pinCancel').onclick = onCancel; };
  patternPad({
    title,
    subtitle: tr('Connect at least 4 dots. You will draw it to open the app.'),
    extra: cancelBtn,
    onDone: (code) => {
      patternPad({
        title: tr('Draw it again'),
        subtitle: tr('Just to be sure'),
        extra: cancelBtn,
        onDone: (code2, api2) => {
          if (code2 !== code) { api2.error(tr("They didn't match. Start over.")); setTimeout(() => choosePattern(done, title, onCancel), 900); return; }
          done('pattern:' + code);
        },
      });
      bindCancel();
    },
  });
  bindCancel();
}

function chooseLock(kind, done, onCancel = null) {
  if (kind === 'pattern') choosePattern(done, undefined, onCancel);
  else choosePin(done, undefined, onCancel);
}

// ---------- Unlock / onboarding ----------
async function showLock() {
  const pattern = LOCK_KIND === 'pattern';
  (pattern ? patternPad : pinPad)({
    title: tr('Welcome back'),
    subtitle: pattern ? tr('Draw your pattern') : tr('Enter your PIN'),
    extra: `<button class="link" id="forgot">${pattern ? tr('Forgot pattern?') : tr('Forgot PIN?')}</button>${langSwitch()}`,
    onDone: async (code, api) => {
      const pin = pattern ? 'pattern:' + code : code;
      // The wrong-PIN counter survives closing the app, so guessing can't be sped up by reloading.
      const g = await store.getGuard();
      if (Date.now() < g.waitUntil) return api.error(tr('Too many tries. Wait {n}s', { n: Math.ceil((g.waitUntil - Date.now()) / 1000) }));
      api.message(tr('Unlocking…'));
      try {
        state = migrate(await store.unlock(pin));
        if (g.failed) store.setGuard({ failed: 0, waitUntil: 0 });
        USE_PIN = true;
        startApp();
      } catch {
        g.failed++;
        // 30s after 5 wrong tries, then doubling, up to an hour.
        if (g.failed >= 5) g.waitUntil = Date.now() + Math.min(3600000, 30000 * 2 ** (g.failed - 5));
        await store.setGuard(g);
        if (pattern) api.error(g.failed >= 5 ? tr('Wrong pattern. Wait a bit before trying again.') : tr('Wrong pattern, try again'));
        else api.error(g.failed >= 5 ? tr('Wrong PIN. Wait a bit before trying again.') : tr('Wrong PIN, try again'));
      }
    },
  });
  $('#forgot').onclick = async () => {
    const msg = pattern
      ? tr('Your data is encrypted with your pattern, so without it nobody can open it, not even you.\n\nYou can erase everything and start fresh, then restore a backup file if you have one.')
      : tr('Your data is encrypted with your PIN, so without it nobody can open it, not even you.\n\nYou can erase everything and start fresh, then restore a backup file if you have one.');
    if (await ask(msg, { ok: tr('Erase and start fresh'), danger: true })) {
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
  s.receipts ||= [];
  s.kuponBrain ||= { words: {}, shops: {} };
  s.vehicles ||= [];
  s.bills ||= [];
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
    <div class="logo">${icon('wallet')}</div>
    ${langSwitch()}
    <h1>${tr('Your wallet with a brain')}</h1>
    <p class="muted">${tr("Type what you spent, like <b>sand 12</b>. It figures out what it was, and over time it learns how often you buy things, so you know what's coming up.")}</p>
    <div class="card form">
      <label>${tr('Currency')}
        <select id="obCur">${CURRENCIES.map((c) => `<option ${c === guess ? 'selected' : ''}>${c}</option>`).join('')}</select>
      </label>
      <p class="label">${tr('How much do you have right now?')} <span class="muted">${tr('(you can skip this)')}</span></p>
      ${Object.entries(ACC_TYPES).filter(([k]) => k !== 'savings').map(([k, v]) => `<label class="inline">${v.icon} ${v.name}<input id="ob_${k}" inputmode="decimal" placeholder="0"></label>`).join('')}
    </div>
    <button class="primary big" id="obNext">${tr('Continue')}</button>
    <p class="muted small">${USE_PIN ? tr('Your data stays on this device, locked with a PIN or pattern you choose next.') : tr('Your data stays on this device.')}</p>
  </div>`;
  $('#obNext').onclick = async () => {
    const currency = $('#obCur').value;
    const accounts = Object.entries(ACC_TYPES).filter(([k]) => k !== 'savings').map(([k, v]) => ({
      id: uid(), name: v.name, type: k, start: parseFloat(($(`#ob_${k}`).value || '0').replace(',', '.')) || 0,
    }));
    const begin = (pin, kind) => {
      state = migrate({ v: 1, settings: { currency }, accounts, items: [], txs: [], cycles: [] });
      (USE_PIN ? store.create(pin, state).then(() => store.setLockKind(kind)) : store.createNoPin(state)).then(() => {
        if (USE_PIN) LOCK_KIND = kind;
        startApp();
        toast(tr('All set. Tap <b>+</b> to add your first expense.'));
      });
    };
    if (!USE_PIN) return begin();
    const kind = await pickLockKind(false);
    if (!kind) return;
    chooseLock(kind, (secret) => begin(secret, kind), () => showOnboarding());
  };
}

// Turn the PIN on for an app that is open without one (Settings, or the live app's first start).
async function askForPin() {
  if (!(await ask(tr('Protect your wallet with a PIN or a pattern. If you forget it, the only way back in is to erase the app and restore a backup, so keep backups.'), { ok: tr('Set a lock'), cancel: tr('Not now') }))) return;
  const kind = await pickLockKind(false);
  if (kind) setLock(kind);
}

// Lock the app with a new PIN or pattern. Every entry is kept: the data is only encrypted again.
function setLock(kind, changed = false) {
  const keep = state;
  chooseLock(kind, async (secret) => {
    delete keep.settings.pinOff;
    await store.changePin(keep, secret);
    await store.setLockKind(kind);
    LOCK_KIND = kind;
    state = keep;
    USE_PIN = true;
    startApp();
    toast(changed ? (kind === 'pattern' ? tr('Pattern changed') : tr('PIN changed')) : (kind === 'pattern' ? tr('Pattern lock switched on') : tr('PIN switched on')));
  }, () => { state = keep; startApp(); });
}

function choosePin(done, title = tr('Choose a 6-digit PIN'), onCancel = null) {
  const cancelBtn = onCancel ? `<button class="link" id="pinCancel">${tr('Cancel')}</button>` : '';
  const bindCancel = () => { if (onCancel && $('#pinCancel')) $('#pinCancel').onclick = onCancel; };
  pinPad({
    title,
    subtitle: tr('You will use it to open the app'),
    extra: cancelBtn,
    onDone: (pin, api) => {
      if (/^(\d)\1{5}$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) return api.error(tr('Too easy to guess. Try another.'));
      pinPad({
        title: tr('Enter it again'),
        subtitle: tr('Just to be sure'),
        extra: cancelBtn,
        onDone: (pin2, api2) => {
          if (pin2 !== pin) { api2.error(tr("They didn't match. Start over.")); setTimeout(() => choosePin(done, title, onCancel), 900); return; }
          done(pin);
        },
      });
      bindCancel();
    },
  });
  bindCancel();
}

// ---------- App shell ----------
function startApp() {
  document.onkeydown = null;
  if (!ui.counted) { count('opens'); ui.counted = true; }
  window.applyTheme?.(state.settings.theme);
  const tabs = [['home', 'tab|Home'], ['history', 'History'], ['cycles', 'Cycles'], ['insights', 'Insights']];
  const tabBtn = ([k, n]) => `<button data-tab="${k}">${icon(k)}<span>${tr(n)}</span></button>`;
  $('#app').innerHTML = `
    <a class="skip" href="#view">${tr('Skip to content')}</a>
    <div class="shell">
      <aside class="side">
        <div class="brand"><span class="brand-mark">${icon('wallet')}</span><b>Wallet</b></div>
        <button class="primary side-add" data-action="add">${icon('plus')}<span>${tr('Add an expense')}</span></button>
        <button class="side-scan" data-action="scanKupons">${icon('receipt')}<span>${tr('Scan kupons')}</span></button>
        <nav class="side-nav" aria-label="${tr('Sections')}">${tabs.map(tabBtn).join('')}</nav>
        <div class="side-foot">
          <button data-action="settings">${icon('gear')}<span>${tr('Settings')}</span></button>
          ${USE_PIN ? `<button data-action="lock">${icon('lock')}<span>${tr('Lock the app')}</span></button>` : ''}
        </div>
      </aside>
      <div class="page">
        <header class="top"><h1 id="title">Wallet</h1>
          <div class="actions">${USE_PIN ? `<button data-action="lock" aria-label="${tr('Lock the app')}">${icon('lock')}</button>` : ''}<button data-action="settings" aria-label="${tr('Settings')}">${icon('gear')}</button></div>
        </header>
        <main id="view" tabindex="-1"></main>
      </div>
    </div>
    <nav class="tabs" aria-label="${tr('Sections')}">
      ${tabs.slice(0, 2).map(tabBtn).join('')}
      <button class="tab-add" data-action="add" aria-label="${tr('Add an expense')}"><span class="tab-add-btn">${icon('plus')}</span></button>
      ${tabs.slice(2).map(tabBtn).join('')}
    </nav>
    <div id="sheetWrap" class="sheet-wrap" aria-hidden="true"><div class="sheet" id="sheet" role="dialog" aria-modal="true" aria-labelledby="sheetTitle"></div></div>`;
  $$('.tabs [data-tab], .side [data-tab]').forEach((b) => (b.onclick = () => goTab(b.dataset.tab)));
  $('#sheetWrap').addEventListener('click', (e) => { if (e.target.id === 'sheetWrap') closeSheet(); });
  sheetGestures();
  ui.countUp = true;
  ui.enter = true;
  render();
  // Home-screen shortcuts: open straight into adding or scanning.
  const launch = ui.launch; ui.launch = null;
  if (launch === 'add') openEntry();
  if (launch === 'scan') setTimeout(cameraKupons, 300);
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
  $$('.tabs [data-tab], .side [data-tab]').forEach((b) => {
    const on = b.dataset.tab === ui.tab;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  const titles = { home: 'Wallet', history: 'History', cycles: 'Cycles', insights: 'Insights' };
  $('#title').textContent = tr(titles[ui.tab]);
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
  const billIds = billItemIds(state);
  // Bills have their own card, so their items are not repeated under Reminders and Coming up.
  const due = dueReminders(state).filter((r) => !(r.kind === 'buy' && billIds.has(r.id)));
  const dueIds = new Set(due.map((r) => r.id));
  const cycles = allCycles(state).filter((c) => c.next && c.daysLeft <= 7 && !dueIds.has(c.item.id) && !billIds.has(c.item.id)).sort((a, b) => a.daysLeft - b.daysLeft).slice(0, 4);
  const pp = payPeriod(state);
  const fc = pp ? forecastWithBills(pp.end) : null;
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
  const mm = monthMoney(state, now.getFullYear(), now.getMonth());
  const showLeft = mm.income > 0 || mm.brought !== 0 || mm.start > 0;
  const daysLeftM = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate() - now.getDate() + 1;
  const ftsp = freeToSpend(mm.left, state, mm.y, mm.m);
  const side = [
    entryFixCard(),
    monthEndCard(),
    billsCard(),
    showSummary ? `<button class="card summary-cta" data-action="summary" data-y="${lastMonth.getFullYear()}" data-m="${lastMonth.getMonth()}"><span class="big-emoji">🗓️</span><span class="grow"><b>${tr('Your {month} in review', { month: monthWord(lastMonth.getFullYear(), lastMonth.getMonth()) })}</b><small>${tr('Where the money went and what changed')}</small></span><span>›</span></button>` : '',
    installCard(),
    needBackup ? `<div class="card nudge"><span class="grow"><b>${tr('Back up your wallet')}</b><small>${USE_PIN ? tr('Everything lives only on this phone. Save an encrypted copy to Google Drive in two taps.') : tr('Everything lives only on this phone. Save a copy to Google Drive in two taps.')}</small></span><div class="remind-btns"><button class="primary sm" data-action="backup">${tr('Back up')}</button><button class="sm" data-action="backupLater">${tr('Later')}</button></div></div>` : '',
    due.length ? `<section class="blk"><h2>${tr('Reminders')}</h2><div class="reminders">${due.map(reminderCard).join('')}</div></section>` : '',
    budgets.length ? `<section class="blk"><h2>${tr('Budgets this month')}</h2><button class="card budgets" data-action="budgets">${budgets.map(budgetRow).join('')}</button></section>` : '',
    cycles.length ? `<section class="blk"><h2>${tr('Coming up')}</h2><div class="list">${cycles.map(cycleRow).join('')}</div></section>` : '',
  ].filter((x) => x.trim()).join('');
  return `<div class="cols home">
    <div class="col-main">
      <section class="hero">
        <div class="hero-top"><small>${tr('Total balance')}</small><button class="hero-chip" data-action="openMonth" data-y="${monthStart.getFullYear()}" data-m="${monthStart.getMonth()}">${tr('Spent this month: {amt}', { amt: `<b>${money(spentMonth)}</b>` })} ›</button></div>
        <div class="big-num" data-value="${total}">${money(total)}</div>
        <div class="hero-accs">${accs.map((a) => `<button class="acc" data-action="editAccount" data-id="${a.id}"><span>${accIcon(a)} ${esc(nm(a))}</span><b class="${bal[a.id] < 0 ? 'neg' : ''}">${money(bal[a.id])}</b></button>`).join('')}</div>
        ${showLeft && ftsp.bills > 0 ? `<button class="hero-link free" data-action="bills">${ftsp.free >= 0 ? tr('Free to spend: {amt} · about {day} a day ›', { amt: `<b>${money(ftsp.free)}</b>`, day: money(ftsp.free / daysLeftM) }) : tr('{amt} over for {month} after bills ›', { month: monthWord(mm.y, mm.m), amt: `<b>${money(-ftsp.free)}</b>` })}<small>${tr('{left} left for {month}, minus {bills} of bills still to pay', { left: money(mm.left), month: monthWord(mm.y, mm.m), bills: money(ftsp.bills) })}</small></button>` : ''}
        ${showLeft && !(ftsp.bills > 0) ? `<button class="hero-link" data-action="openMonth" data-y="${mm.y}" data-m="${mm.m}">${mm.left >= 0 ? tr('Left for {month}: {amt} · about {day} a day ›', { month: monthWord(mm.y, mm.m), amt: `<b>${money(mm.left)}</b>`, day: money(mm.left / daysLeftM) }) : tr('{amt} over for {month} ›', { month: monthWord(mm.y, mm.m), amt: `<b>${money(-mm.left)}</b>` })}</button>` : ''}
        ${pp ? `<button class="hero-link" data-action="tab" data-tab="cycles">${tr('Payday {when} · regular costs until then ≈ {amt} ›', { when: describeWhen(pp.daysLeft), amt: `<b>${money(fc.total)}</b>` })}</button>` : ''}
      </section>
      <div class="quickbar">
        <button class="qb-add" data-action="add">${icon('pen')}<span class="qb-text"><b>${tr('What did you spend?')}</b><i>${tr('e.g. sand 12')}</i></span></button>
        <button class="qb-scan" data-action="scanKupons" title="${tr('one photo or many')}">${icon('receipt')}<span>${tr('Scan kupons')}</span></button>
      </div>
      ${repeats.length ? `<div class="repeat"><small>${tr('Again')}</small><div class="chips scroll">${repeats.map((r) => `<button class="chip rep" data-action="repeat" data-id="${r.item.id}">${cat(r.item.cat).icon} ${esc(nm(r.item))} <b>${money(r.amount)}</b></button>`).join('')}</div></div>` : ''}
      <section class="blk recent">
        <div class="blk-head"><h2>${tr('Recent')}</h2>${recent.length ? `<button class="link" data-action="tab" data-tab="history">${tr('See all')} ›</button>` : ''}</div>
        ${recent.length ? `<div class="list">${recent.map(txRow).join('')}</div>` : emptyState('wallet', tr('Your wallet is empty'), tr('Tap <b>＋</b> and type something like <b>coffee 2</b>. The app works out the rest.'), `<div class="empty-btns"><button class="primary sm" data-action="add">${tr('Add an expense')}</button><button class="sm" data-action="demo">${tr('Try sample data')}</button></div>`)}
      </section>
    </div>
    ${side ? `<div class="col-side">${side}</div>` : ''}
  </div>`;
}

// ---------- History ----------
function historyView() {
  const accs = activeAccounts();
  return `
    <input id="search" class="search" type="search" placeholder="${tr('Search, e.g. sand')}" value="${esc(ui.search)}">
    <div class="chips scroll">
      <button class="chip ${!ui.accFilter ? 'on' : ''}" data-action="accFilter" data-id="">${tr('All')}</button>
      ${accs.map((a) => `<button class="chip ${ui.accFilter === a.id ? 'on' : ''}" data-action="accFilter" data-id="${a.id}">${accIcon(a)} ${esc(nm(a))}</button>`).join('')}
    </div>
    <div class="month-filter">
      <button class="chip month-chip ${ui.histMonth ? 'on' : ''}" data-action="pickHistMonth" aria-haspopup="dialog">${icon('calendar')} ${ui.histMonth ? monthName(ui.histMonth.y, ui.histMonth.m) : tr('All months')} <span aria-hidden="true">▾</span></button>
      ${ui.histMonth ? `<button class="chip" data-action="clearHistMonth" aria-label="${tr('Show all months')}">✕</button>` : ''}
    </div>
    <div id="histList">${historyList()}</div>`;
}

// Total spent in each month ("2026-11" style keys, month counted from 0).
function spentByMonth(txs = state.txs) {
  const out = {};
  for (const t of txs) {
    if (t.type !== 'expense') continue;
    const d = new Date(t.date);
    const k = `${d.getFullYear()}-${d.getMonth()}`;
    out[k] = (out[k] || 0) + t.amount;
  }
  return out;
}

// A sheet to jump to any month and year. Each month shows what was spent in it.
function openMonthPicker({ current, allowAll = false, onPick }) {
  const now = new Date();
  const spent = spentByMonth();
  const firstYear = state.txs.reduce((y, t) => Math.min(y, new Date(t.date).getFullYear()), now.getFullYear());
  let year = current ? current.y : now.getFullYear();
  const body = () => {
    const months = Array.from({ length: 12 }, (_, m) => {
      const future = year > now.getFullYear() || (year === now.getFullYear() && m > now.getMonth());
      const amt = spent[`${year}-${m}`];
      const on = current && current.y === year && current.m === m;
      return `<button class="mp-month ${on ? 'on' : ''} ${amt ? '' : 'empty'}" data-m="${m}" ${future ? 'disabled' : ''} ${on ? 'aria-current="true"' : ''}><b>${monthName(year, m, { month: 'short' })}</b><small>${amt ? money(amt) : future ? '' : '—'}</small></button>`;
    }).join('');
    const yearTotal = Object.entries(spent).filter(([k]) => k.startsWith(year + '-')).reduce((a, [, v]) => a + v, 0);
    return `
      <div class="mp-year"><button class="mp-step" data-y="-1" aria-label="${tr('Previous year')}" ${year <= firstYear ? 'disabled' : ''}>‹</button><span><b>${year}</b><small>${yearTotal ? tr('{amt} spent', { amt: money(yearTotal) }) : tr('Nothing spent')}</small></span><button class="mp-step" data-y="1" aria-label="${tr('Next year')}" ${year >= now.getFullYear() ? 'disabled' : ''}>›</button></div>
      <div class="mp-grid">${months}</div>
      <div class="mp-foot">
        <button class="sm" data-mp="now">${tr('This month')}</button>
        ${allowAll ? `<button class="sm" data-mp="all">${tr('All months')}</button>` : ''}
      </div>`;
  };
  openSheet(`<div class="sheet-head"><h2>${tr('Choose a month')}</h2><button class="x" data-action="close">✕</button></div><div class="mp">${body()}</div>`, (sheet) => {
    const box = $('.mp', sheet);
    box.addEventListener('click', (e) => {
      const step = e.target.closest('.mp-step');
      if (step && !step.disabled) { year += +step.dataset.y; box.innerHTML = body(); $(`.mp-step[data-y="${step.dataset.y}"]`, box)?.focus(); return; }
      const mb = e.target.closest('.mp-month');
      if (mb && !mb.disabled) { closeSheet(); onPick({ y: year, m: +mb.dataset.m }); return; }
      const f = e.target.closest('[data-mp]');
      if (f) { closeSheet(); onPick(f.dataset.mp === 'all' ? null : { y: now.getFullYear(), m: now.getMonth() }); }
    });
  });
}

function historyList() {
  const q = norm(ui.search);
  let txs = [...state.txs].sort((a, b) => b.date - a.date || b.created - a.created);
  if (ui.accFilter) txs = txs.filter((t) => t.accountId === ui.accFilter || t.toAccountId === ui.accFilter);
  const hm = ui.histMonth;
  if (hm) {
    const from = new Date(hm.y, hm.m, 1).getTime(), to = new Date(hm.y, hm.m + 1, 1).getTime();
    txs = txs.filter((t) => t.date >= from && t.date < to);
  }
  if (q) {
    txs = txs.filter((t) => {
      const it = itemById(t.itemId);
      const hay = norm([txTitle(t), t.note, it ? cat(it.cat).name : '', ...(it?.aliases || [])].join(' '));
      return hay.includes(q);
    });
  }
  if (!txs.length && hm && !q) return emptyState('wallet', tr('Nothing in {month}', { month: monthName(hm.y, hm.m) }), tr('No entries were added for this month.'), `<div class="empty-btns"><button class="sm" data-action="pickHistMonth">${tr('Choose another month')}</button></div>`);
  if (!txs.length) return q ? emptyState('search', tr('Nothing found'), tr('No entries match “{q}”. Try a shorter word.', { q: esc(ui.search) })) : emptyState('wallet', tr('No entries yet'), tr('Everything you add shows up here, newest first.'), `<div class="empty-btns"><button class="primary sm" data-action="add">${tr('Add an expense')}</button></div>`);
  const groups = [];
  for (const t of txs.slice(0, 400)) {
    const d = startOfDay(t.date);
    if (!groups.length || groups[groups.length - 1].d !== d) groups.push({ d, txs: [] });
    groups[groups.length - 1].txs.push(t);
  }
  const sumLine = (q || hm) ? (() => {
    const spent = txs.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
    return `<div class="note">${trn(txs.length, '{n} entry · {amt} spent in total', '{n} entries · {amt} spent in total', { amt: money(spent) })}</div>`;
  })() : '';
  // A heading with month, year and its total each time the month changes.
  const monthTotals = spentByMonth(txs);
  let lastMonth = null;
  return sumLine + groups.map((g) => {
    const spent = g.txs.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
    const gd = new Date(g.d);
    const mk = `${gd.getFullYear()}-${gd.getMonth()}`;
    let head = '';
    if (mk !== lastMonth) {
      lastMonth = mk;
      head = `<button class="month-head" data-action="openMonth" data-y="${gd.getFullYear()}" data-m="${gd.getMonth()}"><b>${monthName(gd.getFullYear(), gd.getMonth())}</b><span>${monthTotals[mk] ? tr('{amt} spent', { amt: money(monthTotals[mk]) }) : ''} ›</span></button>`;
    }
    return `${head}<div class="day"><span>${dayLabel(g.d)}</span><span>${spent ? money(-spent) : ''}</span></div><div class="list">${g.txs.map(txRow).join('')}</div>`;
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
  toast(tr('Added {name} {amt} · {acc}', { name: `<b>${esc(nm(r.item))}</b>`, amt: money(r.amount), acc: esc(nm(accById(r.accountId)) || '') }), { label: tr('Undo'), run: () => { state.txs = state.txs.filter((t) => t.id !== tx.id); persist(); render(); } });
}

function budgetRow(b) {
  const pct = Math.min(100, (b.spent / b.limit) * 100);
  const msg = b.status === 'over' ? `<span class="neg">${tr('{amt} over', { amt: money(b.spent - b.limit) })}</span>`
    : b.status === 'pace' ? `${tr('{amt} left', { amt: money(b.left) })} · <span class="warn">${tr('on pace to go over by {amt}', { amt: money(b.projected - b.limit) })}</span>`
    : `${tr('{amt} left', { amt: money(b.left) })} · ${tr('about {amt} a day', { amt: money(b.perDayLeft) })}`;
  return `<div class="budget ${b.status}"><div class="budget-top"><span>${cat(b.cat).icon} ${cat(b.cat).name}</span><b>${money(b.spent)} <small>/ ${money(b.limit)}</small></b></div><div class="meter"><i style="width:${pct}%"></i></div><small>${msg}</small></div>`;
}

function openBudgets() {
  const bs = state.settings.budgets || {};
  const exp = state.txs.filter((t) => t.type === 'expense' && t.date > Date.now() - 92 * DAY);
  const avg = {};
  for (const t of exp) { const c = itemById(t.itemId)?.cat || 'other'; avg[c] = (avg[c] || 0) + t.amount / 3; }
  const cats = Object.entries(CATEGORIES).filter(([k]) => k !== 'income').sort((a, b) => (avg[b[0]] || 0) - (avg[a[0]] || 0));
  openSheet(`
    <div class="sheet-head"><h2>${tr('Monthly budgets')}</h2><button class="x" data-action="close">✕</button></div>
    <p class="muted small">${tr('Set a limit for the categories you want to keep an eye on. Leave the rest empty. The grey number is what you usually spend in a month.')}</p>
    <div class="card form budget-form">${cats.map(([k, c]) => `<label class="inline"><span>${c.icon} ${c.name}${avg[k] ? `<small> · ${tr('usually {amt}', { amt: money(avg[k]) })}</small>` : ''}</span><input inputmode="decimal" data-bcat="${k}" value="${bs[k] || ''}" placeholder="${avg[k] ? Math.ceil(avg[k] / 10) * 10 : '—'}"></label>`).join('')}</div>
    <button class="primary big" id="bSave">${tr('Save budgets')}</button>
  `, (root) => {
    $('#bSave', root).onclick = () => {
      const out = {};
      $$('[data-bcat]', root).forEach((i) => { const v = parseFloat(i.value.replace(',', '.')); if (v > 0) out[i.dataset.bcat] = v; });
      state.settings.budgets = out;
      persist(); closeSheet(); render();
      toast(Object.keys(out).length ? tr('Budgets saved') : tr('Budgets cleared'));
    };
  });
}

// ---------- Month money (leftover carried into the next month) ----------
const prevMonth = (y, m) => { const d = new Date(y, m - 1, 1); return { y: d.getFullYear(), m: d.getMonth() }; };
const nextMonth = (y, m) => { const d = new Date(y, m + 1, 1); return { y: d.getFullYear(), m: d.getMonth() }; };
function monthMoneyCard(m, daysLeft) {
  const mm = monthMoney(state, m.y, m.m);
  if (!mm.started) return '';
  const pm = prevMonth(m.y, m.m);
  const nm = nextMonth(m.y, m.m);
  const short = (x) => monthWord(x.y, x.m);
  const row = (label, amt, cls = '') => `<div class="mm-row ${cls}"><span>${label}</span><b>${money(amt, { sign: true })}</b></div>`;
  const used = mm.available > 0 ? Math.min(100, ((mm.spent + Math.max(0, mm.saved)) / mm.available) * 100) : (mm.spent ? 100 : 0);
  const decided = state.settings.monthEnd?.[`${m.y}-${m.m}`];
  let foot;
  if (daysLeft) foot = mm.left > 0 ? tr('About {amt} a day for the {n} days left. Whatever is left at the end goes on to {month}.', { amt: `<b>${money(mm.left / daysLeft)}</b>`, n: daysLeft, month: short(nm) }) : mm.left < 0 ? tr('You have spent more than you had for this month. The difference comes out of {month}.', { month: short(nm) }) : '';
  else foot = mm.left > 0 ? (decided === 'saved' ? tr('The rest went on to {month}.', { month: short(nm) }) : tr('This went on to {month}.', { month: short(nm) })) : mm.left < 0 ? tr('This came out of {month}.', { month: short(nm) }) : '';
  // This month only: bills not paid yet, and what is free to spend after them.
  const ub = daysLeft ? unpaidBills(state, m.y, m.m) : { total: 0 };
  const billsLine = ub.total > 0 ? `<button class="mm-bills" data-action="bills"><div class="mm-row"><span>${tr('Bills still to pay')} ›</span><b>${money(-ub.total)}</b></div><div class="mm-row mm-free"><span>${tr('Free to spend')}</span><b class="${mm.left - ub.total < 0 ? 'neg' : ''}">${money(mm.left - ub.total)}</b></div></button>` : '';
  if (ub.total > 0 && mm.left - ub.total > 0) foot = tr('About {amt} a day for the {n} days left, after bills. Whatever is left at the end goes on to {month}.', { amt: `<b>${money((mm.left - ub.total) / daysLeft)}</b>`, n: daysLeft, month: short(nm) });
  const hint = !mm.income && !mm.brought && !mm.start ? `<p class="muted small">${tr('Log what came in, like your salary (tap ＋, then Got), to see what is left.')}</p>` : '';
  return `<section class="blk"><h2>${tr('Money for this month')}</h2><div class="card mm">
    ${mm.brought ? row(mm.brought > 0 ? tr('Left from {month}', { month: short(pm) }) : tr('Over in {month}', { month: short(pm) }), mm.brought, 'mm-carry') : ''}
    ${mm.start ? `<div class="mm-row mm-carry"><span>${tr('Money you started with')} <button class="link small" data-action="countStart">${tr('undo')}</button></span><b>${money(mm.start, { sign: true })}</b></div>` : ''}
    ${row(tr('Came in'), mm.income)}
    ${row(tr('Spent'), -mm.spent)}
    ${mm.saved ? row(mm.saved > 0 ? tr('Put in savings') : tr('Taken from savings'), -mm.saved) : ''}
    <div class="meter mm-meter ${mm.left < 0 ? 'over' : ''}"><i style="width:${used}%"></i></div>
    <div class="mm-left"><span>${mm.left < 0 ? tr('Over by') : daysLeft ? tr('Left to spend') : tr('Left over')}</span><b class="${mm.left < 0 ? 'neg' : ''}">${money(Math.abs(mm.left))}</b></div>
    ${billsLine}
    ${foot ? `<p class="muted small">${foot}</p>` : ''}${hint}
    ${!mm.countStart && mm.startSum > 0 ? `<button class="sm" data-action="countStart">${tr('Count the {amt} I started with', { amt: money(mm.startSum) })}</button>` : ''}
    ${!daysLeft && mm.left !== 0 && !decided && (mm.income || mm.start || mm.brought) && (mm.left > 0 || mm.hasSavings) ? `<button class="sm" data-action="monthEnd" data-y="${m.y}" data-m="${m.m}">${mm.left > 0 ? tr('Put some in savings') : tr('Cover it from savings')}</button>` : ''}
    ${mm.hasSavings ? `<div class="mm-row mm-sav"><span>🐷 ${tr('In savings')}</span><b>${money(mm.savings)}</b></div>` : ''}
  </div></section>`;
}

// Entries saved before 0.8.2 that may be filed wrongly: salary saved as money spent, and fuel
// kupons filed under "Transport". Nothing changes unless you tap the button; "Leave" hides it.
function entryFixes() {
  const left = new Set(state.settings.fixLeft || []);
  const salary = state.txs.filter((t) => t.type === 'expense' && itemById(t.itemId)?.cat === 'income' && !left.has(t.id));
  const fuel = state.txs.filter((t) => t.type === 'expense' && t.receiptId && t.fuel && itemById(t.itemId)?.kuponCat === 'transport' && !left.has(t.id));
  return { salary, fuel };
}
function entryFixCard() {
  const { salary, fuel } = entryFixes();
  const list = (txs) => `<small class="fix-list">${txs.slice(0, 3).map((t) => `${fmtDate(t.date, { day: 'numeric', month: 'short' })} · ${esc(nm(itemById(t.itemId)))} ${money(t.amount)}`).join('<br>')}${txs.length > 3 ? '<br>…' : ''}</small>`;
  const out = [];
  if (salary.length) out.push(`<div class="card nudge entry-fix"><span class="grow"><b>${trn(salary.length, '{n} entry of money coming in was saved as spent', '{n} entries of money coming in were saved as spent')}</b><small>${tr('This makes the month look overspent. Change them to money that came in? The amount, date and account stay the same.')}</small>${list(salary)}</span><div class="remind-btns"><button class="primary sm" data-action="fixSalary">${tr('Change to Got')}</button><button class="sm" data-action="fixLeave" data-kind="salary">${tr('Leave as they are')}</button></div></div>`);
  if (fuel.length) out.push(`<div class="card nudge entry-fix"><span class="grow"><b>${trn(fuel.length, '{n} fuel kupon is filed under Transport', '{n} fuel kupons are filed under Transport')}</b><small>${tr('Typed refuels go under Fuel, so the two show as separate things. File the kupons under Fuel too? The amount, date and account stay the same.')}</small>${list(fuel)}</span><div class="remind-btns"><button class="primary sm" data-action="fixFuel">${tr('File under Fuel')}</button><button class="sm" data-action="fixLeave" data-kind="fuel">${tr('Leave as they are')}</button></div></div>`);
  return out.join('');
}
function applyEntryFix(kind) {
  const txs = entryFixes()[kind];
  if (!txs.length) return;
  const before = txs.map((t) => ({ id: t.id, type: t.type, itemId: t.itemId }));
  if (kind === 'salary') txs.forEach((t) => { t.type = 'income'; });
  else { const f = fuelItem(); txs.forEach((t) => { t.itemId = f.id; }); }
  persist(); render();
  toast(trn(txs.length, 'Changed {n} entry', 'Changed {n} entries'), { label: tr('Undo'), run: () => { before.forEach((b) => { const t = state.txs.find((x) => x.id === b.id); if (t) Object.assign(t, { type: b.type, itemId: b.itemId }); }); persist(); render(); } });
}

// Shown on Home in the first days of a new month: what to do with last month's leftover.
function monthEndCard() {
  const now = new Date();
  if (now.getDate() > 10) return '';
  const pm = prevMonth(now.getFullYear(), now.getMonth());
  const key = `${pm.y}-${pm.m}`;
  if (state.settings.monthEnd?.[key]) return '';
  const mm = monthMoney(state, pm.y, pm.m);
  if (!mm.started || !(mm.income || mm.start || mm.brought) || Math.abs(mm.left) < 1) return '';
  const last = monthWord(pm.y, pm.m);
  const cur = monthWord(now.getFullYear(), now.getMonth());
  const ub = unpaidBills(state, now.getFullYear(), now.getMonth());
  if (mm.left > 0) return `<div class="card nudge month-end"><span class="grow"><b>${tr('{amt} left from {month}', { amt: money(mm.left), month: last })}</b><small>${tr('Well done. Keep it to spend in {month}, or put some of it in savings.', { month: cur })}${ub.total > 0 ? ' ' + tr('Remember {amt} of bills still to pay in {month}.', { amt: `<b>${money(ub.total)}</b>`, month: cur }) : ''}</small></span><div class="remind-btns"><button class="primary sm" data-action="monthKeep" data-key="${key}">${tr('Keep for {month}', { month: cur })}</button><button class="sm" data-action="monthEnd" data-y="${pm.y}" data-m="${pm.m}">${tr('Put in savings')}</button></div></div>`;
  return `<div class="card nudge month-end over"><span class="grow"><b>${tr('{month} went over by {amt}', { amt: money(-mm.left), month: last })}</b><small>${tr('You spent more than came in. It can come out of {month}, or you can cover it from savings.', { month: cur })}</small></span><div class="remind-btns"><button class="primary sm" data-action="monthKeep" data-key="${key}">${tr('Take from {month}', { month: cur })}</button>${mm.hasSavings ? `<button class="sm" data-action="monthEnd" data-y="${pm.y}" data-m="${pm.m}">${tr('Cover from savings')}</button>` : ''}</div></div>`;
}

// Move money between spending and savings for a finished month. This is a real transfer,
// dated the month's last day, so the account balances stay true and nothing is counted twice.
function openMonthEnd(y, m) {
  const mm = monthMoney(state, y, m);
  const toSav = mm.left > 0;
  const spendAccs = activeAccounts().filter((a) => a.type !== 'savings');
  const savAccs = activeAccounts().filter((a) => a.type === 'savings');
  const bal = balances();
  const mainAcc = [...spendAccs].sort((a, b) => bal[b.id] - bal[a.id])[0];
  const last = monthWord(y, m);
  const nm = nextMonth(y, m);
  const next = monthWord(nm.y, nm.m);
  const full = Math.abs(mm.left);
  openSheet(`
    <div class="sheet-head"><h2>${toSav ? tr('Save from {month}', { month: last }) : tr('Cover {month} from savings', { month: last })}</h2><button class="x" data-action="close">✕</button></div>
    <p class="muted small">${toSav ? tr('{amt} was left at the end of {month}. Choose how much goes into savings. The rest stays for {next}.', { amt: `<b>${money(full)}</b>`, month: last, next }) : tr('{month} went over by {amt}. Choose how much to take from savings. The rest comes out of {next}.', { amt: `<b>${money(full)}</b>`, month: last, next })}</p>
    <div class="card form">
      <label>${toSav ? tr('Put in savings') : tr('Take from savings')}<input id="meAmt" inputmode="decimal" value="${Math.round(full * 100) / 100}"></label>
      <div class="chips" id="meChips">${[1, 0.5, 0.25].map((f) => `<button class="chip ${f === 1 ? 'on' : ''}" data-f="${f}">${f === 1 ? tr('All') : Math.round(f * 100) + '%'}</button>`).join('')}</div>
      <label>${toSav ? tr('From') : tr('To')}<select id="meSpend">${spendAccs.map((a) => `<option value="${a.id}" ${a === mainAcc ? 'selected' : ''}>${accIcon(a)} ${esc(nm(a))} · ${money(bal[a.id])}</option>`).join('')}</select></label>
      <label>${toSav ? tr('Into') : tr('From')}<select id="meSav">${savAccs.map((a) => `<option value="${a.id}">${accIcon(a)} ${esc(nm(a))} · ${money(bal[a.id])}</option>`).join('')}${toSav ? `<option value="new">🐷 ${tr('New savings account')}</option>` : ''}</select></label>
    </div>
    <p class="muted small" id="meRest"></p>
    <button class="primary big" id="meSave">${toSav ? tr('Move to savings') : tr('Cover it')}</button>
  `, (root) => {
    const amt = () => Math.max(0, Math.min(full, parseFloat(($('#meAmt', root).value || '0').replace(',', '.')) || 0));
    const rest = () => { const r = full - amt(); $('#meRest', root).innerHTML = r > 0.005 ? (toSav ? tr('{amt} stays for {next}.', { amt: `<b>${money(r)}</b>`, next }) : tr('{amt} comes out of {next}.', { amt: `<b>${money(r)}</b>`, next })) : ''; };
    $('#meAmt', root).oninput = () => { $$('#meChips .chip', root).forEach((c) => c.classList.remove('on')); rest(); };
    $$('#meChips .chip', root).forEach((c) => (c.onclick = () => { $('#meAmt', root).value = Math.round(full * +c.dataset.f * 100) / 100; $$('#meChips .chip', root).forEach((x) => x.classList.toggle('on', x === c)); rest(); }));
    rest();
    $('#meSave', root).onclick = () => {
      const a = amt();
      if (!a) return toast(tr('Type an amount first.'));
      let savId = $('#meSav', root).value;
      if (savId === 'new') { savId = uid(); state.accounts.push({ id: savId, name: tr('Savings'), type: 'savings', start: 0 }); }
      const spendId = $('#meSpend', root).value;
      const date = new Date(y, m + 1, 1).getTime() - 60000; // last minute of that month
      state.txs.push({ id: uid(), type: 'transfer', amount: a, itemId: null, accountId: toSav ? spendId : savId, toAccountId: toSav ? savId : spendId, date, note: toSav ? tr('Saved from {month}', { month: last }) : tr('Cover {month}', { month: last }), created: Date.now() });
      (state.settings.monthEnd ||= {})[`${y}-${m}`] = 'saved';
      persist(); closeSheet(); render();
      toast(toSav ? tr('{amt} moved to savings', { amt: `<b>${money(a)}</b>` }) : tr('{amt} taken from savings', { amt: `<b>${money(a)}</b>` }));
    };
  });
}

// ---------- Month in review ----------
function openSummary(y, m) {
  const sm = monthSummary(state, y, m, (c) => cat(c).name);
  const name = monthName(y, m);
  const diff = sm.prev ? ((sm.spent - sm.prev) / sm.prev) * 100 : null;
  const max = sm.catRows[0]?.now || 1;
  state.settings.summarySeen = `${y}-${m}`; persist();
  openSheet(`
    <div class="sheet-head"><h2>${name}</h2><button class="x" data-action="close">✕</button></div>
    <section class="review-hero">
      <small>${tr('You spent')}</small>
      <div class="big-num">${money(sm.spent)}</div>
      <small>${diff != null ? `${diff > 0 ? '▲' : '▼'} ${tr('{pct}% vs the month before ({amt})', { pct: Math.abs(diff).toFixed(0), amt: money(sm.prev) })}` : trn(sm.count, '{n} entry', '{n} entries')}</small>
    </section>
    <div class="stats three">
      <div class="stat"><small>${tr('Came in')}</small><b>${money(sm.income)}</b></div>
      <div class="stat"><small>${sm.saved >= 0 ? tr('Kept') : tr('Short by')}</small><b class="${sm.saved < 0 ? 'neg' : 'pos'}">${money(Math.abs(sm.saved))}</b></div>
      <div class="stat"><small>${tr('Per day')}</small><b>${money(sm.perDay)}</b></div>
    </div>
    ${sm.tips.length ? `<h3>${tr('Worth knowing')}</h3><div class="tips">${sm.tips.map((t) => `<div class="tip"><span>${t.icon}</span><p>${esc(t.text)} <b>${money(Math.abs(t.amount))}</b></p></div>`).join('')}</div>` : ''}
    <h3>${tr('Where it went')}</h3>
    <div class="card">${sm.catRows.filter((c) => c.now > 0).map((c) => `<div class="bar"><span>${cat(c.cat).icon} ${cat(c.cat).name}${c.prev ? ` <em class="${c.diff > 0 ? 'neg' : 'pos'}">${c.diff > 0 ? '+' : '−'}${money(Math.abs(c.diff))}</em>` : ''}</span><b>${money(c.now)}</b><i style="width:${(c.now / max) * 100}%"></i></div>`).join('') || `<p class="muted">${tr('Nothing spent.')}</p>`}</div>
    ${sm.topItems.length ? `<h3>${tr('Top things')}</h3><div class="list">${sm.topItems.map((r) => `<button class="row" data-action="item" data-id="${r.item?.id}"><span class="ico ${catTone(r.item?.cat)}">${cat(r.item?.cat).icon}</span><span class="grow"><b>${esc(nm(r.item) || '?')}</b><small>${trn(r.count, 'once', '{n} times')}</small></span><span class="amt">${money(r.total)}</span></button>`).join('')}</div>` : ''}
    ${sm.biggest ? `<p class="muted small center">${tr('Biggest single purchase: {what}, {amt} on {date}', { what: esc(txTitle(sm.biggest)), amt: money(sm.biggest.amount), date: fmtDate(sm.biggest.date) })}</p>` : ''}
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
      await navigator.share({ files: [file], title: tr('Wallet backup') });
      shared = true;
    }
  } catch (e) {
    if (e.name === 'AbortError') return;
  }
  if (!shared) download(name, data, 'application/json');
  state.settings.lastBackup = Date.now();
  persist(); render();
  toast(shared ? tr('Backup shared. Pick Google Drive to keep it safe.') : tr('Backup saved to your downloads.'));
}

// ---------- Bank statement import ----------
function openImport() {
  let rows = [];
  let accountId = (activeAccounts().find((a) => a.type === 'bank') || activeAccounts()[0])?.id;
  openSheet(`
    <div class="sheet-head"><h2>${tr('Import bank statement')}</h2><button class="x" data-action="close">✕</button></div>
    <p class="muted small">${tr("Download a CSV statement from your bank's app or website, then pick it here. The app reads it on this phone, sorts each line into a category, and skips lines you already have.")}</p>
    <button class="primary big" id="imPick">${tr('Choose CSV file')}</button>
    <input type="file" id="imFile" accept=".csv,text/csv,text/plain" hidden>
    <div id="imBody"></div>
  `, (root) => {
    $('#imPick', root).onclick = () => $('#imFile', root).click();
    const draw = () => {
      const inc = rows.filter((r) => r.include);
      const dupes = rows.filter((r) => r.duplicate).length;
      $('#imBody', root).innerHTML = `
        <p class="label">${tr('Into which account?')}</p>
        <div class="chips">${activeAccounts().map((a) => `<button class="chip ${a.id === accountId ? 'on' : ''}" data-acc="${a.id}">${accIcon(a)} ${esc(nm(a))}</button>`).join('')}</div>
        <p class="note">${tr('Found {n} lines', { n: rows.length })}${dupes ? `, ${tr('{n} already in the app', { n: dupes })}` : ''}. ${tr("Untick any you don't want.")}</p>
        <div class="list import-list">${rows.slice(0, 300).map((r, i) => `<label class="row imrow ${r.duplicate ? 'dup' : ''}">
          <input type="checkbox" data-i="${i}" ${r.include ? 'checked' : ''}>
          <span class="grow"><b>${r.match ? `${cat(r.match.cat).icon} ${esc(nm(r.match))}` : `✨ ${esc(nm(r))}`}</b><small>${fmtDate(r.date)} · ${esc(r.desc.slice(0, 48))}${r.duplicate ? ' · ' + tr('already in the app') : ''}</small></span>
          <span class="amt ${r.type === 'expense' ? 'neg' : 'pos'}">${money(r.type === 'expense' ? -r.amount : r.amount, { sign: true })}</span>
        </label>`).join('')}</div>
        <button class="primary big" id="imGo" ${inc.length ? '' : 'disabled'}>${trn(inc.length, 'Import {n} entry', 'Import {n} entries')}</button>`;
      $$('[data-acc]', root).forEach((b) => (b.onclick = () => { accountId = b.dataset.acc; draw(); }));
      $$('.imrow input', root).forEach((c) => (c.onchange = () => { rows[+c.dataset.i].include = c.checked; $('#imGo', root).textContent = trn(rows.filter((r) => r.include).length, 'Import {n} entry', 'Import {n} entries'); }));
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
        toast(trn(n, 'Imported {n} entry. Tap it to fix the category.', 'Imported {n} entries. Tap any of them to fix the category.'));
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
        $('#imBody', root).innerHTML = `<p class="note">${tr("I couldn't find dates and amounts in that file. Make sure it's the CSV export of your statement, not a PDF.")}</p>`;
      }
    };
  });
}

// ---------- Reminders ----------
function dueText(n) {
  if (n < 0) return tr('Was due {when}', { when: describeWhen(n) });
  if (n === 0) return tr('Due today');
  return tr('Due {when}', { when: describeWhen(n) });
}

function reminderCard(r) {
  const icon = r.kind === 'do' ? (r.a.task.itemId ? cat(itemById(r.a.task.itemId)?.cat).icon : '⏰') : cat(r.c.item.cat).icon;
  const sub = r.kind === 'do' ? describeEvery(r.a.task.every) : tr('you buy it {every}', { every: describeEvery(r.c.every) });
  return `<div class="remind ${r.daysLeft < 0 ? 'late' : r.daysLeft === 0 ? 'today' : ''}">
    <button class="remind-main" data-action="${r.kind === 'do' ? 'task' : 'item'}" data-id="${r.id}">
      <span class="ico">${icon}</span>
      <span class="grow"><b>${esc(r.kind === 'buy' ? tr('Buy {what}', { what: r.title.toLowerCase() }) : r.title)}</b><small>${dueText(r.daysLeft)} · ${sub}</small></span>
    </button>
    <div class="remind-btns">
      ${r.kind === 'do' ? `<button class="primary sm" data-action="taskDone" data-id="${r.id}">${tr('Done')}</button>` : `<button class="primary sm" data-action="bought" data-id="${r.id}">${tr('Bought it')}</button>`}
      <button class="sm" data-action="later" data-kind="${r.kind}" data-id="${r.id}">${tr('Later')}</button>
    </div>
  </div>`;
}

function calendarUrl(title, every, next) {
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (ts) => { const d = new Date(ts); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`; };
  const start = Math.max(startOfDay(next), startOfDay(Date.now()));
  const recur = every % 30 === 0 ? `RRULE:FREQ=MONTHLY;INTERVAL=${every / 30}` : every % 7 === 0 ? `RRULE:FREQ=WEEKLY;INTERVAL=${every / 7}` : `RRULE:FREQ=DAILY;INTERVAL=${every}`;
  const q = new URLSearchParams({ action: 'TEMPLATE', text: title, dates: `${ymd(start)}/${ymd(start + DAY + 3600000)}`, recur, details: tr('Reminder from Wallet ({every})', { every: describeEvery(every) }) });
  return 'https://calendar.google.com/calendar/render?' + q.toString();
}

function taskRow(a) {
  const t = a.task;
  const st = a.daysLeft < 0 ? 'late' : a.daysLeft <= 1 ? 'soon' : '';
  const item = t.itemId ? itemById(t.itemId) : null;
  const actual = a.actual && Math.abs(a.actual - t.every) >= 1 ? ` · ${tr('you: {every}', { every: describeEvery(a.actual, true) })}` : '';
  return `<button class="row" data-action="task" data-id="${t.id}">
    <span class="ico">${item ? cat(item.cat).icon : '⏰'}</span>
    <span class="grow"><b>${esc(t.title)}</b><small>${tr('rule: {every}', { every: describeEvery(t.every) })}${actual}</small></span>
    <span class="right"><span class="pill ${st}">${a.daysLeft < 0 ? tr('due {when}', { when: describeWhen(a.daysLeft) }) : tr('next {when}', { when: describeWhen(a.daysLeft) })}</span>${a.bagEvery ? `<small>${tr('new {what} {every}', { what: esc(nm(item).toLowerCase() || ''), every: describeEvery(a.bagEvery, true) })}</small>` : ''}</span>
  </button>`;
}

function paydayCard() {
  const pp = payPeriod(state);
  if (!pp) {
    return `<button class="card pay pay-empty" data-action="payday"><b>💸 ${tr('Until your next paycheck')}</b><span class="muted small">${tr('Tell the app when you get paid and it shows what your regular things will cost before then. It can also spot your salary once you log it twice.')}</span><span class="link">${tr('Set my payday')} ›</span></button>`;
  }
  const fc = forecastWithBills(pp.end);
  const left = pp.income != null ? pp.income - fc.total : null;
  const spentSoFar = state.txs.filter((t) => t.type === 'expense' && t.date >= pp.start).reduce((s, t) => s + t.amount, 0);
  const len = Math.max(1, Math.round((pp.end - pp.start) / DAY));
  const gone = Math.min(1, (len - pp.daysLeft) / len);
  return `<section class="card pay">
    <div class="pay-head"><b>💸 ${tr('Until payday')}</b><button class="small link" data-action="payday">${fmtDate(pp.end, { weekday: 'short', day: 'numeric', month: 'short' })} · ${describeWhen(pp.daysLeft)}${pp.auto ? ' ' + tr('(from your salary)') : ''} ›</button></div>
    <div class="pay-track"><i style="width:${gone * 100}%"></i></div>
    <div class="pay-nums">
      <div><small>${tr('Spent since payday')}</small><b>${money(spentSoFar)}</b></div>
      <div><small>${tr('Regular costs still coming')}</small><b>${money(fc.total)}</b></div>
      ${pp.income != null ? `<div><small>${tr('Paycheck')}</small><b>${money(pp.income)}</b></div>` : ''}
    </div>
    ${fc.rows.length ? `<div class="pay-rows">${fc.rows.slice(0, 8).map((r) => `<button class="pay-row" data-action="item" data-id="${r.c.item.id}"><span>${cat(r.c.item.cat).icon} ${esc(nm(r.c.item))}${r.count > 1 ? ` <em>×${r.count}</em>` : ''}</span><small>${r.count === 1 ? fmtDate(r.firstDate) : tr('from {date}', { date: fmtDate(r.firstDate) })}</small><b>${r.cost ? money(r.cost) : '–'}</b></button>`).join('')}${fc.rows.length > 8 ? `<small class="muted">${tr('and {n} more', { n: fc.rows.length - 8 })}</small>` : ''}</div>` : `<p class="muted small">${tr('Nothing regular is due before payday.')}</p>`}
    ${left != null ? `<p class="pay-left">${tr('After regular costs, about {amt} of this paycheck is left for everything else.', { amt: `<b class="${left - spentSoFar < 0 ? 'neg' : ''}">${money(pp.income - spentSoFar - fc.total)}</b>` })}</p>` : ''}
  </section>`;
}

// ---------- Cycles ----------
function cycleRow(c) {
  const st = { overdue: 'late', soon: 'soon', ok: '' }[c.status] || '';
  const when = c.daysLeft < 0 ? tr('due {when}', { when: describeWhen(c.daysLeft) }) : tr('next {when}', { when: describeWhen(c.daysLeft) });
  return `<button class="row" data-action="item" data-id="${c.item.id}">
    <span class="ico ${catTone(c.item.cat)}">${cat(c.item.cat).icon}</span>
    <span class="grow"><b>${esc(nm(c.item))}</b><small>${describeEvery(c.every)}${c.manual ? ' · ' + tr('set by you') : c.fromTask ? ' · ' + tr('from your rule') : c.confidence ? ` · ${tr({ high: 'sure', medium: 'fairly sure', low: 'rough guess' }[c.confidence])}` : ''}</small></span>
    <span class="right"><span class="pill ${st}">${when}</span>${c.perMonth ? `<small>≈ ${money(c.perMonth)}${tr('/mo')}</small>` : ''}</span>
  </button>`;
}

function cyclesView() {
  const all = allCycles(state);
  const active = all.filter((c) => c.every).sort((a, b) => a.daysLeft - b.daysLeft);
  const learning = all.filter((c) => c.status === 'learning');
  const irregular = all.filter((c) => c.status === 'irregular' && !c.every);
  const monthly = active.reduce((s, c) => s + (c.perMonth || 0), 0);
  const tasks = state.tasks.filter((t) => t.active !== false).map((t) => analyseTask(state, t)).sort((a, b) => a.daysLeft - b.daysLeft);
  return `<div class="cols">
    <div class="col-main">
    <section class="hero small">
      <small>${tr('Your regular things cost about')}</small>
      <div class="big-num">${money(monthly)}<span class="unit"> / ${tr('month')}</span></div>
      <small>${trn(active.length, '{n} rhythm found', '{n} rhythms found')}</small>
    </section>
    ${paydayCard()}
    </div>
    <div class="col-side">
    <section class="blk"><h2>${tr('Your rules')}</h2>
    ${tasks.length ? `<div class="list">${tasks.map(taskRow).join('')}</div>` : ''}
    <button class="quick" data-action="newRule"><span>➕</span> ${tr('Add a rule')} <i>${tr('e.g. change cat sand every 8 days')}</i></button></section>
    <section class="blk"><h2>${tr('Habits & cycles')}</h2>
    ${active.length ? `<div class="list">${active.map(cycleRow).join('')}</div>` : emptyState('cycle', tr('No rhythms yet'), tr('When you buy the same thing 3 times, the app works out how often it happens.'), state.txs.length ? '' : `<div class="empty-btns"><button class="sm" data-action="demo">${tr('Try sample data')}</button></div>`)}</section>
    ${learning.length ? `<section class="blk"><h2>${tr('Learning')}</h2><p class="muted small">${tr('Bought twice. One more time and the app will know the rhythm.')}</p><div class="list">${learning.map((c) => `<button class="row" data-action="item" data-id="${c.item.id}"><span class="ico ${catTone(c.item.cat)}">${cat(c.item.cat).icon}</span><span class="grow"><b>${esc(nm(c.item))}</b><small>${tr('last {when}', { when: dayLabel(c.last).toLowerCase() })}</small></span></button>`).join('')}</div></section>` : ''}
    ${irregular.length ? `<section class="blk"><h2>${tr('No clear rhythm')}</h2><div class="list">${irregular.map((c) => `<button class="row" data-action="item" data-id="${c.item.id}"><span class="ico ${catTone(c.item.cat)}">${cat(c.item.cat).icon}</span><span class="grow"><b>${esc(nm(c.item))}</b><small>${tr('{n} times · on and off', { n: c.visits })}</small></span><span class="amt">${money(c.total)}</span></button>`).join('')}</div></section>` : ''}
    </div>
  </div>`;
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
    <div class="month-nav"><button data-action="month" data-d="-1" aria-label="${tr('Previous month')}">‹</button><button class="month-pick" data-action="pickMonth" aria-haspopup="dialog" title="${tr('Choose a month')}">${icon('calendar')}<b>${monthName(m.y, m.m)}</b><span aria-hidden="true">▾</span></button><button data-action="month" data-d="1" aria-label="${tr('Next month')}" ${isNow ? 'disabled' : ''}>›</button></div>
    <div class="kpis">
      <div class="stat"><small>${tr('Spent')}</small><b>${money(spent)}</b>${diff != null ? `<small class="${diff > 0 ? 'neg' : 'pos'}">${diff > 0 ? '▲' : '▼'} ${tr(isNowM ? '{pct}% vs same days last month' : '{pct}% vs last month', { pct: Math.abs(diff).toFixed(0) })}</small>` : ''}</div>
      <div class="stat"><small>${tr('Came in')}</small><b>${money(income)}</b><small>${tr('per day spent {amt}', { amt: money(spent / Math.max(1, daysIn)) })}</small></div>
      <button class="card cta" data-action="summary" data-y="${m.y}" data-m="${m.m}"><span class="big-emoji">🗓️</span><b>${tr('Month in review')}</b><small>${tr('tips and changes')}</small></button>
      <button class="card cta" data-action="budgets"><span class="big-emoji">🎯</span><b>${tr('Budgets')}</b><small>${Object.keys(state.settings.budgets || {}).length ? tr('{n} set', { n: Object.keys(state.settings.budgets).length }) : tr('set limits')}</small></button>
    </div>
    <div class="cols">
    <div class="col-main">
    ${monthMoneyCard(m, isNow ? new Date(m.y, m.m + 1, 0).getDate() - now.getDate() + 1 : 0)}
    ${exp.length ? `<section class="blk"><h2>${tr('Day by day')}</h2>${dayChart(exp, m, isNow ? now.getDate() : null)}</section>` : ''}
    <section class="blk"><h2>${tr('Where it went')}</h2>
    ${cats.length ? `<div class="card">${cats.map(([c, v]) => `<div class="bar"><span>${cat(c).icon} ${cat(c).name}</span><b>${money(v)}</b><i style="width:${(v / max) * 100}%"></i></div>`).join('')}</div>` : emptyState('chart', tr('No spending this month'), tr('Once you add expenses, this shows where the money went.'))}</section>
    </div>
    <div class="col-side">
    ${carCard()}
    ${pricesCard()}
    ${items.length ? `<section class="blk"><h2>${tr('Top things')}</h2><div class="list">${items.map(([id, v]) => { const it = itemById(id); return `<button class="row" data-action="item" data-id="${id}"><span class="ico ${catTone(it?.cat)}">${cat(it?.cat).icon}</span><span class="grow"><b>${esc(nm(it) || '?')}</b><small>${trn(exp.filter((x) => x.itemId === id).length, 'once', '{n} times')}</small></span><span class="amt">${money(v)}</span></button>`; }).join('')}</div></section>` : ''}
    ${(() => { const pa = priceAlerts(state).filter((p) => p.change > 0).slice(0, 5); return pa.length ? `<section class="blk"><h2>${tr('Prices going up')}</h2><div class="list">${pa.map((p) => `<button class="row" data-action="item" data-id="${p.item.id}"><span class="ico ${catTone(p.item.cat)}">${cat(p.item.cat).icon}</span><span class="grow"><b>${esc(nm(p.item))}</b><small>${tr('was {was}, now {now}', { was: money(p.was), now: money(p.now) })}</small></span><span class="pill late">+${Math.round(p.change * 100)}%</span></button>`).join('')}</div></section>` : ''; })()}
    ${(() => { const mc = monthlyCosts(state).slice(0, 8); return mc.length ? `<section class="blk"><h2>${tr('What things really cost')}</h2><div class="list">${mc.map((r) => `<button class="row" data-action="item" data-id="${r.item.id}"><span class="ico ${catTone(r.item.cat)}">${cat(r.item.cat).icon}</span><span class="grow"><b>${esc(nm(r.item))}</b><small>${tr('{amt} a year', { amt: money(r.perYear) })}</small></span><span class="right"><b class="amt">${money(r.perMonth)}</b><small>${tr('a month')}</small></span></button>`).join('')}</div></section>` : ''; })()}
    ${Object.keys(byAcc).length ? `<section class="blk"><h2>${tr('Paid with')}</h2><div class="card">${Object.entries(byAcc).map(([id, v]) => `<div class="kv"><span>${accIcon(accById(id))} ${esc(nm(accById(id)) || '?')}</span><b>${money(v)}</b></div>`).join('')}</div></section>` : ''}
    </div>
  </div>`;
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
    <div class="daychart-top"><small>${tr('Each day')}</small><small>${tr('about {amt} a day', { amt: `<b>${money(avg)}</b>` })}</small></div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${tr('Spending per day. Busiest day: {date}, {amt}. Average {avg} a day.', { date: fmtDate(new Date(m.y, m.m, busiest + 1).getTime()), amt: money(per[busiest]), avg: money(avg) })}">${bars}<line x1="0" x2="${W}" y1="${y(avg).toFixed(1)}" y2="${y(avg).toFixed(1)}" class="avg"/></svg>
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
  $$('.x', sheet).forEach((x) => x.setAttribute('aria-label', tr('Close')));
  sheet.scrollTop = 0;
  sheet.style.transform = '';
  wrap.classList.add('open');
  wrap.removeAttribute('aria-hidden');
  $$('#view, header.top, .tabs, .side').forEach((el) => el.setAttribute('inert', ''));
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
  $$('#view, header.top, .tabs, .side').forEach((el) => el.removeAttribute('inert'));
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
    typeTouched: !!tx || !!preset.type, // Spent / Got / Move chosen by hand (or an entry being changed)
    newCat: null,
    note: tx?.note || '',
    sugs: [],
    fuel: tx?.fuel ? { ...tx.fuel } : null, // the Car box: km, litres, full tank, station
    fuelOn: false,
    qty: tx?.qty || null, // size or weight, e.g. { n: 1, unit: 'kg' }
    qtyTouched: !!tx?.qty,
  };
  if (!d.accountId) d.accountId = (activeAccounts().find((a) => a.type === 'cash') || activeAccounts()[0])?.id;
  if (!d.toAccountId) d.toAccountId = activeAccounts().find((a) => a.id !== d.accountId)?.id;

  openSheet(`
    <div class="sheet-head"><h2>${tx ? tr('Edit') : tr('Add')}</h2><button class="x" data-action="close">✕</button></div>
    <div class="seg" id="seg" role="group" aria-label="${tr('Kind of entry')}">${['expense', 'income', 'transfer'].map((k) => `<button data-t="${k}">${tr({ expense: 'Spent', income: 'Got', transfer: 'Move' }[k])}</button>`).join('')}</div>
    <div class="entry">
      <input id="entry" autocomplete="off" autocapitalize="off" enterkeyhint="done" aria-label="${tr('What and how much')}" placeholder="${tr('What and how much?  e.g. sand 12')}" value="${esc(d.text)}">
      <button class="cam" data-action="scan" title="${tr('Scan a receipt')}" aria-label="${tr('Scan a receipt')}">📷</button>
    </div>
    <div id="scanPick" class="scan-pick" hidden><button class="chip" id="scanCam">📸 ${tr('Take a photo')}</button><button class="chip" id="scanPic">🖼️ ${tr('Choose pictures')}</button></div>
    <div id="scanMsg" class="muted small" role="status" aria-live="polite"></div>
    ${kuponOf(tx) ? `<div class="kupon-from"><span class="grow">🧾 <b>${tr('From a kupon')}</b>${kuponOf(tx).merchant ? ' · ' + esc(kuponOf(tx).merchant) : ''}<small>${tr('Changes here are kept. Opening the whole kupon and saving it rebuilds its entries.')}</small></span><button class="sm" id="openKupon">${tr('Open the whole kupon')}</button></div>` : ''}
    <div id="sugs" class="chips"></div>
    <div id="newCat"></div>
    <div class="amount-row"><span id="cur" aria-hidden="true"></span><input id="amount" inputmode="decimal" aria-label="${tr('Amount')}" aria-describedby="calc" placeholder="0.00" value="${d.amount ?? ''}"><output id="calc" class="calc"></output></div>
    <div id="qtyRow" class="qty-row"><input id="qty" autocomplete="off" aria-label="${tr('Size or weight, e.g. 1 kg, 500 g, 2 l, 6 pcs')}" placeholder="${tr('Size or weight (optional), e.g. 1 kg, 6 pcs')}" value="${esc(qtyText(tx?.qty))}"><output id="qtyPer" class="calc"></output></div>
    <div id="carBox" hidden></div>
    <div id="accs"></div>
    <div class="chips" id="dates">
      <button class="chip" data-day="0">${tr('Today')}</button><button class="chip" data-day="1">${tr('Yesterday')}</button>
      <label class="chip date-chip">📅 <input type="date" id="date" aria-label="${tr('Pick a date')}" max="${toInputDate(Date.now())}"></label>
    </div>
    <input id="note" class="note-in" aria-label="${tr('Note')}" placeholder="${tr('Note (optional)')}" value="${esc(tx?.type !== 'transfer' ? d.note : '')}">
    <button class="primary big" id="save">${tr('Save')}</button>
    ${tx ? `<button class="danger-link" id="del">${tr('Delete this entry')}</button>` : ''}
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
      const chip = (a, key) => `<button class="chip ${d[key] === a.id ? 'on' : ''}" data-acc="${a.id}" data-key="${key}">${accIcon(a)} ${esc(nm(a))}</button>`;
      $('#accs', root).innerHTML = d.type === 'transfer'
        ? `<p class="label">${tr('From')}</p><div class="chips">${accs.map((a) => chip(a, 'accountId')).join('')}</div><p class="label">${tr('To')}</p><div class="chips">${accs.map((a) => chip(a, 'toAccountId')).join('')}</div>`
        : `<p class="label">${d.type === 'income' ? tr('Into') : tr('Paid with')}</p><div class="chips">${accs.map((a) => chip(a, 'accountId')).join('')}</div>`;
      $$('#accs [data-acc]', root).forEach((b) => (b.onclick = () => { d[b.dataset.key] = b.dataset.acc; d.accountTouched = true; renderAccs(); }));
    };
    const renderSugs = () => {
      if (d.type === 'transfer') { $('#sugs', root).innerHTML = ''; $('#newCat', root).innerHTML = ''; entry.placeholder = tr('Amount and a note, e.g. 50 ATM'); return; }
      entry.placeholder = d.type === 'income' ? tr('What came in?  e.g. salary 1200') : tr('What and how much?  e.g. sand 12');
      const parsed = parseEntry(state, entry.value);
      d.sugs = suggest(state, parsed.text, { type: d.type });
      if (!d.pickTouched) d.pick = parsed.text && d.sugs[0] && d.sugs[0].score >= 50 ? d.sugs[0] : null;
      // Salary and other money coming in switch to "Got" by themselves, so they are never saved as spending.
      if (!d.typeTouched && d.type === 'expense' && d.pick?.cat === 'income') { d.type = 'income'; d.autoGot = true; renderSeg(); renderAccs(); entry.placeholder = tr('What came in?  e.g. salary 1200'); }
      else if (d.autoGot && d.type === 'income' && (!parsed.text || (d.pick && d.pick.cat !== 'income'))) { d.type = 'expense'; d.autoGot = false; renderSeg(); renderAccs(); entry.placeholder = tr('What and how much?  e.g. sand 12'); }
      const pickKey = (s) => s && (s.id || 'b:' + s.name);
      let list = d.sugs;
      if (d.pick && !list.some((s) => pickKey(s) === pickKey(d.pick))) list = [d.pick, ...list].slice(0, 4);
      const showNew = parsed.text && !list.some((s) => norm(s.name) === norm(parsed.text));
      $('#sugs', root).innerHTML = list.map((s, i) => `<button class="chip ${pickKey(d.pick) === pickKey(s) ? 'on' : ''}" data-sug="${i}">${cat(s.cat).icon} ${esc(nm(s))}</button>`).join('')
        + (showNew ? `<button class="chip ${!d.pick ? 'on' : ''}" data-sug="new">✨ ${tr('New: {what}', { what: esc(cap(parsed.text)) })}</button>` : '');
      $$('#sugs [data-sug]', root).forEach((b) => (b.onclick = () => {
        d.pickTouched = true;
        d.pick = b.dataset.sug === 'new' ? null : list[+b.dataset.sug];
        if (d.pick?.id && !d.accountTouched) { const ua = usualAccount(state, d.pick.id); if (ua) { d.accountId = ua; renderAccs(); } }
        renderSugs();
      }));
      if (!d.pick && parsed.text) {
        const guess = d.newCat || guessCategory(parsed.text) || 'other';
        $('#newCat', root).innerHTML = `<p class="label">${tr('Something new. What kind?')}</p><div class="chips scroll">${Object.entries(CATEGORIES).filter(([k]) => (d.type === 'income') === (k === 'income') || k === 'other').map(([k, c]) => `<button class="chip ${guess === k ? 'on' : ''}" data-cat="${k}">${c.icon} ${c.name}</button>`).join('')}</div>`;
        d.newCat = guess;
        $$('#newCat [data-cat]', root).forEach((b) => (b.onclick = () => { d.newCat = b.dataset.cat; d.newCatTouched = true; renderSugs(); }));
      } else $('#newCat', root).innerHTML = '';
      if (d.pick?.id && !d.accountTouched) { const ua = usualAccount(state, d.pick.id); if (ua && ua !== d.accountId) { d.accountId = ua; renderAccs(); } }
      renderCar(parsed.text);
    };
    // Fuel: show the Car box (km, litres, full tank, station) when the entry is fuel.
    let carBox = null;
    const renderCar = (text) => {
      const fuelish = d.type === 'expense' && (!!tx?.fuel || isFuelName(d.pick?.name || '') || (d.pick?.aliases || []).some(isFuelName) || (!d.pick && isFuelName(text || '')));
      if (fuelish && !d.fuelOn) {
        d.fuel ||= newFuel();
        carBox = mountFuelBox($('#carBox', root), d.fuel, { getDate: () => d.date, getAmount: () => evalAmount(amount.value), skipId: d.id });
      }
      if (!fuelish && d.fuelOn) { $('#carBox', root).hidden = true; carBox = null; }
      d.fuelOn = fuelish;
      $('#qtyRow', root).hidden = d.type !== 'expense' || fuelish;
    };
    // Size or weight: read from what you typed ("milk 1l 140"), or typed in its own box.
    const qtyIn = $('#qty', root);
    const showPer = () => { const p = unitPrice(evalAmount(amount.value), d.qty); $('#qtyPer', root).textContent = p ? `= ${money(p)} / ${tr({ kg: 'kg', l: 'litre', pc: 'piece' }[d.qty.unit])}` : ''; };
    qtyIn.addEventListener('input', () => { d.qty = parseQtyText(qtyIn.value); d.qtyTouched = qtyIn.value.trim() !== ''; showPer(); });

    entry.addEventListener('input', () => {
      const p = parseEntry(state, entry.value);
      if (p.amount != null && !d.amountTouched) amount.value = p.amount;
      if (p.amount == null && !d.amountTouched) amount.value = '';
      if (p.accountId) { d.accountId = p.accountId; d.accountTouched = true; renderAccs(); }
      if (p.type === 'income' && d.type !== 'income') { d.type = 'income'; renderSeg(); renderAccs(); }
      d.pickTouched = false;
      if (!d.newCatTouched) d.newCat = null;
      if (!d.qtyTouched) { d.qty = readQty(entry.value.replace(/\s+\d+(?:[.,]\d+)?\s*$/, '')); qtyIn.value = qtyText(d.qty); showPer(); }
      renderSugs();
    });
    entry.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#save', root).click(); } });
    // Little sums in the amount box: "12+3.50" shows "= 15.50".
    const showCalc = () => {
      const v = amount.value;
      const out = $('#calc', root);
      out.textContent = /[+\-*/×x÷]/.test(v.replace(/^-/, '')) && Number.isFinite(evalAmount(v)) ? '= ' + money(evalAmount(v)) : '';
    };
    amount.addEventListener('input', () => { d.amountTouched = amount.value !== ''; showCalc(); carBox?.refresh(); showPer(); });
    amount.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#save', root).click(); } });
    $$('#seg button', root).forEach((b) => (b.onclick = () => { d.type = b.dataset.t; d.typeTouched = true; d.autoGot = false; d.pickTouched = false; renderSeg(); renderAccs(); renderSugs(); }));
    $$('#dates [data-day]', root).forEach((b) => (b.onclick = () => { d.date = Date.now() - +b.dataset.day * DAY; renderDates(); carBox?.refresh(); }));
    $('#date', root).onchange = (e) => { if (e.target.value) { d.date = fromInputDate(e.target.value); renderDates(); carBox?.refresh(); } };

    // Kupon / receipt: read it and show how it splits into categories.
    $('#scanCam', root).onclick = () => { $('#scanPick', root).hidden = true; cameraKupons(); };
    $('#scanPic', root).onclick = () => { $('#scanPick', root).hidden = true; pickKupons(false); };
    $('#openKupon', root) && ($('#openKupon', root).onclick = () => openKupon(kuponOf(tx)));

    $('#save', root).onclick = () => saveEntry(d, entry.value, amount.value, $('#note', root).value);
    $('#del', root) && ($('#del', root).onclick = () => {
      // Delete straight away, with a few seconds to undo.
      const gone = state.txs.find((t) => t.id === d.id);
      state.txs = state.txs.filter((t) => t.id !== d.id);
      persist(); closeSheet(); render();
      toast(tr('Entry deleted'), { label: tr('Undo'), run: () => { if (gone && !state.txs.some((t) => t.id === gone.id)) { state.txs = [...state.txs, gone]; persist(); render(); } } });
    });

    renderSeg(); renderAccs(); renderDates();
    if (d.text) entry.dispatchEvent(new Event('input'));
    if (tx) { d.pickTouched = !!tx.itemId; d.pick = tx.itemId ? { ...itemById(tx.itemId), source: 'mine' } : null; amount.value = tx.amount; d.amountTouched = true; d.accountId = tx.accountId; renderAccs(); }
    showCalc();
    renderSugs();
    showPer();
    if (!tx) setTimeout(() => entry.focus(), 250);
  });
}

function saveEntry(d, rawText, rawAmount, note) {
  const parsed = parseEntry(state, rawText);
  const amount = evalAmount(rawAmount);
  if (!(amount > 0)) return toast(tr('How much was it? Add an amount.'));
  if (!d.accountId) return toast(tr('Pick an account.'));
  let itemId = null;
  if (d.type === 'transfer') {
    if (d.accountId === d.toAccountId) return toast(tr('Pick two different accounts.'));
  } else {
    // "milk 1l" is the item "Milk"; the size is kept on the entry.
    const text = d.type === 'expense' && d.qty && !d.fuelOn ? baseName(parsed.text) || parsed.text : parsed.text;
    let item = null;
    if (d.pick?.id) item = itemById(d.pick.id);
    else if (d.pick) {
      item = state.items.find((i) => norm(i.name) === norm(d.pick.name));
      if (!item) { item = { id: uid(), name: d.pick.name, cat: d.pick.cat, aliases: [...(d.pick.aliases || [])] }; state.items.push(item); }
    } else {
      if (!text) return toast(tr('What was it? Type a word, like "coffee".'));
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
  const old = d.id ? state.txs.find((t) => t.id === d.id) : null;
  const tx = {
    ...(old || {}), // keep links such as the kupon this entry came from
    id: d.id || uid(),
    type: d.type,
    amount: Math.round(amount * 100) / 100,
    itemId,
    accountId: d.accountId,
    toAccountId: d.type === 'transfer' ? d.toAccountId : null,
    date: d.date,
    note: d.type === 'transfer' ? (note || parsed.text || '') : note || '',
    created: old?.created || Date.now(),
  };
  if (d.fuelOn && d.fuel) {
    tx.fuel = cleanFuel({ ...d.fuel, amount: old?.fuel?.amount && old.amount === tx.amount ? old.fuel.amount : null });
    // An entry from a fuel kupon: keep the kupon's copy the same, so reopening the kupon doesn't undo it.
    const k = kuponOf(tx);
    if (k) k.fuel = { ...tx.fuel };
  } else delete tx.fuel;
  if (d.type === 'expense' && !d.fuelOn && d.qty) tx.qty = d.qty;
  else delete tx.qty;
  if (d.id) state.txs = state.txs.map((t) => (t.id === d.id ? tx : t));
  else { state.txs.push(tx); count('added'); }
  buzz(12);
  persist();
  closeSheet();
  render();
  if (itemId) {
    const c = analyseItem(state, itemById(itemId));
    if (c.every && c.visits >= 3) toast(tr('Saved. You buy {what} {every}.', { what: `<b>${esc(nm(c.item))}</b>`, every: describeEvery(c.every) }));
    else if (c.visits >= 2 && c.status !== 'irregular') {
      const gap = Math.round((startOfDay(tx.date) - (c.first ?? tx.date)) / DAY);
      toast(gap > 0 ? trn(gap, 'Saved. Last {what} was {n} day before. Learning the rhythm…', 'Saved. Last {what} was {n} days before. Learning the rhythm…', { what: `<b>${esc(nm(c.item))}</b>` }) : tr('Saved {what} {amt}', { what: `<b>${esc(nm(c.item))}</b>`, amt: money(tx.amount) }));
    } else toast(tr('Saved {what} {amt}', { what: `<b>${esc(txTitle(tx))}</b>`, amt: money(tx.amount) }));
  } else toast(tr('Saved'));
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
    <div class="sheet-head"><h2>${cat(item.cat).icon} ${esc(nm(item))}</h2><button class="x" data-action="close">✕</button></div>
    ${c.every ? `<div class="rhythm ${c.status}">
        <div><small>${tr('Rhythm')}</small><b>${describeEvery(c.every)}</b></div>
        <div><small>${tr('Next time')}</small><b>${describeWhen(c.daysLeft)}</b><small>${fmtDate(c.next, { weekday: 'short', day: 'numeric', month: 'short' })}</small></div>
        <div><small>${tr('Costs you')}</small><b>${c.perMonth ? money(c.perMonth) : '–'}</b><small>${tr('a month')}</small></div>
      </div>` : `<div class="note">${c.status === 'irregular' ? tr("You buy this on and off, so there's no clear rhythm yet.") : c.visits >= 2 ? tr('One more purchase and the app will know the rhythm.') : tr('Buy it a few times and the app will learn how often.')}</div>`}
    ${(() => { const p = priceTrend(state, id); if (p.history.length < 2) return ''; const vals = p.history.slice(-12).map((t) => t.amount); return `<div class="card price"><div class="price-top"><span><small>${tr('Price')}</small><b>${money(vals[vals.length - 1])}</b></span>${p.change != null && Math.abs(p.change) >= 0.03 ? `<span class="pill ${p.change > 0 ? 'late' : 'on'}">${p.change > 0 ? '+' : '−'}${tr('{pct}% since {date}', { pct: Math.abs(Math.round(p.change * 100)), date: fmtDate(p.since, { month: 'short', year: '2-digit' }) })}</span>` : `<span class="pill">${tr('steady')}</span>`}</div>${spark(vals)}</div>`; })()}
    <div class="stats three">
      <div class="stat"><small>${tr('Times')}</small><b>${c.visits}</b></div>
      <div class="stat"><small>${tr('Average')}</small><b>${c.avg ? money(c.avg) : '–'}</b></div>
      <div class="stat"><small>${tr('Total')}</small><b>${money(c.total)}</b></div>
    </div>
    <h3>${c.manual ? tr('Your cycle') : tr('Set the cycle yourself')}</h3>
    <div class="card form">
      <div class="inline-form">${tr('Every')} <input id="cyN" inputmode="numeric" value="${Math.round(every / unit)}"> <select id="cyU"><option value="1" ${unit === 1 ? 'selected' : ''}>${tr('days')}</option><option value="7" ${unit === 7 ? 'selected' : ''}>${tr('weeks')}</option><option value="30" ${unit === 30 ? 'selected' : ''}>${tr('months')}</option></select></div>
      <div class="inline-form">${tr('Usually costs')} <input id="cyA" inputmode="decimal" placeholder="${c.avg ? c.avg.toFixed(2) : '0'}" value="${c.manual?.amount ?? ''}"></div>
      <div class="row-btns"><button class="primary" id="cySave">${c.manual ? tr('Update') : tr('Save cycle')}</button>${c.manual ? `<button id="cyDel">${tr('Let the app decide')}</button>` : ''}</div>
    </div>
    ${c.every ? `<a class="cal-link" href="${calendarUrl(tr('Buy {what}', { what: item.name.toLowerCase() }), Math.round(c.every), c.next)}" target="_blank" rel="noopener">📅 ${tr('Add to Google Calendar')} <small>${tr('repeats {every}', { every: describeEvery(c.every) })}</small></a>` : ''}
    <h3>${tr('Details')}</h3>
    <div class="card form">
      <label>${tr("Remind me when it's due")}<select id="itRemind"><option value="auto" ${item.remind == null ? 'selected' : ''}>${remindsFor({ ...c, item: { ...item, remind: undefined } }) ? tr('Automatic (on for this one)') : tr('Automatic (off for this one)')}</option><option value="on" ${item.remind === true ? 'selected' : ''}>${tr('Always')}</option><option value="off" ${item.remind === false ? 'selected' : ''}>${tr('Never')}</option></select></label>
      <label>${tr('Name')}<input id="itName" value="${esc(item.name)}"></label>
      <label>${tr('Category')}<select id="itCat">${Object.entries(CATEGORIES).map(([k, v]) => `<option value="${k}" ${k === item.cat ? 'selected' : ''}>${v.icon} ${v.name}</option>`).join('')}</select></label>
      ${item.aliases.length ? `<p class="label">${tr('Words that mean this')}</p><div class="chips">${item.aliases.map((a, i) => `<button class="chip" data-alias="${i}">${esc(a)} ✕</button>`).join('')}</div>` : ''}
    </div>
    ${txs.length ? `<h3>${tr('History')}</h3><div class="list">${txs.map((t, i) => {
      const next = txs[i + 1];
      const gap = next ? Math.round((startOfDay(t.date) - startOfDay(next.date)) / DAY) : null;
      return `<button class="row" data-action="editTx" data-id="${t.id}"><span class="grow"><b>${dayLabel(t.date)}</b><small>${gap == null ? tr('first time') : gap === 0 ? tr('same day as the one before') : trn(gap, '{n} day after the one before', '{n} days after the one before')}</small></span><span class="amt">${money(t.amount)}</span></button>`;
    }).join('')}</div>` : ''}
    <button class="danger-link" id="itDel">${txs.length ? trn(txs.length, 'Delete “{what}” and its {n} entry', 'Delete “{what}” and its {n} entries', { what: esc(nm(item)) }) : tr('Delete “{what}”', { what: esc(nm(item)) })}</button>
  `, (root) => {
    $('#cySave', root).onclick = () => {
      const n = parseInt($('#cyN', root).value, 10);
      if (!(n > 0)) return toast(tr('How often? Enter a number.'));
      const days = n * +$('#cyU', root).value;
      const amt = parseFloat(($('#cyA', root).value || '').replace(',', '.'));
      let cy = state.cycles.find((x) => x.itemId === id);
      if (!cy) { cy = { id: uid(), itemId: id, start: Date.now() }; state.cycles.push(cy); }
      Object.assign(cy, { every: days, amount: amt > 0 ? amt : null, active: true });
      persist(); render(); openItem(id); toast(tr('Cycle saved'));
    };
    $('#cyDel', root) && ($('#cyDel', root).onclick = () => { state.cycles = state.cycles.filter((x) => x.itemId !== id); persist(); render(); openItem(id); });
    $('#itRemind', root).onchange = (e) => { const v = e.target.value; if (v === 'auto') delete item.remind; else item.remind = v === 'on'; persist(); render(); };
    $('#itName', root).onchange = (e) => { const v = e.target.value.trim(); if (v) { item.name = v; persist(); render(); } };
    $('#itCat', root).onchange = (e) => { item.cat = e.target.value; persist(); render(); openItem(id); };
    $$('[data-alias]', root).forEach((b) => (b.onclick = () => { item.aliases.splice(+b.dataset.alias, 1); persist(); openItem(id); }));
    $('#itDel', root).onclick = async () => {
      if (!(await ask(txs.length ? trn(txs.length, 'Delete {what} and its {n} entry?', 'Delete {what} and all {n} of its entries?', { what: item.name }) : tr('Delete {what}?', { what: item.name }), { ok: tr('Delete'), danger: true }))) return;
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
    <div class="sheet-head"><h2>${tr('New rule')}</h2><button class="x" data-action="close">✕</button></div>
    <div class="seg"><button data-action="newRule">${tr('Do something')}</button><button class="on">${tr('Buy or pay')}</button></div>
    <p class="muted small">${tr("For things you pay regularly, like rent, a subscription or the barber. The app reminds you when it's coming up.")}</p>
    <div class="entry"><input id="cyText" autocomplete="off" placeholder="${tr('What is it?  e.g. rent')}"></div>
    <div id="cySugs" class="chips"></div>
    <div class="card form">
      <div class="inline-form">${tr('Every')} <input id="cyN" inputmode="numeric" value="1"> <select id="cyU"><option value="1">${tr('days')}</option><option value="7">${tr('weeks')}</option><option value="30" selected>${tr('months')}</option></select></div>
      <div class="inline-form">${tr('Costs about')} <input id="cyA" inputmode="decimal" placeholder="0"></div>
      <label>${tr('Next one is on')}<input type="date" id="cyStart" value="${toInputDate(Date.now() + 30 * DAY)}"></label>
      <p class="label">${tr('Remind me')}</p>${remindChips(0)}
    </div>
    <button class="primary big" id="cySave">${tr('Save cycle')}</button>
  `, (root) => {
    const input = $('#cyText', root);
    const draw = () => {
      const sugs = suggest(state, input.value, { limit: 4 });
      if (!input.value.trim()) { $('#cySugs', root).innerHTML = ''; pick = null; return; }
      if (!pick || !sugs.includes(pick)) pick = sugs[0]?.score >= 50 ? sugs[0] : null;
      $('#cySugs', root).innerHTML = sugs.map((s, i) => `<button class="chip ${pick === s ? 'on' : ''}" data-i="${i}">${cat(s.cat).icon} ${esc(nm(s))}</button>`).join('')
        + `<button class="chip ${!pick ? 'on' : ''}" data-i="new">✨ ${esc(cap(input.value.trim()))}</button>`;
      $$('#cySugs [data-i]', root).forEach((b) => (b.onclick = () => { pick = b.dataset.i === 'new' ? null : sugs[+b.dataset.i]; $$('#cySugs .chip', root).forEach((x) => x.classList.toggle('on', x === b)); }));
    };
    input.oninput = () => { pick = null; draw(); };
    wireRemindChips(root);
    $('#cySave', root).onclick = () => {
      const text = input.value.trim();
      if (!text) return toast(tr('What is it? Type a name.'));
      const n = parseInt($('#cyN', root).value, 10);
      if (!(n > 0)) return toast(tr('How often? Enter a number.'));
      let item = pick?.id ? itemById(pick.id) : state.items.find((i) => norm(i.name) === norm(pick?.name || text));
      if (!item) {
        item = pick ? { id: uid(), name: pick.name, cat: pick.cat, aliases: [...(pick.aliases || [])] } : { id: uid(), name: cap(text), cat: guessCategory(text), aliases: [] };
        state.items.push(item);
      }
      const amt = parseFloat(($('#cyA', root).value || '').replace(',', '.'));
      const start = $('#cyStart', root).value ? fromInputDate($('#cyStart', root).value) : Date.now();
      state.cycles = state.cycles.filter((x) => x.itemId !== item.id);
      state.cycles.push({ id: uid(), itemId: item.id, every: n * +$('#cyU', root).value, amount: amt > 0 ? amt : null, start, active: true, remindBefore: +($('#remindChips .on', root)?.dataset.rb || 0) });
      persist(); closeSheet(); ui.tab = 'cycles'; render(); toast(tr('Cycle saved for {what}', { what: `<b>${esc(nm(item))}</b>` }));
    };
    setTimeout(() => input.focus(), 250);
  });
}


// ----- Rules for things you do -----
function remindChips(sel) {
  return `<div class="chips" id="remindChips">${[[0, 'On the day'], [1, '1 day before'], [2, '2 days before']].map(([v, n]) => `<button class="chip ${+sel === v ? 'on' : ''}" data-rb="${v}">${tr(n)}</button>`).join('')}</div>`;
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
    <div class="sheet-head"><h2>${t ? tr('Edit rule') : tr('New rule')}</h2><button class="x" data-action="close">✕</button></div>
    ${t ? '' : `<div class="seg"><button class="on">${tr('Do something')}</button><button data-action="newCycle">${tr('Buy or pay')}</button></div>`}
    <p class="muted small">${tr('A reminder for something you do regularly. Link it to what it uses up, and the app works out how often you need to buy more.')}</p>
    <div class="entry"><input id="ruTitle" autocomplete="off" placeholder="${tr('e.g. Change cat sand')}" value="${esc(t?.title || '')}"></div>
    <div class="card form">
      <div class="inline-form">${tr('Every')} <input id="ruN" inputmode="numeric" value="${Math.round(every / unit)}"> <select id="ruU"><option value="1" ${unit === 1 ? 'selected' : ''}>${tr('days')}</option><option value="7" ${unit === 7 ? 'selected' : ''}>${tr('weeks')}</option><option value="30" ${unit === 30 ? 'selected' : ''}>${tr('months')}</option></select></div>
      ${t ? '' : `<label>${tr('Next time is on')}<input type="date" id="ruStart" value="${toInputDate(Date.now() + 8 * DAY)}"></label>`}
      <p class="label">${tr('Remind me')}</p>${remindChips(t?.remindBefore || 0)}
    </div>
    <h3>${tr('Uses up something you buy?')}</h3>
    <div id="ruLink" class="chips"></div>
    <div id="ruPer" class="card form"></div>
    <button class="primary big" id="ruSave">${t ? tr('Save') : tr('Add rule')}</button>
    ${t ? `<button class="danger-link" id="ruDel">${tr('Delete this rule')}</button>` : ''}
  `, (root) => {
    const title = $('#ruTitle', root);
    wireRemindChips(root);
    const drawPer = () => {
      $('#ruPer', root).hidden = !link;
      if (!link) return;
      const a = t ? analyseTask(state, { ...t, perItem: 0, itemId: link.id }) : null;
      $('#ruPer', root).innerHTML = `<div class="inline-form">${tr('Each {what} you buy lasts {input} times', { what: esc(nm(link).toLowerCase()), input: `<input id="ruPerN" inputmode="decimal" value="${t?.perItem || ''}" placeholder="${a?.perBag ? a.perBag : '?'}">` })}</div>
        <p class="muted small">${a?.perBagLearned ? tr('From your history it lasts about {n} times.', { n: a.perBag }) : tr('Leave it empty and the app will learn it from when you buy it.')}</p>`;
    };
    const drawLink = () => {
      const sugs = suggest(state, title.value.replace(/^(change|clean|refill|replace|buy|pay|do|ndrro|ndërro|nderro|pastro|mbush|zëvendëso|zevendeso|bli|paguaj|bëj|bej)\s+/i, ''), { limit: 3 }).filter((x) => x.cat !== 'income');
      // Only link on its own to things you have actually bought; otherwise let you choose.
      const bought = new Set(state.txs.map((x) => x.itemId));
      if (!linkTouched) link = sugs[0] && sugs[0].score >= 50 && sugs[0].id && bought.has(sugs[0].id) ? sugs[0] : null;
      const key = (x) => x && (x.id || 'b:' + x.name);
      let list = sugs;
      if (link && !list.some((x) => key(x) === key(link))) list = [link, ...list].slice(0, 3);
      $('#ruLink', root).innerHTML = list.map((x, i) => `<button class="chip ${key(link) === key(x) ? 'on' : ''}" data-i="${i}">${cat(x.cat).icon} ${esc(nm(x))}</button>`).join('') + `<button class="chip ${!link ? 'on' : ''}" data-i="none">${tr('No')}</button>`;
      $$('#ruLink [data-i]', root).forEach((b) => (b.onclick = () => { linkTouched = true; link = b.dataset.i === 'none' ? null : list[+b.dataset.i]; drawLink(); }));
      drawPer();
    };
    title.oninput = () => { if (!t) linkTouched = false; drawLink(); };
    drawLink();
    $('#ruSave', root).onclick = () => {
      const name = title.value.trim();
      if (!name) return toast(tr('What is the rule? e.g. "Change cat sand"'));
      const n = parseInt($('#ruN', root).value, 10);
      if (!(n > 0)) return toast(tr('How often? Enter a number.'));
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
      persist(); closeSheet(); ui.tab = 'cycles'; render(); toast(t ? tr('Rule saved') : tr("Rule added. I'll remind you {every}.", { every: describeEvery(data.every) }));
    };
    $('#ruDel', root) && ($('#ruDel', root).onclick = async () => {
      if (!(await ask(tr('Delete the rule "{what}"?', { what: t.title }), { ok: tr('Delete'), danger: true }))) return;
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
      <div><small>${tr('Your rule')}</small><b>${describeEvery(t.every)}</b></div>
      <div><small>${tr('You actually')}</small><b>${a.actual ? describeEvery(a.actual) : '–'}</b><small>${a.actual ? '' : tr('after 3 times')}</small></div>
      <div><small>${tr('Next time')}</small><b>${describeWhen(a.daysLeft)}</b><small>${fmtDate(a.next, { weekday: 'short', day: 'numeric', month: 'short' })}</small></div>
    </div>
    <div class="row-btns spaced"><button class="primary" id="tkDone">✓ ${tr('Done today')}</button><label class="chip date-chip">${tr('Done another day')} <input type="date" id="tkPast" max="${toInputDate(Date.now())}"></label></div>
    ${item ? `<h3>${cat(item.cat).icon} ${esc(nm(item))}</h3><div class="card">
      ${a.perBag ? `<p class="tight">${tr('Each {what} you buy lasts about {n}', { what: esc(nm(item).toLowerCase()), n: `<b>${tr('{n} times', { n: a.perBag })}</b>` })} ${a.perBagLearned ? tr('(learned from your history)') : tr('(you set this)')}.</p>
        <p class="tight">${tr('At {every}, you need a new one {every2}', { every: describeEvery(t.every), every2: `<b>${tr('about {every}', { every: describeEvery(a.bagEvery) })}</b>` })}${price ? `, ${tr('about {amt} a month', { amt: `<b>${money((price * 30.44) / a.bagEvery)}</b>` })}` : ''}.</p>
        ${ic?.next ? `<p class="tight">${tr('Next purchase: {when} ({date}).', { when: `<b>${describeWhen(ic.daysLeft)}</b>`, date: fmtDate(ic.next) })}</p>` : ''}`
      : `<p class="tight muted">${tr('Keep marking it done and logging when you buy {what}. After a couple of purchases the app knows how long one lasts.', { what: esc(nm(item).toLowerCase()) })}</p>`}
    </div>` : ''}
    <a class="cal-link" href="${calendarUrl(t.title, t.every, a.next)}" target="_blank" rel="noopener">📅 ${tr('Add to Google Calendar')} <small>${tr('repeats {every}, for a reminder that always goes off', { every: describeEvery(t.every) })}</small></a>
    ${log.length ? `<h3>${tr('Done')}</h3><div class="list">${log.slice(0, 30).map((d, i) => { const prev = log[i + 1]; const gap = prev ? Math.round((startOfDay(d) - startOfDay(prev)) / DAY) : null; return `<div class="row"><span class="grow"><b>${dayLabel(d)}</b><small>${gap == null ? tr('first time') : trn(gap, '{n} day after the one before', '{n} days after the one before')}</small></span><button class="x" data-log="${d}" aria-label="${tr('Remove')}">✕</button></div>`; }).join('')}</div>` : ''}
    <button class="link" id="tkEdit">${tr('Edit rule')}</button>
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
  toast(tr('Done. Next time {when} ({date}).', { when: describeWhen(a.daysLeft), date: fmtDate(a.next) }));
}

function snooze(kind, id) {
  const until = startOfDay(Date.now()) + DAY;
  if (kind === 'do') { const t = state.tasks.find((x) => x.id === id); if (t) t.snoozeUntil = until; }
  else {
    const cy = state.cycles.find((c) => c.itemId === id && c.active !== false);
    if (cy) cy.snoozeUntil = until; else { const it = itemById(id); if (it) it.snoozeUntil = until; }
  }
  persist(); render(); toast(tr("OK, I'll remind you tomorrow."));
}

// ----- Payday -----
function openPayday() {
  const p = state.settings.payday || { mode: 'auto' };
  const auto = payPeriod({ ...state, settings: { ...state.settings, payday: { mode: 'auto' } } });
  let mode = p.mode;
  openSheet(`
    <div class="sheet-head"><h2>${tr('Payday')}</h2><button class="x" data-action="close">✕</button></div>
    <p class="muted small">${tr("The app uses this to show what's due before your next paycheck.")}</p>
    <div class="seg" id="pdSeg"><button data-m="auto">${tr('Spot it')}</button><button data-m="monthly">${tr('Monthly')}</button><button data-m="every">${tr('Every few weeks')}</button></div>
    <div class="card form" id="pdBody"></div>
    <button class="primary big" id="pdSave">${tr('Save')}</button>
  `, (root) => {
    const draw = () => {
      $$('#pdSeg button', root).forEach((b) => b.classList.toggle('on', b.dataset.m === mode));
      $('#pdBody', root).innerHTML = mode === 'auto'
        ? `<p class="tight">${auto ? tr('Found it: your {what} comes {when}. Next one {next}.', { what: esc(nm(auto.salaryItem).toLowerCase() || tr('income')), when: auto.rule.mode === 'monthly' ? tr('around day {n} of each month', { n: auto.rule.day }) : describeEvery(auto.rule.days), next: describeWhen(auto.daysLeft) }) : tr('Log your salary when it comes in (tap ＋, then Got). After two paychecks the app knows your payday.')}</p>`
        : mode === 'monthly'
          ? `<div class="inline-form">${tr('On day {input} of each month', { input: `<input id="pdDay" inputmode="numeric" value="${p.day || auto?.rule.day || 1}">` })}</div>`
          : `<div class="inline-form">${tr('Every {input} weeks', { input: `<input id="pdDays" inputmode="numeric" value="${(p.days || 14) / 7}">` })}</div><label>${tr('Last payday was')}<input type="date" id="pdStart" value="${toInputDate(p.start || Date.now())}" max="${toInputDate(Date.now())}"></label>`;
    };
    $$('#pdSeg button', root).forEach((b) => (b.onclick = () => { mode = b.dataset.m; draw(); }));
    draw();
    $('#pdSave', root).onclick = () => {
      if (mode === 'monthly') {
        const day = parseInt($('#pdDay', root).value, 10);
        if (!(day >= 1 && day <= 31)) return toast(tr('Enter a day between 1 and 31.'));
        state.settings.payday = { mode, day };
      } else if (mode === 'every') {
        const w = parseInt($('#pdDays', root).value, 10);
        if (!(w > 0)) return toast(tr('How many weeks?'));
        state.settings.payday = { mode, days: w * 7, start: fromInputDate($('#pdStart', root).value) };
      } else state.settings.payday = { mode: 'auto' };
      persist(); closeSheet(); render(); toast(tr('Payday saved'));
    };
  });
}

// ----- Notifications -----
function withTimeout(promise, ms) { return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]); }

async function enableNotifications() {
  if (isIOS() && !isInstalled()) return toast(tr('On iPhone, add Wallet to your Home Screen first (Share ⬆︎ → Add to Home Screen), then turn notifications on from there.'));
  if (!('Notification' in window) || !('serviceWorker' in navigator)) return toast(tr("This browser can't show notifications. Use “Add to Google Calendar” on a rule instead."));
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return toast(tr('Notifications are blocked. Allow them for this app in Chrome, then try again.'));
  state.settings.notify = true;
  persist();
  let periodic = false;
  try {
    const reg = await withTimeout(navigator.serviceWorker.ready, 3000);
    if ('periodicSync' in reg) { await reg.periodicSync.register('wallet-reminders', { minInterval: 12 * 3600 * 1000 }); periodic = true; }
    reg.active?.postMessage('check-reminders');
  } catch {}
  openSettings();
  toast(periodic ? tr('Notifications on. Your phone checks for due reminders about once a day.') : isIOS() ? tr('Notifications on. iPhones only let Wallet check when you open it, so also add your rules to Google Calendar for nudges while it is closed.') : tr('Notifications on. Install the app on your phone so it can notify you while closed.'));
}

async function disableNotifications() {
  state.settings.notify = false;
  persist();
  await store.putDigest(null);
  try { const reg = await withTimeout(navigator.serviceWorker.ready, 2000); await reg.periodicSync?.unregister('wallet-reminders'); } catch {}
  openSettings();
  toast(tr('Notifications off'));
}

// ----- Accounts -----
function openAccount(id) {
  const a = id ? accById(id) : { id: null, name: '', type: 'card', start: 0 };
  const bal = id ? balances()[id] : 0;
  let type = a.type;
  openSheet(`
    <div class="sheet-head"><h2>${id ? esc(nm(a)) : tr('New account')}</h2><button class="x" data-action="close">✕</button></div>
    <div class="seg" id="aType">${Object.entries(ACC_TYPES).map(([k, v]) => `<button data-t="${k}">${v.icon} ${v.name}</button>`).join('')}</div>
    <div class="card form">
      <label>${tr('Name')}<input id="aName" value="${esc(a.name)}" placeholder="${tr('e.g. Visa, Wallet, Savings')}"></label>
      <label>${tr('Balance right now')}<input id="aBal" inputmode="decimal" value="${Math.round(bal * 100) / 100}"></label>
    </div>
    <button class="primary big" id="aSave">${tr('Save')}</button>
    ${id ? `<button class="link" id="aHist">${tr('See its entries')}</button><button class="danger-link" id="aArch">${tr('Hide this account')}</button>` : ''}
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
      persist(); closeSheet(); render(); toast(tr('Account saved'));
    };
    if (id) {
      $('#aHist', root).onclick = () => { ui.accFilter = id; ui.tab = 'history'; closeSheet(); render(); };
      $('#aArch', root).onclick = async () => {
        if (activeAccounts().length <= 1) return toast(tr('You need at least one account.'));
        if (!(await ask(tr('Hide {what}? Its past entries stay in your history.', { what: a.name }), { ok: tr('Hide') }))) return;
        a.archived = true; persist(); closeSheet(); render();
      };
    }
  });
}

// ----- Language -----
// A small English / Shqip switch for the lock and welcome screens (before the data is open).
function langSwitch() {
  return `<div class="lang-switch" role="group" aria-label="${tr('Language')}">${LANGS.map(([v, n]) => `<button class="chip ${getLang() === v ? 'on' : ''}" data-lang="${v}" lang="${v}">${n}</button>`).join('')}</div>`;
}
function changeLang(lang) {
  setLang(lang);
  if (state) {
    persist();
    const reopen = $('#sheetWrap.open') ? true : false;
    startApp();
    if (reopen) openSettings();
  } else if ($('.onboard')) showOnboarding();
  else if ($('.lock')) showLock();
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-lang]');
  if (b) { e.preventDefault(); changeLang(b.dataset.lang); }
});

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
  if (ui.installEvt) return `<button class="row" id="sInstall"><span class="ico">📲</span><span class="grow"><b>${tr('Install the app')}</b><small>${tr('Opens full screen from your home screen and works offline')}</small></span></button>`;
  if (isIOS()) return `<div class="row static"><span class="ico">📲</span><span class="grow"><b>${tr('Add to Home Screen')}</b><small>${tr('In Safari, tap the Share button {icon}, then “Add to Home Screen”. Wallet then opens full screen like an app.', { icon: '<span aria-hidden="true">⬆︎</span>' })}</small></span></div>`;
  return '';
}

async function installApp() {
  const evt = ui.installEvt;
  if (!evt) return;
  ui.installEvt = null;
  evt.prompt();
  const { outcome } = await evt.userChoice.catch(() => ({}));
  if (outcome === 'accepted') { count('installs'); persist(); toast(tr('Installed. Find Wallet on your home screen.')); }
  render();
  if ($('#sheetWrap.open') && $('#sInstall')) openSettings();
}

function usageText() {
  const u = state.usage || {};
  const n = (k) => u[k] || 0;
  const parts = [trn(n('opens'), 'Opened {n} time', 'Opened {n} times'), trn(n('added'), '{n} entry typed', '{n} entries typed')];
  if (n('repeats')) parts.push(trn(n('repeats'), '{n} one-tap repeat', '{n} one-tap repeats'));
  if (n('scans')) parts.push(tr('{n} receipts scanned, {m} read', { n: n('scans'), m: n('scansFound') }));
  if (n('imported')) parts.push(tr('{n} imported from the bank', { n: n('imported') }));
  return `${parts.join(' · ')}. ${tr('Counted since {date}, only on this device.', { date: fmtDate(u.since || Date.now(), { day: 'numeric', month: 'short', year: 'numeric' }) })}`;
}

// A one-time card on the home screen that explains how to install on iPhone, or offers
// the install button on Android.
function installCard() {
  if (isInstalled() || state.settings.installHidden || state.txs.length < 3) return '';
  if (ui.installEvt) return `<div class="card nudge"><span class="grow"><b>${tr('Put Wallet on your home screen')}</b><small>${tr('It opens full screen, works offline and can remind you when things are due.')}</small></span><div class="remind-btns"><button class="primary sm" data-action="install">${tr('Install')}</button><button class="sm" data-action="installHide">${tr('Not now')}</button></div></div>`;
  if (isIOS()) return `<div class="card nudge"><span class="grow"><b>${tr('Add Wallet to your Home Screen')}</b><small>${tr('Tap the Share button {icon} at the bottom of Safari, then “Add to Home Screen”. It then opens full screen, like an app.', { icon: '<span aria-hidden="true">⬆︎</span>' })}</small></span><div class="remind-btns"><button class="sm" data-action="installHide">${tr('Got it')}</button></div></div>`;
  return '';
}

// ----- Settings -----
function openSettings() {
  const hasDemo = state.txs.some((t) => t.demo);
  openSheet(`
    <div class="sheet-head"><h2>${tr('Settings')}</h2><button class="x" data-action="close">✕</button></div>
    <h3>${tr('Accounts')}</h3>
    <div class="list">${activeAccounts().map((a) => `<button class="row" data-action="editAccount" data-id="${a.id}"><span class="ico">${accIcon(a)}</span><span class="grow"><b>${esc(nm(a))}</b><small>${ACC_TYPES[a.type]?.name}</small></span><span class="amt">${money(balances()[a.id])}</span></button>`).join('')}
      <button class="row" data-action="newAccount"><span class="ico">➕</span><span class="grow"><b>${tr('Add account')}</b><small>${tr('another card, savings, …')}</small></span></button></div>
    <h3>${tr('General')}</h3>
    <div class="card form">
      <label>${tr('Language')}<select id="sLang">${LANGS.map(([v, n]) => `<option value="${v}" ${getLang() === v ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <label>${tr('Currency')}<select id="sCur">${CURRENCIES.map((c) => `<option ${c === state.settings.currency ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
      <label>${tr('Look')}<select id="sTheme">${[['system', 'Same as my phone'], ['light', 'Light'], ['dark', 'Dark']].map(([v, n]) => `<option value="${v}" ${state.settings.theme === v ? 'selected' : ''}>${tr(n)}</option>`).join('')}</select></label>
      <label>${tr('Receipt language')}<select id="sRcpt">${[['sqi', 'Albanian and English'], ['hun', 'Hungarian and English']].map(([v, n]) => `<option value="${v}" ${state.settings.receiptLang === v ? 'selected' : ''}>${tr(n)}</option>`).join('')}</select></label>
      ${USE_PIN ? `<label>${tr('Lock the app when I leave it for')}<select id="sLock">${[[0, 'right away'], [1, '1 minute'], [5, '5 minutes'], [15, '15 minutes']].map(([v, n]) => `<option value="${v}" ${+state.settings.autoLockMin === v ? 'selected' : ''}>${tr(n)}</option>`).join('')}</select></label>` : ''}
    </div>
    <h3>${tr('Reminders')}</h3>
    <div class="list">
      <button class="row" id="sPay"><span class="ico">💸</span><span class="grow"><b>${tr('Payday')}</b><small>${(() => { const pp = payPeriod(state); return pp ? `${tr('next {when}', { when: fmtDate(pp.end) })}${pp.auto ? ' ' + tr('(spotted from your salary)') : ''}` : tr('not set yet'); })()}</small></span></button>
      <button class="row" id="sNotify"><span class="ico">🔔</span><span class="grow"><b>${tr('Phone notifications')}</b><small>${state.settings.notify ? tr('On. Reminder names and dates are kept readable on this phone so it can notify you while the app is locked.') : tr('Off. Turn on to get a daily nudge when something is due.')}</small></span><span class="pill ${state.settings.notify ? 'on' : ''}">${state.settings.notify ? tr('On') : tr('Off')}</span></button>
    </div>
    <h3>${tr('Money')}</h3>
    <div class="list">
      <button class="row" data-action="bills"><span class="ico">💡</span><span class="grow"><b>${tr('Bills')}</b><small>${state.bills?.length ? trn(state.bills.length, '{n} bill, each with its due day', '{n} bills, each with its due day') : tr('Rent, phone, internet, with the day they are due')}</small></span></button>
      <button class="row" data-action="budgets"><span class="ico">🎯</span><span class="grow"><b>${tr('Budgets')}</b><small>${Object.keys(state.settings.budgets || {}).length ? trn(Object.keys(state.settings.budgets).length, '{n} category with a limit', '{n} categories with a limit') : tr('Set a monthly limit per category')}</small></span></button>
      <button class="row" data-action="import"><span class="ico">🏦</span><span class="grow"><b>${tr('Import bank statement')}</b><small>${tr('A CSV file from your bank')}</small></span></button>
      <button class="row" data-action="importKupons"><span class="ico">🧾</span><span class="grow"><b>${tr('Import kupons')}</b><small>${tr('Kupons already read, from a file')}</small></span></button>
    </div>
    <h3>${tr('Security & backup')}</h3>
    <div class="list">
      <button class="row" id="sPinOn"><span class="ico">🔒</span><span class="grow"><b>${tr('App lock')}</b><small>${!USE_PIN ? tr('Off. Anyone holding your unlocked phone can open the app.') : LOCK_KIND === 'pattern' ? tr('Pattern. You draw it when the app opens.') : tr('PIN. You type it when the app opens.')}</small></span><span class="pill">${!USE_PIN ? tr('Off') : LOCK_KIND === 'pattern' ? tr('Pattern') : tr('PIN')}</span></button>
      ${USE_PIN ? `<button class="row" id="sPin"><span class="ico">🔑</span><span class="grow"><b>${LOCK_KIND === 'pattern' ? tr('Change pattern') : tr('Change PIN')}</b></span></button>` : ''}
      <button class="row" id="sBackup"><span class="ico">💾</span><span class="grow"><b>${tr('Back up now')}</b><small>${state.settings.lastBackup ? tr('Last backup {when}.', { when: dayLabel(state.settings.lastBackup).toLowerCase() }) + ' ' : ''}${USE_PIN ? (LOCK_KIND === 'pattern' ? tr('Encrypted, only your pattern opens it. Send it to Google Drive.') : tr('Encrypted, only your PIN opens it. Send it to Google Drive.')) : tr('Send it to Google Drive to keep it safe.')}</small></span></button>
      <button class="row" id="sRestore"><span class="ico">📂</span><span class="grow"><b>${tr('Restore a backup')}</b><small>${tr('Replaces what is on this device')}</small></span></button>
      <button class="row" id="sCsv"><span class="ico">📄</span><span class="grow"><b>${tr('Export to spreadsheet')}</b><small>${tr('CSV file, not encrypted')}</small></span></button>
    </div>
    <h3>${tr('Try it out')}</h3>
    <div class="list">
      ${hasDemo ? `<button class="row" id="sDemoOff"><span class="ico">🧹</span><span class="grow"><b>${tr('Remove sample data')}</b></span></button>` : `<button class="row" data-action="demo"><span class="ico">🧪</span><span class="grow"><b>${tr('Add sample data')}</b><small>${tr('5 months of made-up entries, to see cycles')}</small></span></button>`}
    </div>
    <h3>${tr('App')}</h3>
    <div class="list">
      ${installRow()}
      <div class="row static"><span class="ico">📊</span><span class="grow"><b>${tr('Your usage')}</b><small>${usageText()}</small></span></div>
    </div>
    <button class="danger-link" id="sWipe">${tr('Erase everything on this device')}</button>
    <p class="muted small center">Wallet · ${tr('your data never leaves this device')}<br>v${APP_VERSION}${window.WALLET_TEST ? ' · ' + tr('test copy') : ''}</p>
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
    $('#sLock', root) && ($('#sLock', root).onchange = (e) => { state.settings.autoLockMin = +e.target.value; persist(); });
    $('#sTheme', root).onchange = (e) => { setTheme(e.target.value); };
    $('#sLang', root).onchange = (e) => { changeLang(e.target.value); };
    $('#sRcpt', root).onchange = (e) => { state.settings.receiptLang = e.target.value; persist(); toast(e.target.value === 'hun' ? tr('Receipts will be read in Hungarian and English') : tr('Receipts will be read in Albanian and English')); };
    $('#sInstall', root) && ($('#sInstall', root).onclick = installApp);
    $('#sPinOn', root).onclick = async () => {
      const kind = await pickLockKind(USE_PIN);
      if (!kind) return;
      if (kind !== 'off') { closeSheet(); return setLock(kind, USE_PIN && kind === LOCK_KIND); }
      if (!(await ask(tr('Switch off the lock? The app will open without it, and backups will not be locked.'), { ok: tr('Switch off'), danger: true }))) return;
      state.settings.pinOff = true;
      await store.removePin(state);
      USE_PIN = false;
      startApp();
      toast(tr('Lock switched off'));
    };
    $('#sPin', root) && ($('#sPin', root).onclick = () => {
      closeSheet();
      setLock(LOCK_KIND, true);
    });
    $('#sBackup', root).onclick = backupNow;
    $('#sRestore', root).onclick = () => $('#restoreIn', root).click();
    $('#restoreIn', root).onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      e.target.value = '';
      const text = await f.text();
      let needsPin = true;
      try { needsPin = !store.parseBackup(text).state; } catch {}
      // Older backups are locked with the PIN that was in use when they were made.
      // A backup locked with a pattern opens with its dot numbers: 1 2 3 on the top row, 7 8 9 at the bottom.
      const pin = needsPin ? await ask(tr('Enter the PIN that was used when this backup was made.\nIf it was a pattern, type its dots in order as numbers: 1 2 3 on the top row, 7 8 9 on the bottom row.'), { ok: tr('Open backup'), input: tr('PIN or pattern numbers') }) : '';
      if (needsPin && !pin) return;
      try {
        let restored;
        try { restored = await store.readBackup(text, pin); } catch (e1) { if (!needsPin) throw e1; restored = await store.readBackup(text, 'pattern:' + pin.replace(/\D/g, '')); }
        restored = migrate(restored);
        if (!(await ask(tr('Restore {n} entries? What is on this device now will be replaced.', { n: restored.txs.length }), { ok: tr('Restore'), danger: true }))) return;
        state = restored; persist(); closeSheet(); render(); toast(USE_PIN ? (LOCK_KIND === 'pattern' ? tr('Backup restored. Your pattern stays the same.') : tr('Backup restored. Your PIN stays the same.')) : tr('Backup restored.'));
      } catch (err) {
        toast(err.message?.includes('Wallet') ? tr(err.message) : tr('Wrong PIN, wrong pattern or damaged file.'));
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
      persist(); closeSheet(); render(); toast(tr('Sample data removed'));
    });
    $('#sWipe', root).onclick = async () => {
      if (!(await ask(tr('Erase all your entries, accounts and settings on this device? This cannot be undone.'), { ok: tr('Erase everything'), danger: true }))) return;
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
  series(tr('Cat sand'), 'pets', 21, 3, 11, 'card', ['sand', 'litter'], 0.25);
  series(tr('Cat food'), 'pets', 10, 2, 18, 'card', []);
  series(tr('Barber'), 'care', 35, 5, 15, 'cash', ['haircut']);
  series(tr('Groceries'), 'groceries', 4, 2, 38, 'card', []);
  series(tr('Coffee'), 'coffee', 1.5, 1, 1.6, 'cash', []);
  series(tr('Fuel'), 'transport', 11, 3, 55, 'card', []);
  series(tr('Rent'), 'home', 30.4, 0.5, 450, 'bank', []);
  series(tr('Salary'), 'income', 30.4, 0.5, 1500, 'bank', []);
  series(tr('Pizza'), 'eating', 9, 7, 14, 'cash', []);
  // Move money around like a real month: bank tops up the card and cash.
  const move = (every, amount, toType) => {
    for (let t = now - 150 * DAY + 2 * DAY; t < now; t += every * DAY) {
      state.txs.push({ id: uid(), type: 'transfer', amount, itemId: null, accountId: acc('bank'), toAccountId: acc(toType), date: Math.round(t), note: toType === 'cash' ? tr('ATM') : tr('Top up'), created: Math.round(t), demo: true });
    }
  };
  move(30.4, 480, 'card');
  const sandId = state.items.find((i) => i.name === tr('Cat sand'))?.id;
  if (sandId && !state.tasks.some((t) => t.itemId === sandId)) {
    const log = [];
    for (let t = now - 150 * DAY + 3 * DAY; t < now - 2 * DAY; t += (7 + Math.round(rnd() * 2)) * DAY) log.push(Math.round(t));
    state.tasks.push({ id: uid(), title: tr('Change cat sand'), every: 8, itemId: sandId, perItem: null, remindBefore: 0, active: true, start: now, log, demo: true });
  }
  move(7, 45, 'cash');
  state.settings.budgets = { ...(state.settings.budgets || {}), groceries: 220, eating: 60, coffee: 40 };
  persist(); closeSheet(); render(); toast(tr('Sample data added. Open <b>Cycles</b> to see what it found.'));
}

// ---------- Global actions ----------
const actions = {
  ...billActions,
  add: () => openEntry(),
  close: closeSheet,
  editTx: (el) => openEntry(state.txs.find((t) => t.id === el.dataset.id)),
  scanKupons: () => cameraKupons(),
  item: (el) => openItem(el.dataset.id),
  newCycle: openNewCycle,
  newRule: () => openRule(),
  repeat: (el) => repeatPurchase(el.dataset.id),
  budgets: openBudgets,
  car: () => openCar(),
  prices: () => openPrices(),
  product: (el) => openProduct(el.dataset.key),
  summary: (el) => openSummary(+el.dataset.y, +el.dataset.m),
  countStart: () => { state.settings.countStart = state.settings.countStart === false; persist(); render(); },
  monthEnd: (el) => openMonthEnd(+el.dataset.y, +el.dataset.m),
  fixSalary: () => applyEntryFix('salary'),
  fixFuel: () => applyEntryFix('fuel'),
  fixLeave: (el) => { const ids = entryFixes()[el.dataset.kind].map((t) => t.id); state.settings.fixLeft = [...(state.settings.fixLeft || []), ...ids]; persist(); render(); },
  monthKeep: (el) => { (state.settings.monthEnd ||= {})[el.dataset.key] = 'kept'; persist(); render(); toast(tr('Kept for this month')); },
  backup: backupNow,
  install: installApp,
  installHide: () => { state.settings.installHidden = true; persist(); render(); },
  backupLater: () => { state.settings.backupNudgeUntil = Date.now() + 7 * DAY; persist(); render(); },
  import: openImport,
  importKupons: () => openKuponImport(),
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
  pickMonth: () => openMonthPicker({ current: ui.month, onPick: (m) => { ui.month = m; render(); } }),
  pickHistMonth: () => openMonthPicker({ current: ui.histMonth, allowAll: true, onPick: (m) => { ui.histMonth = m; render(); } }),
  clearHistMonth: () => { ui.histMonth = null; render(); },
  openMonth: (el) => { ui.month = { y: +el.dataset.y, m: +el.dataset.m }; if (ui.tab === 'insights') render(); else goTab('insights'); },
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
  if (USE_PIN && state && ui.hiddenAt && Date.now() - ui.hiddenAt >= (state.settings.autoLockMin || 0) * 60000) lockApp();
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
    $('#app').innerHTML = `<div class="onboard"><h1>${tr('Not supported')}</h1><p>${tr('This browser cannot keep your data safe. Please open the app over https in Chrome.')}</p></div>`;
    return;
  }
  if (await store.hasVault()) {
    let opened = false;
    if (await store.hasAutoKey()) {
      try {
        state = migrate(await store.unlockNoPin());
        opened = true;
        USE_PIN = false;
        startApp();
        // The live app was opened before it had a PIN: ask for one now, unless the PIN was
        // switched off on purpose in Settings.
        if (!window.WALLET_TEST && !state.settings.pinOff) askForPin();
      } catch {}
    }
    if (!opened) { USE_PIN = true; LOCK_KIND = await store.getLockKind(); showLock(); }
  } else showOnboarding();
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
      else toast(tr('A new version of Wallet is ready.'), { label: tr('Reload'), run: reload });
    });
  }
})();
