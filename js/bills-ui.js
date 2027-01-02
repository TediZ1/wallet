// Screens for bills: the Bills card on Home, the Bills sheet, adding or changing a bill, and Paid.
// The sums are in bills.js. Paying a bill saves a normal expense, so it shows in Recent, History
// and Insights like anything else, and can be changed or deleted there.
import { SQ, tr, formatDate } from './i18n.js';
import { norm, suggest, usualAccount, describeWhen } from './brain.js';
import { bills, monthBills, unpaidBills, billKey } from './bills.js';
import { shownName } from './dictionary.js';

let ctx = null;
export function initBillsUI(c) { ctx = c; }
const st = () => ctx.getState();
const esc = (s) => ctx.esc(s);
const shortDate = (ts) => formatDate(ts, { day: 'numeric', month: 'short' });
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const thisMonth = () => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() }; };
const SUGGESTED = ['Rent', 'Electricity', 'Water bill', 'Internet', 'Phone', 'Netflix'];

const billIcon = (b) => ctx.cat(ctx.itemById(b.itemId)?.cat || 'bills').icon;
const billName = (b) => shownName(b.name) || b.name;

function statusPill(r) {
  if (r.status === 'paid') return `<span class="pill paid">✓ ${tr('paid {date}', { date: shortDate(r.tx.date) })}</span>`;
  if (r.status === 'skipped') return `<span class="pill">${tr('not this month')}</span>`;
  if (r.status === 'late') return `<span class="pill late">${tr('due {when}', { when: describeWhen(r.daysLeft) })}</span>`;
  if (r.status === 'today') return `<span class="pill soon">${tr('due today')}</span>`;
  if (r.status === 'soon') return `<span class="pill soon">${tr('due {when}', { when: describeWhen(r.daysLeft) })}</span>`;
  return `<span class="pill">${shortDate(r.due)}</span>`;
}

function billRow(r, { sheet = false } = {}) {
  const b = r.bill;
  const open = r.status !== 'paid' && r.status !== 'skipped';
  const amt = r.amount;
  return `<div class="row bill-row ${r.status}">
    <button class="bill-main" data-action="editBill" data-id="${b.id}"><span class="ico tone-bills">${billIcon(b)}</span><span class="grow"><b>${esc(billName(b))}</b><small>${tr('day {n} of the month', { n: b.day })}</small></span><span class="bill-amt">${!amt ? `<small>${tr('amount varies')}</small>` : r.guess ? `<b>≈ ${ctx.money(amt)}</b><small>${tr('like last time')}</small>` : `<b>${ctx.money(amt)}</b>`}</span></button>
    ${open ? `<div class="bill-btns">${statusPill(r)}${sheet ? `<button class="sm" data-action="skipBill" data-id="${b.id}">${tr('Not this month')}</button>` : ''}<button class="primary sm" data-action="payBill" data-id="${b.id}">${tr('Paid')}</button></div>` : `<div class="bill-btns">${statusPill(r)}${sheet && r.status === 'skipped' ? `<button class="sm" data-action="unskipBill" data-id="${b.id}">${tr('Undo')}</button>` : ''}</div>`}
  </div>`;
}

// ---------- Home ----------
export function billsCard() {
  const s = st();
  const { y, m } = thisMonth();
  const rows = monthBills(s, y, m);
  if (!rows.length) {
    if (bills(s).length || s.settings.billsHint === 'no' || s.txs.filter((t) => !t.demo).length < 3) return '';
    return `<div class="card nudge bills-hint"><span class="grow"><b>💡 ${tr('Add your bills')}</b><small>${tr('Rent, phone, internet: enter them once with the day they are due. The app then shows what is free to spend after them.')}</small></span><div class="remind-btns"><button class="primary sm" data-action="newBill">${tr('Add a bill')}</button><button class="sm" data-action="billsHintOff">${tr('Not now')}</button></div></div>`;
  }
  const done = rows.filter((r) => r.status === 'paid' || r.status === 'skipped').length;
  const due = rows.filter((r) => ['late', 'today', 'soon'].includes(r.status));
  const next = rows.find((r) => r.status === 'later');
  let body;
  if (due.length) body = `<div class="list">${due.map((r) => billRow(r)).join('')}</div>`;
  else if (next) body = `<button class="card bill-next" data-action="bills"><span class="grow"><small>${tr('Next bill')}</small><b>${billIcon(next.bill)} ${esc(billName(next.bill))} · ${formatDate(next.due, { weekday: 'short', day: 'numeric', month: 'short' })}</b></span><b>${next.amount ? (next.guess ? '≈ ' : '') + ctx.money(next.amount) : ''}</b></button>`;
  else body = `<button class="card bill-next" data-action="bills"><span class="grow"><b>✓ ${tr('All bills for {month} are paid', { month: ctx.monthWord(y, m) })}</b></span><span>›</span></button>`;
  return `<section class="blk"><div class="blk-head"><h2>${tr('Bills')}</h2><button class="link" data-action="bills">${tr('{done} of {n} paid', { done, n: rows.length })} ›</button></div>${body}</section>`;
}

