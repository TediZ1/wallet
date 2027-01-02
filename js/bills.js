// Bills: rent, phone, internet and the like, entered once with the day they are due.
// This file only does the sums, so it can be tested on its own; the screens are in bills-ui.js.
//
// A bill is { id, name, itemId, amount, day, accountId, created, skip: { 'YYYY-M': true } }.
// Tapping "Paid" saves a normal expense with billId set, so a paid bill is counted once, as
// money spent, like any other entry. An expense of the same item in that month (typed or
// scanned without tapping Paid) also counts as the payment, so nothing is counted twice.

const DAY = 86400000;
export const billKey = (y, m) => `${y}-${m}`;
const startOfDay = (ts) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };

// The due date in a month. Day 31 in February is the last day of February.
export function billDue(bill, y, m) {
  const last = new Date(y, m + 1, 0).getDate();
  return new Date(y, m, Math.min(Math.max(1, bill.day || 1), last)).getTime();
}

export const bills = (state) => (state.bills || []).filter((b) => !b.deleted);

// Is an amount close enough to a bill's to be its payment? A bottle of water (60) is not the
// water bill (1,200), and a new phone (40,000) is not the phone bill (2,000).
const near = (amt, est) => !est || (amt >= est * 0.5 && amt <= est * 2);

// Which entry paid which bill in a month. Entries saved with "Paid" for that month are matched
// first (a bill from last month paid late says which month it was for, in billMonth), then an
// entry of the same item, with an amount close to the bill's, that no other bill has taken.
function payments(state, y, m) {
  const from = new Date(y, m, 1).getTime(), to = new Date(y, m + 1, 1).getTime();
  const key = billKey(y, m);
  const txs = state.txs.filter((t) => t.type === 'expense' && (t.billMonth ? t.billMonth === key : t.date >= from && t.date < to)).sort((a, b) => a.date - b.date);
  const list = bills(state);
  const out = new Map();
  const used = new Set();
  for (const b of list) {
    const t = txs.find((x) => x.billId === b.id && !used.has(x.id));
    if (t) { out.set(b.id, t); used.add(t.id); }
  }
  for (const b of list) {
    if (out.has(b.id) || !b.itemId) continue;
    const est = billAmount(state, b);
    const t = txs.find((x) => !x.billId && !x.billMonth && x.itemId === b.itemId && !used.has(x.id) && near(x.amount, est));
    if (t) { out.set(b.id, t); used.add(t.id); }
  }
  return out;
}

// Each bill in a month with where it stands: paid, skipped, late, today, soon (within 3 days) or later.
// A bill added this month only counts from this month; months before it are left alone.
export function monthBills(state, y, m, now = Date.now()) {
  const paid = payments(state, y, m);
  const today = startOfDay(now);
  const monthStart = new Date(y, m, 1).getTime();
  return bills(state)
    .filter((b) => { const c = new Date(b.created || 0); return new Date(c.getFullYear(), c.getMonth(), 1).getTime() <= monthStart; })
    .map((b) => {
      const due = billDue(b, y, m);
      const tx = paid.get(b.id) || null;
      const skip = b.skip?.[billKey(y, m)];
      const skipped = !tx && !!skip;
      const daysLeft = Math.round((due - today) / DAY);
      const status = tx ? 'paid' : skipped ? 'skipped' : daysLeft < 0 ? 'late' : daysLeft === 0 ? 'today' : daysLeft <= 3 ? 'soon' : 'later';
      const amount = tx ? tx.amount : billAmount(state, b);
      // skip 'paid' = you said it was already paid before it was in the app.
      return { bill: b, y, m, due, tx, skipped, paidOutside: skip === 'paid', daysLeft, status, amount, guess: !tx && !b.amount, noAmount: !tx && !amount };
    })
    .sort((a, b) => a.due - b.due || String(a.bill.name).localeCompare(String(b.bill.name)));
}

// What a bill will cost: its set amount, or for a bill whose amount changes, what you paid last time.
export function billAmount(state, b) {
  if (b.amount) return b.amount;
  const last = state.txs.filter((t) => t.type === 'expense' && t.billId === b.id).sort((x, y) => y.date - x.date)[0];
  return last ? last.amount : 0;
}

const open = (r) => r.status !== 'paid' && r.status !== 'skipped';

// Bills of last month that were neither paid nor skipped. They still have to be paid, so they
// stay on Home and in "still to pay" until you tap Paid or "Not needed".
export function leftFromLastMonth(state, y, m, now = Date.now()) {
  const p = new Date(y, m - 1, 1);
  return monthBills(state, p.getFullYear(), p.getMonth(), now).filter(open).map((r) => ({ ...r, status: 'late', fromLast: true }));
}

// Bills of this month still to pay (with any left from last month), and their total.
export function unpaidBills(state, y, m, now = Date.now()) {
  const rows = [...leftFromLastMonth(state, y, m, now), ...monthBills(state, y, m, now).filter(open)];
  return { rows, total: Math.round(rows.reduce((s, r) => s + r.amount, 0) * 100) / 100 };
}

// What is free to spend this month: what is left for the month, minus bills still to pay.
export function freeToSpend(left, state, y, m, now = Date.now()) {
  const u = unpaidBills(state, y, m, now);
  return { left, bills: u.total, count: u.rows.length, free: Math.round((left - u.total) * 100) / 100 };
}

// Unpaid bills from today until a date (for "until payday"), across months.
export function billsUntil(state, end, now = Date.now()) {
  const today = startOfDay(now);
  const d0 = new Date(today);
  const out = leftFromLastMonth(state, d0.getFullYear(), d0.getMonth(), now);
  for (let i = 0; i < 3; i++) {
    const y = new Date(d0.getFullYear(), d0.getMonth() + i, 1).getFullYear();
    const m = new Date(d0.getFullYear(), d0.getMonth() + i, 1).getMonth();
    if (new Date(y, m, 1).getTime() >= end) break;
    for (const r of monthBills(state, y, m, now)) {
      if (!open(r)) continue;
      // Late bills of this month still count; later months only up to the end date.
      if (r.due >= end) continue;
      if (i > 0 && r.due < today) continue;
      out.push(r);
    }
  }
  return out;
}

// Items that are bills. Their learned rhythm is left out of "Coming up" and "until payday",
// because the bill already shows them (otherwise rent would be counted twice).
export const billItemIds = (state) => new Set(bills(state).map((b) => b.itemId).filter(Boolean));