// ---------- Paid ----------
function payAccount(b) {
  const accs = ctx.activeAccounts().filter((a) => a.type !== 'savings');
  if (b.accountId && ctx.activeAccounts().some((a) => a.id === b.accountId)) return b.accountId;
  return usualAccount(st(), b.itemId) || accs[0]?.id || ctx.activeAccounts()[0]?.id;
}

function savePaid(b, amount, accountId) {
  const s = st();
  const tx = { id: ctx.uid(), type: 'expense', amount: Math.round(amount * 100) / 100, itemId: b.itemId, accountId, toAccountId: null, date: Date.now(), note: '', created: Date.now(), billId: b.id };
  s.txs.push(tx);
  ctx.count('billsPaid');
  ctx.buzz(12);
  ctx.persist();
  ctx.render();
  return tx;
}

// One tap: the bill's usual amount is saved as spent today. Undo takes it back; the amount can be
// changed later by opening the entry. A bill without a set amount asks for it first.
export function payBill(id) {
  const s = st();
  const b = bills(s).find((x) => x.id === id);
  if (!b) return;
  const accountId = payAccount(b);
  if (!b.amount || !accountId) return openPay(b);
  const tx = savePaid(b, b.amount, accountId);
  if (ctx.isSheetOpen()) openBills();
  ctx.toast(tr('{what} paid · {amt}', { what: `<b>${esc(billName(b))}</b>`, amt: ctx.money(tx.amount) }), { label: tr('Undo'), run: () => { s.txs = s.txs.filter((t) => t.id !== tx.id); ctx.persist(); ctx.render(); if (ctx.isSheetOpen()) openBills(); } });
}

function openPay(b) {
  const accs = ctx.activeAccounts();
  const acc = payAccount(b);
  ctx.openSheet(`
    <div class="sheet-head"><h2>${billIcon(b)} ${esc(billName(b))}</h2><button class="x" data-action="close">✕</button></div>
    <div class="card form">
      <label>${tr('How much did you pay?')}<input id="payAmt" inputmode="decimal" autocomplete="off" placeholder="${b.amount ? 0 : billLast(b) || 0}" value="${b.amount || ''}"></label>
      <label>${tr('Paid from')}<select id="payAcc">${accs.map((a) => `<option value="${a.id}" ${a.id === acc ? 'selected' : ''}>${ctx.accIcon(a)} ${esc(ctx.nm(a))}</option>`).join('')}</select></label>
    </div>
    <div class="row-btns"><button class="primary" id="paySave">${tr('Save as paid')}</button></div>
  `, (root) => {
    const inp = root.querySelector('#payAmt');
    setTimeout(() => inp.focus(), 60);
    root.querySelector('#paySave').onclick = () => {
      const amt = ctx.evalAmount(inp.value);
      if (!(amt > 0)) return ctx.toast(tr('How much was it? Add an amount.'));
      savePaid(b, amt, root.querySelector('#payAcc').value);
      openBills();
      ctx.toast(tr('{what} paid · {amt}', { what: `<b>${esc(billName(b))}</b>`, amt: ctx.money(amt) }));
    };
  });
}

function skipBill(id, on) {
  const b = bills(st()).find((x) => x.id === id);
  if (!b) return;
  const { y, m } = thisMonth();
  b.skip ||= {};
  if (on) b.skip[billKey(y, m)] = true; else delete b.skip[billKey(y, m)];
  ctx.persist();
  ctx.render();
  openBills();
}

// ---------- The Bills sheet ----------
const billLast = (b) => { const r = monthBills(st(), thisMonth().y, thisMonth().m).find((x) => x.bill.id === b.id); return r?.guess ? r.amount : 0; };

export function openBills() {
  const s = st();
  const { y, m } = thisMonth();
  const rows = monthBills(s, y, m);
  const u = unpaidBills(s, y, m);
  const mm = ctx.monthLeft();
  const paidSum = rows.filter((r) => r.status === 'paid').reduce((a, r) => a + r.tx.amount, 0);
  const summary = rows.length ? `<div class="card mm bills-sum">
      ${mm.show ? `<div class="mm-row"><span>${tr('Left for {month}', { month: ctx.monthWord(y, m) })}</span><b>${ctx.money(mm.left)}</b></div>` : ''}
      <div class="mm-row"><span>${tr('Bills still to pay')}</span><b>${ctx.money(-u.total)}</b></div>
      ${mm.show ? `<div class="mm-left"><span>${tr('Free to spend')}</span><b class="${mm.left - u.total < 0 ? 'neg' : ''}">${ctx.money(mm.left - u.total)}</b></div>` : ''}
      <p class="muted small">${paidSum ? tr('Already paid this month: {amt}. Paid bills are in your spending, so they are not taken off twice.', { amt: ctx.money(paidSum) }) : tr('When you tap Paid, the bill is saved as money spent today.')}</p>
      ${!mm.show ? `<p class="muted small">${tr('Log what came in, like your salary (tap ＋, then Got), to see what is free to spend.')}</p>` : ''}
    </div>` : '';
  const list = rows.map((r) => billRow(r, { sheet: true })).join('');
  ctx.openSheet(`
    <div class="sheet-head"><h2>💡 ${tr('Bills')} · ${esc(ctx.monthWord(y, m))}</h2><button class="x" data-action="close">✕</button></div>
    ${summary}
    ${rows.length ? `<div class="list bills-list">${list}</div>` : `<div class="note">${tr('Enter each bill once, with the day it is due each month. When you pay it, tap Paid.')}</div>`}
    <button class="quick" data-action="newBill"><span>➕</span> ${tr('Add a bill')} <i>${tr('e.g. rent, phone, internet')}</i></button>
    ${rows.length ? `<p class="muted small">${tr('A bill counts as paid when you tap Paid, or when you add an entry for it yourself in the same month.')}</p>` : ''}
  `);
}

// ---------- Add or change a bill ----------
// The item the bill is filed under: one you already use, a built-in one (rent, internet, …), or a new one under Bills.
function itemFor(name) {
  const s = st();
  const n = norm(name);
  let it = s.items.find((i) => norm(i.name) === n || norm(shownName(i.name)) === n || (i.aliases || []).map(norm).includes(n));
  if (!it) {
    const sug = suggest(s, name, { type: 'expense', limit: 1 })[0];
    if (sug && sug.score >= 80 && sug.cat !== 'income') {
      it = sug.id ? s.items.find((i) => i.id === sug.id) : s.items.find((i) => norm(i.name) === norm(sug.name));
      if (!it) { it = { id: ctx.uid(), name: sug.name, cat: sug.cat, aliases: [...(sug.aliases || [])] }; s.items.push(it); }
    }
  }
  if (!it) { it = { id: ctx.uid(), name: cap(name.trim()), cat: 'bills', aliases: [] }; s.items.push(it); }
  return it;
}

export function openBill(id = null) {
  const s = st();
  const b = id ? bills(s).find((x) => x.id === id) : null;
  const accs = ctx.activeAccounts();
  const acc = b ? payAccount(b) : (accs.find((a) => a.type === 'bank') || accs.find((a) => a.type !== 'savings') || accs[0])?.id;
  const taken = new Set(bills(s).map((x) => norm(x.name)));
  const chips = SUGGESTED.filter((n) => !taken.has(norm(n)) && !taken.has(norm(tr(n))));
  ctx.openSheet(`
    <div class="sheet-head"><h2>${b ? esc(billName(b)) : tr('New bill')}</h2><button class="x" data-action="close">✕</button></div>
    <div class="card form">
      <label>${tr('What is it?')}<input id="bName" autocomplete="off" placeholder="${tr('e.g. rent')}" value="${b ? esc(billName(b)) : ''}"></label>
      ${!b && chips.length ? `<div class="chips scroll" id="bChips">${chips.map((n) => `<button class="chip" data-n="${esc(tr(n))}">${ctx.cat(n === 'Rent' ? 'home' : n === 'Netflix' ? 'subs' : 'bills').icon} ${esc(tr(n))}</button>`).join('')}</div>` : ''}
      <label>${tr('How much each month?')}<input id="bAmt" inputmode="decimal" autocomplete="off" placeholder="${tr('leave empty if it changes')}" value="${b?.amount || ''}"></label>
      <label>${tr('Due on day')}<input id="bDay" type="number" inputmode="numeric" min="1" max="31" value="${b?.day || new Date().getDate()}"></label>
      <small class="muted bill-day-hint">${tr('Day of the month, 1 to 31. Day 31 means the last day in shorter months.')}</small>
      <label>${tr('Usually paid from')}<select id="bAcc">${accs.map((a) => `<option value="${a.id}" ${a.id === acc ? 'selected' : ''}>${ctx.accIcon(a)} ${esc(ctx.nm(a))}</option>`).join('')}</select></label>
    </div>
    <div class="row-btns"><button class="primary" id="bSave">${b ? tr('Save') : tr('Add bill')}</button>${b ? `<button id="bDel" class="danger-text">${tr('Delete bill')}</button>` : ''}</div>
    ${b ? `<p class="muted small">${tr('Deleting the bill keeps the payments you already saved.')}</p>` : ''}
  `, (root) => {
    const $ = (q) => root.querySelector(q);
    if (!b) setTimeout(() => $('#bName').focus(), 60);
    $('#bChips')?.addEventListener('click', (e) => { const c = e.target.closest('[data-n]'); if (c) { $('#bName').value = c.dataset.n; $('#bAmt').focus(); } });
    $('#bSave').onclick = () => {
      const name = $('#bName').value.trim();
      if (!name) return ctx.toast(tr('What is the bill for? Type a word, like "rent".'));
      const rawAmt = $('#bAmt').value.trim();
      const amount = rawAmt ? ctx.evalAmount(rawAmt) : null;
      if (rawAmt && !(amount > 0)) return ctx.toast(tr('How much was it? Add an amount.'));
      const day = Math.round(+$('#bDay').value);
      if (!(day >= 1 && day <= 31)) return ctx.toast(tr('Pick a day from 1 to 31.'));
      const changedName = !b || norm(name) !== norm(billName(b));
      const item = changedName ? itemFor(name) : ctx.itemById(b.itemId) || itemFor(name);
      const data = { name: changedName ? item.name : b.name, itemId: item.id, amount: amount || null, day, accountId: $('#bAcc').value };
      s.bills ||= [];
      if (b) Object.assign(b, data);
      else s.bills.push({ id: ctx.uid(), ...data, created: Date.now(), skip: {} });
      ctx.persist();
      ctx.render();
      openBills();
      ctx.toast(b ? tr('Bill saved') : tr('{what} added. On day {n} it shows on Home, ready for Paid.', { what: `<b>${esc(billName(data))}</b>`, n: day }));
    };
    $('#bDel') && ($('#bDel').onclick = async () => {
      if (!(await ctx.ask(tr('Delete the bill {what}? Payments you already saved stay.', { what: billName(b) }), { ok: tr('Delete'), danger: true }))) return;
      s.bills = s.bills.filter((x) => x.id !== b.id);
      ctx.persist();
      ctx.render();
      openBills();
      ctx.toast(tr('Bill deleted'));
    });
  });
}

export const billActions = {
  bills: () => openBills(),
  newBill: () => openBill(null),
  editBill: (el) => openBill(el.dataset.id),
  payBill: (el) => payBill(el.dataset.id),
  skipBill: (el) => skipBill(el.dataset.id, true),
  unskipBill: (el) => skipBill(el.dataset.id, false),
  billsHintOff: () => { st().settings.billsHint = 'no'; ctx.persist(); ctx.render(); },
};

Object.assign(SQ, {
  'paid {date}': 'paguar {date}',
  'not this month': 'jo këtë muaj',
  'due today': 'afati sot',
  'day {n} of the month': 'dita {n} e muajit',
  'amount varies': 'shuma ndryshon',
  'like last time': 'si herën e kaluar',
  'Add your bills': 'Shto faturat',
  'Rent, phone, internet: enter them once with the day they are due. The app then shows what is free to spend after them.': 'Qiraja, telefoni, interneti: shkruaji një herë me ditën kur duhen paguar. Pastaj aplikacioni tregon sa para mbeten të lira për të shpenzuar pas tyre.',
  'Add a bill': 'Shto një faturë',
  'Next bill': 'Fatura e radhës',
  'All bills for {month} are paid': 'Të gjitha faturat e {month} janë paguar',
  '{done} of {n} paid': '{done} nga {n} paguar',
  '{what} paid · {amt}': '{what} u pagua · {amt}',
  'How much did you pay?': 'Sa pagove?',
  'Paid from': 'Paguar nga',
  'Save as paid': 'Ruaje si të paguar',
  'Paid': 'Paguar',
  'Left for {month}': 'Mbeten për {month}',
  'Bills still to pay': 'Fatura për t\'u paguar',
  'Free to spend': 'Të lira për të shpenzuar',
  'Already paid this month: {amt}. Paid bills are in your spending, so they are not taken off twice.': 'Paguar këtë muaj: {amt}. Faturat e paguara janë te shpenzimet, ndaj nuk zbriten dy herë.',
  'When you tap Paid, the bill is saved as money spent today.': 'Kur shtyp Paguar, fatura ruhet si shpenzim i sotëm.',
  'Log what came in, like your salary (tap ＋, then Got), to see what is free to spend.': 'Shëno paratë që të erdhën, si rrogën (shtyp ＋, pastaj Mora), për të parë sa para janë të lira për të shpenzuar.',
  'Not this month': 'Jo këtë muaj',
  'Enter each bill once, with the day it is due each month. When you pay it, tap Paid.': 'Shkruaj çdo faturë një herë, me ditën kur duhet paguar çdo muaj. Kur ta paguash, shtyp Paguar.',
  'e.g. rent, phone, internet': 'p.sh. qira, telefon, internet',
  'A bill counts as paid when you tap Paid, or when you add an entry for it yourself in the same month.': 'Një faturë llogaritet e paguar kur shtyp Paguar, ose kur e shton vetë në të njëjtin muaj.',
  'New bill': 'Faturë e re',
  'What is it?': 'Çfarë është?',
  'e.g. rent': 'p.sh. qira',
  'How much each month?': 'Sa çdo muaj?',
  'leave empty if it changes': 'lëre bosh nëse ndryshon',
  'Due on day': 'Duhet paguar në ditën',
  'Day of the month, 1 to 31. Day 31 means the last day in shorter months.': 'Dita e muajit, nga 1 deri në 31. Dita 31 do të thotë dita e fundit në muajt më të shkurtër.',
  'Usually paid from': 'Zakonisht paguhet nga',
  'Add bill': 'Shto faturën',
  'Delete bill': 'Fshi faturën',
  'Deleting the bill keeps the payments you already saved.': 'Nëse fshin faturën, pagesat që ke ruajtur mbeten.',
  'What is the bill for? Type a word, like "rent".': 'Për çfarë është fatura? Shkruaj një fjalë, si "qira".',
  'Pick a day from 1 to 31.': 'Zgjidh një ditë nga 1 deri në 31.',
  'Bill saved': 'Fatura u ruajt',
  '{what} added. On day {n} it shows on Home, ready for Paid.': '{what} u shtua. Në ditën {n} shfaqet te Kreu, gati për Paguar.',
  'Delete the bill {what}? Payments you already saved stay.': 'Ta fshij faturën {what}? Pagesat që ke ruajtur mbeten.',
  'Bill deleted': 'Fatura u fshi',
  '{n} bill, each with its due day': '{n} faturë, me ditën e pagesës',
  '{n} bills, each with its due day': '{n} fatura, secila me ditën e pagesës',
  'Rent, phone, internet, with the day they are due': 'Qira, telefon, internet, me ditën kur paguhen',
  'About {amt} a day for the {n} days left, after bills. Whatever is left at the end goes on to {month}.': 'Rreth {amt} në ditë për {n} ditët që mbeten, pas faturave. Çfarë mbetet në fund kalon te {month}.',
  'Free to spend: {amt} · about {day} a day ›': 'Të lira për të shpenzuar: {amt} · rreth {day} në ditë ›',
  '{left} left for {month}, minus {bills} of bills still to pay': '{left} mbeten për {month}, minus {bills} fatura për t\'u paguar',
  '{amt} over for {month} after bills ›': '{amt} më shumë se sa ke për {month}, pas faturave ›',
});
