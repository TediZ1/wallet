// Screens for kupon tatimor: scan one or many kupons, check how the brain split each one,
// fix anything, then save one entry per category. Entries made from a kupon stay normal
// entries: you can edit or delete them like any other, or reopen the whole kupon.
import { SQ, tr, trn, formatDate } from './i18n.js';
import { norm } from './brain.js';
import { CATEGORIES, shownName } from './dictionary.js';
import { paymentHint, parseFiscalQR, buildKupon, splitByCategory, learnFromKupon, findDuplicate, kuponJudge, categorizeLine } from './kupon.js';
import { isFuelName, isFuelStation, stationName } from './fuel.js';
import { mountFuelBox, newFuel, cleanFuel } from './fuel-ui.js';
import { readQty, parseQtyText, qtyText, unitPrice } from './amounts.js';

let ctx = null;
export function initKuponUI(c) { ctx = c; }

const st = () => ctx.getState();
const round = (n) => Math.round(n * 100) / 100;
// A line's size. Kupons saved before sizes existed have none (undefined): the size read from the
// name is only offered as a hint, because how many were bought ("2 x 120") wasn't kept.
const lineQty = (l) => l.qty || null;
const qtyHint = (l) => (l.qty === undefined && qtyText(readQty(l.name))) || tr('size');
const UNIT = { kg: 'kg', l: 'litre', pc: 'piece' };
const perText = (l) => { const q = lineQty(l); const p = unitPrice(l.amount, q); return p ? `${ctx.money(p)} / ${tr(UNIT[q.unit])} · ` : ''; };
const HOW = { learned: 'you taught me', word: 'from the name', yours: 'like your items', shop: 'from the shop', rest: 'rest', none: 'not sure' };

// ---------- Scanning ----------
// files: one or more photos. Each kupon is read, then shown for checking, one after another.
export async function scanKupons(files, done = () => {}) {
  files = [...files].filter(Boolean);
  if (!files.length) return;
  const next = (i) => (i < files.length ? readOne(i) : done());
  const readOne = async (i) => {
    const many = files.length > 1;
    ctx.openSheet(`
      <div class="sheet-head"><h2>${tr('Kupon')}</h2><button class="x" data-action="close">✕</button></div>
      <div class="kupon-reading"><div class="kupon-spin" aria-hidden="true">🧾</div>
      <p><b>${many ? tr('Reading kupon {i} of {n}…', { i: i + 1, n: files.length }) : tr('Reading the kupon…')}</b></p>
      <p class="muted small" id="kMsg" role="status" aria-live="polite"></p></div>`);
    const msg = document.getElementById('kMsg');
    let r;
    try {
      const { scanReceipt } = await import('./receipt.js');
      ctx.count('scans');
      r = await scanReceipt(files[i], (m) => { if (msg) msg.textContent = m; }, { lang: st().settings.receiptLang, good: kuponJudge() });
    } catch (err) {
      ctx.toast(tr(err.message || 'Scanning failed.'));
      return next(i + 1);
    }
    if (!document.getElementById('kMsg')) return; // closed while reading
    const k = buildKupon(st(), { text: r.text, qr: parseFiscalQR(r.qr) });
    if (!k.merchant && r.merchant) k.merchant = r.merchant;
    k.pay = paymentHint(r.text || '');
    if (k.total != null) ctx.count('scansFound');
    openKupon(k, { left: files.length - i - 1, onDone: () => next(i + 1) });
  };
  next(0);
}

// ---------- Checking one kupon ----------
// k: a kupon from buildKupon(), or a saved one (state.receipts) to change it.
export function openKupon(k, { left = 0, onDone = null } = {}) {
  const state = st();
  k = JSON.parse(JSON.stringify(k));
  // Imported kupons have counts in their names ("x2"), so their sizes can be read straight away.
  if (k.importKey) k.lines.forEach((l) => { if (!l.rest && l.qty === undefined) l.qty = readQty(l.name); });
  k.lines.forEach((l) => { if (l.rest && SQ[l.name]) l.name = tr(l.name); });
  const saved = (state.receipts || []).some((r) => r.id === k.id);
  const dup = findDuplicate(state, k);
  const accs = ctx.activeAccounts();
  // The kupon says how it was paid (cash or card), so pick a matching account.
  k.accountId ||= (accs.find((a) => a.type === (k.pay || 'cash')) || (k.pay === 'card' && accs.find((a) => a.type === 'bank')) || accs[0])?.id;
  k.date ||= Date.now();
  const catOptions = (sel) => Object.entries(CATEGORIES).filter(([c]) => c !== 'income').map(([c, v]) => `<option value="${c}" ${c === sel ? 'selected' : ''}>${v.icon} ${ctx.esc(v.name)}</option>`).join('');

  ctx.openSheet(`
    <div class="sheet-head"><h2>🧾 ${saved ? tr('Change kupon') : tr('Kupon')}</h2><button class="x" data-action="close">✕</button></div>
    ${dup ? `<p class="kupon-warn">${tr('You already added this kupon on {date}. Saving again adds it twice.', { date: formatDate(dup.savedAt || dup.date, { day: 'numeric', month: 'long', year: 'numeric' }) })}</p>` : ''}
    <label class="kupon-field">${tr('Shop')}<input id="kShop" value="${ctx.esc(k.merchant)}" placeholder="${tr('Shop name')}" autocomplete="off"></label>
    <div class="kupon-two">
      <label class="kupon-field">${tr('Date')}<input type="date" id="kDate" value="${ctx.toInputDate(k.date)}" max="${ctx.toInputDate(Date.now())}"></label>
      <label class="kupon-field">${tr('Total')}${k.fromQR ? ` <span class="kupon-tag" title="${tr('Read from the QR code, so it is exact')}">QR ✓</span>` : ''}<input id="kTotal" inputmode="decimal" value="${k.total ?? ''}" placeholder="0.00"></label>
    </div>
    <p class="label">${tr('Paid with')}</p>
    <div class="chips" id="kAccs"></div>
    <p class="label">${tr('What was on it')}</p>
    <p class="muted small" id="kHint"></p>
    <div id="kLines" class="kupon-lines"></div>
    <button class="chip" id="kAdd">＋ ${tr('Add a line')}</button>
    <div id="kCar" hidden></div>
    <div id="kSplit" class="kupon-split"></div>
    <button class="primary big" id="kSave"></button>
    ${left || onDone ? `<button class="danger-link" id="kSkip">${left ? tr('Skip this kupon') : tr("Don't save")}</button>` : ''}
    ${saved ? `<button class="danger-link" id="kDel">${tr('Delete this kupon and its entries')}</button>` : ''}
  `, (root) => {
    const $ = (s) => root.querySelector(s);
    const totalNow = () => { const v = parseFloat(String($('#kTotal').value).replace(',', '.')); return Number.isFinite(v) && v > 0 ? round(v) : null; };
    const realLines = () => k.lines.filter((l) => !l.rest);
    // Keep a "rest of the kupon" line so the lines always add up to the total.
    const fixRest = () => {
      const total = totalNow();
      const lines = realLines();
      const rest = total == null ? 0 : round(total - lines.reduce((s, l) => s + (l.amount || 0), 0));
      const old = k.lines.find((l) => l.rest);
      if (rest >= 0.01) {
        const r = old || { name: lines.length ? tr('Rest of the kupon') : $('#kShop').value || tr('Kupon'), rest: true, cat: k.shopCat || 'other', how: k.shopCat ? 'shop' : 'none' };
        r.amount = rest;
        k.lines = [...lines, r];
      } else k.lines = lines;
    };
    const renderAccs = () => {
      $('#kAccs').innerHTML = ctx.activeAccounts().map((a) => `<button class="chip ${k.accountId === a.id ? 'on' : ''}" data-acc="${a.id}">${ctx.accIcon(a)} ${ctx.esc(shownName(a.name))}</button>`).join('');
      root.querySelectorAll('[data-acc]').forEach((b) => (b.onclick = () => { k.accountId = b.dataset.acc; renderAccs(); }));
    };
    const renderSplit = () => {
      const groups = splitByCategory(k.lines);
      const total = totalNow();
      const sum = round(k.lines.reduce((s, l) => s + (l.amount || 0), 0));
      $('#kSplit').innerHTML = groups.length
        ? `<p class="label">${tr('Will be saved as')}</p>${groups.map((g) => `<div class="kupon-g"><span>${ctx.cat(g.cat).icon} ${ctx.esc(ctx.cat(g.cat).name)}</span><b>${ctx.money(g.amount)}</b></div>`).join('')}${total != null && sum > total + 0.01 ? `<p class="kupon-warn">${tr('The lines add up to {sum}, more than the total {total}. Check the amounts.', { sum: ctx.money(sum), total: ctx.money(total) })}</p>` : ''}`
        : '';
      $('#kSave').textContent = groups.length ? trn(groups.length, 'Save {n} entry', 'Save {n} entries') + (left ? ' · ' + trn(left, '{n} more', '{n} more') : '') : tr('Save');
      const n = realLines().length;
      $('#kHint').textContent = n ? tr('I sorted {n} lines. Change any category or amount, the app learns from it.', { n }) : k.total != null ? tr("I couldn't read the item lines, so the whole kupon goes in one category. Add lines if you want to split it.") : tr("I couldn't read this kupon. Type the total, or add the lines yourself.");
    };
    const renderLines = () => {
      fixRest();
      $('#kLines').innerHTML = k.lines.map((l, i) => `
        <div class="kupon-line ${l.rest ? 'rest' : ''}" data-i="${i}">
          <input class="kl-name" value="${ctx.esc(l.name)}" aria-label="${tr('Item')}" ${l.rest ? 'readonly' : ''}>
          <input class="kl-amt" inputmode="decimal" value="${l.amount ?? ''}" aria-label="${tr('Amount')}" ${l.rest ? 'readonly' : ''}>
          <select class="kl-cat" aria-label="${tr('Category')}">${catOptions(l.cat)}</select>
          ${l.rest ? '<span></span>' : `<button class="kl-x" aria-label="${tr('Remove line')}">✕</button>`}
          ${l.rest ? '' : `<input class="kl-qty" value="${ctx.esc(qtyText(lineQty(l)))}" placeholder="${ctx.esc(qtyHint(l))}" aria-label="${tr('Size or weight, e.g. 1 kg, 500 g, 2 l, 6 pcs')}" autocomplete="off">`}
          <small class="kl-how">${perText(l)}${l.changed ? tr('changed by you') : tr(HOW[l.how] || '')}</small>
        </div>`).join('');
      root.querySelectorAll('.kupon-line').forEach((row) => {
        const l = k.lines[+row.dataset.i];
        row.querySelector('.kl-cat').onchange = (e) => { l.cat = e.target.value; l.changed = true; if (l.rest) k.shopCat = l.cat; row.querySelector('.kl-how').textContent = tr('changed by you'); renderSplit(); };
        if (l.rest) return;
        row.querySelector('.kl-qty').onchange = (e) => { l.qty = parseQtyText(e.target.value); l.qtyTyped = true; renderLines(); };
        row.querySelector('.kl-name').onchange = (e) => {
          l.name = e.target.value.trim();
          if (!l.qtyTyped) l.qty = readQty(l.name);
          if (!l.changed) { Object.assign(l, categorizeLine(st(), l.name, k.shopCat)); renderLines(); }
        };
        row.querySelector('.kl-amt').onchange = (e) => { const v = ctx.evalAmount(e.target.value); l.amount = Number.isFinite(v) && v > 0 ? round(v) : 0; renderLines(); };
        row.querySelector('.kl-x').onclick = () => { k.lines.splice(+row.dataset.i, 1); renderLines(); };
      });
      renderSplit();
      renderCar();
    };
    // A fuel kupon: show the Car box, with the litres read from the kupon.
    let carBox = null;
    const fuelLine = () => realLines().find((l) => isFuelName(l.name));
    const renderCar = () => {
      const shop = $('#kShop').value;
      const fuelish = !!k.fuel || isFuelStation(shop) || !!fuelLine();
      if (!fuelish || carBox) { carBox?.refresh(); return; }
      k.fuel ||= { ...newFuel(stationName(shop)), litres: k.fuelRead?.litres ?? null };
      carBox = mountFuelBox($('#kCar'), k.fuel, { getDate: () => k.date, getAmount: () => fuelLine()?.amount || totalNow(), skipId: null });
    };
    $('#kShop').addEventListener('change', () => { if (k.fuel && !k.fuel.station) k.fuel.station = stationName($('#kShop').value); renderCar(); });
    $('#kAdd').onclick = () => {
      k.lines = [...realLines(), { name: '', amount: 0, cat: k.shopCat || 'other', how: 'none' }];
      renderLines();
      const rows = root.querySelectorAll('.kupon-line:not(.rest) .kl-name');
      rows[rows.length - 1]?.focus();
    };
    $('#kTotal').onchange = () => renderLines();
    $('#kDate').onchange = (e) => { if (e.target.value) k.date = ctx.fromInputDate(e.target.value); };
    $('#kSave').onclick = () => {
      k.merchant = $('#kShop').value.trim();
      k.total = totalNow();
      fixRest();
      if (!k.lines.some((l) => l.amount > 0)) return ctx.toast(tr('How much was it? Add an amount.'));
      if (!k.accountId) return ctx.toast(tr('Pick an account.'));
      const n = saveKupon(k);
      ctx.buzz(15);
      ctx.toast(trn(n, 'Saved {n} entry from the kupon', 'Saved {n} entries from the kupon'));
      onDone ? onDone() : ctx.closeSheet();
    };
    $('#kSkip') && ($('#kSkip').onclick = () => (onDone ? onDone() : ctx.closeSheet()));
    $('#kDel') && ($('#kDel').onclick = () => {
      const s = st();
      const goneTx = s.txs.filter((t) => t.receiptId === k.id);
      const goneR = s.receipts.find((r) => r.id === k.id);
      s.txs = s.txs.filter((t) => t.receiptId !== k.id);
      s.receipts = s.receipts.filter((r) => r.id !== k.id);
      ctx.persist(); ctx.closeSheet(); ctx.render();
      ctx.toast(tr('Kupon deleted'), { label: tr('Undo'), run: () => { const s2 = st(); if (!s2.receipts.some((r) => r.id === k.id)) { s2.receipts.push(goneR); s2.txs.push(...goneTx); ctx.persist(); ctx.render(); } } });
    });
    renderAccs();
    renderLines();
  });
}

// One entry per category, each linked back to the kupon. Saving a kupon again replaces its entries.
function saveKupon(k, { quiet = false } = {}) {
  const state = st();
  state.receipts ||= [];
  k.lines = k.lines.filter((l) => l.amount > 0).map((l) => ({ ...l, name: l.name || tr('Something') }));
  learnFromKupon(state, k);
  const old = state.txs.filter((t) => t.receiptId === k.id);
  state.txs = state.txs.filter((t) => t.receiptId !== k.id);
  const groups = splitByCategory(k.lines);
  const shop = k.merchant || tr('Kupon');
  // The refuel goes on the entry that holds the fuel line (or the transport one).
  const fuelLn = k.lines.find((l) => !l.rest && isFuelName(l.name));
  const fuelG = k.fuel ? groups.find((g) => fuelLn && g.cat === fuelLn.cat) || groups.find((g) => g.cat === 'transport') || groups[0] : null;
  groups.forEach((g, i) => {
    // The fuel goes under the same "Fuel" item as a typed refuel, so both count as one thing.
    const item = g === fuelG && g.cat === 'transport' ? fuelItem() : categoryItem(g.cat);
    const names = g.names.length ? ': ' + g.names.slice(0, 4).join(', ').toLowerCase() + (g.names.length > 4 ? '…' : '') : '';
    state.txs.push({
      id: old[i]?.id || ctx.uid(),
      type: 'expense',
      amount: g.amount,
      itemId: item.id,
      accountId: k.accountId,
      date: k.date,
      note: (shop + names).slice(0, 90),
      receiptId: k.id,
      created: old[i]?.created || Date.now(),
      ...(g === fuelG ? { fuel: cleanFuel({ ...k.fuel, amount: fuelLn && fuelLn.amount < g.amount ? fuelLn.amount : null }) } : {}),
    });
  });
  const keep = { id: k.id, ...(k.importKey ? { importKey: k.importKey } : {}), iic: k.iic, nipt: k.nipt, merchant: k.merchant, date: k.date, total: k.total, fromQR: k.fromQR, shopCat: k.shopCat, accountId: k.accountId, savedAt: Date.now(), ...(k.fuel ? { fuel: cleanFuel(k.fuel) } : {}), lines: k.lines.map(({ name, amount, cat, how, rest, qty }) => ({ name, amount, cat, how, ...(rest ? { rest } : qty === undefined ? {} : { qty }) })) };
  state.receipts = [...state.receipts.filter((r) => r.id !== k.id), keep];
  if (!quiet) { ctx.persist(); ctx.render(); }
  return groups.length;
}

// The item an entry from a kupon is filed under: one per category, e.g. "Groceries".
function categoryItem(cat) {
  const state = st();
  const c = CATEGORIES[cat] || CATEGORIES.other;
  const names = [norm(c.name), norm(Object.keys(SQ).find((en) => SQ[en] === c.name) || '')];
  let item = state.items.find((i) => i.kuponCat === cat) || state.items.find((i) => i.cat === cat && names.includes(norm(i.name)));
  if (!item) {
    item = { id: ctx.uid(), name: c.name, cat, aliases: [], kuponCat: cat };
    state.items.push(item);
  }
  return item;
}

// The item refuels are filed under: the one you already use for fuel, or a new "Fuel".
export function fuelItem() {
  const state = st();
  let item = state.items.find((i) => i.cat === 'transport' && !i.kuponCat && isFuelName(i.name));
  if (!item) {
    item = { id: ctx.uid(), name: tr('Fuel'), cat: 'transport', aliases: [] };
    state.items.push(item);
  }
  return item;
}

// ---------- Importing a kupon file ----------
// A .json file of kupons that were already read (e.g. from photos sent by email). Each kupon is
// saved like a scanned one: one entry per category, linked to the kupon, editable later.
// Kupons that are already in the app are skipped, so the same file can be imported twice safely.
export function parseKuponFile(text) {
  const data = JSON.parse(text);
  if (!data || data.kind !== 'wallet-kupons' || !Array.isArray(data.kupons)) throw new Error('kind');
  return data.kupons.map((x) => ({
    key: String(x.key || ''),
    merchant: String(x.merchant || ''),
    nipt: x.nipt || null,
    iic: x.iic || null,
    date: x.date ? new Date(x.date).getTime() : null,
    total: Number(x.total) || 0,
    pay: x.pay === 'card' || x.pay === 'cash' ? x.pay : null,
    ask: !!x.ask,
    lines: (x.lines || []).map((l) => ({ name: String(l.name || ''), amount: Math.round(Number(l.amount) * 100) / 100 || 0, cat: CATEGORIES[l.cat] ? l.cat : 'other', how: 'learned', qty: readQty(String(l.name || '')) })).filter((l) => l.amount > 0),
  })).filter((k) => k.key && k.date && k.lines.length);
}

export function alreadyImported(state, k) {
  return (state.receipts || []).some((r) => (r.importKey && r.importKey === k.key) || (k.iic && r.iic === k.iic) ||
    (Math.abs((r.total || 0) - k.total) < 0.01 && r.date && Math.abs(r.date - k.date) < 5 * 60000 && norm(r.merchant || '') === norm(k.merchant)));
}

export function openKuponImport() {
  let list = [];
  ctx.openSheet(`
    <div class="sheet-head"><h2>${tr('Import kupons')}</h2><button class="x" data-action="close">✕</button></div>
    <p class="muted small">${tr('Pick a kupon file (.json). Each kupon is added with its lines split into categories, like a scanned one. Kupons you already have are skipped.')}</p>
    <button class="primary big" id="kiPick">${tr('Choose kupon file')}</button>
    <input type="file" id="kiFile" accept=".json,application/json" hidden>
    <div id="kiBody"></div>`, (root) => {
    const $ = (q) => root.querySelector(q);
    $('#kiPick').onclick = () => $('#kiFile').click();
    const accFor = (pay) => { const accs = ctx.activeAccounts(); return (accs.find((a) => a.type === (pay || 'cash')) || (pay === 'card' && accs.find((a) => a.type === 'bank')) || accs[0])?.id; };
    const label = () => { const n = list.filter((x) => x.include).length; return trn(n, 'Import {n} kupon', 'Import {n} kupons'); };
    const draw = () => {
      const dupes = list.filter((x) => x.dup).length;
      $('#kiBody').innerHTML = `
        <p class="note">${tr('Found {n} kupons', { n: list.length })}${dupes ? `, ${tr('{n} already in the app', { n: dupes })}` : ''}. ${tr("Untick any you don't want.")}</p>
        <div class="list import-list">${list.map((x, i) => `<label class="row imrow ${x.dup ? 'dup' : ''}">
          <input type="checkbox" data-i="${i}" ${x.include ? 'checked' : ''} ${x.dup ? 'disabled' : ''}>
          <span class="grow"><b>${ctx.esc(x.k.merchant)}</b><small>${formatDate(x.k.date, { day: 'numeric', month: 'short', year: 'numeric' })} · ${splitByCategory(x.k.lines).map((g) => (CATEGORIES[g.cat] || CATEGORIES.other).icon).join(' ')}${x.dup ? ' · ' + tr('already in the app') : x.k.ask ? ' · ' + tr('check the date') : ''}</small></span>
          <span class="amt neg">${ctx.money(-x.k.total, { sign: true })}</span>
        </label>`).join('')}</div>
        <button class="primary big" id="kiGo" ${list.some((x) => x.include) ? '' : 'disabled'}>${label()}</button>`;
      root.querySelectorAll('.imrow input').forEach((c) => (c.onchange = () => { list[+c.dataset.i].include = c.checked; $('#kiGo').textContent = label(); $('#kiGo').disabled = !list.some((x) => x.include); }));
      $('#kiGo').onclick = () => {
        const state = st();
        let n = 0;
        for (const x of list.filter((y) => y.include && !alreadyImported(state, y.k))) {
          const k = { id: 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), importKey: x.k.key, iic: x.k.iic, nipt: x.k.nipt, merchant: x.k.merchant, date: x.k.date, total: x.k.total, fromQR: false, shopCat: null, accountId: accFor(x.k.pay), lines: x.k.lines.map((l) => ({ ...l })) };
          saveKupon(k, { quiet: true });
          n++;
        }
        ctx.persist(); ctx.closeSheet(); ctx.render();
        ctx.toast(trn(n, 'Imported {n} kupon. Tap any entry to change it.', 'Imported {n} kupons. Tap any entry to change it.'));
      };
    };
    $('#kiFile').onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        const state = st();
        list = parseKuponFile(await f.text()).sort((a, b) => b.date - a.date).map((k) => { const dup = alreadyImported(state, k); return { k, dup, include: !dup && !k.ask }; });
        if (!list.length) throw new Error('none');
        draw();
      } catch {
        $('#kiBody').innerHTML = `<p class="note">${tr("That file isn't a kupon file.")}</p>`;
      }
    };
  });
}

// For the edit sheet of an entry that came from a kupon.
export function kuponOf(tx) {
  return tx?.receiptId ? (st().receipts || []).find((r) => r.id === tx.receiptId) || null : null;
}

// Albanian for the kupon screens.
Object.assign(SQ, {
  'Kupon': 'Kupon',
  'Change kupon': 'Ndrysho kuponin',
  'Reading kupon {i} of {n}…': 'Po lexoj kuponin {i} nga {n}…',
  'Reading the kupon…': 'Po lexoj kuponin…',
  'You already added this kupon on {date}. Saving again adds it twice.': 'Këtë kupon e ke shtuar më {date}. Nëse e ruan përsëri, shtohet dy herë.',
  'Shop': 'Dyqani',
  'Shop name': 'Emri i dyqanit',
  'Date': 'Data',
  'Total': 'Totali',
  'Read from the QR code, so it is exact': 'Lexuar nga kodi QR, prandaj është i saktë',
  'What was on it': 'Çfarë kishte',
  'Add a line': 'Shto një rresht',
  'Skip this kupon': 'Kalo këtë kupon',
  "Don't save": 'Mos e ruaj',
  'Delete this kupon and its entries': 'Fshi kuponin dhe shpenzimet e tij',
  'Rest of the kupon': 'Pjesa tjetër e kuponit',
  'Will be saved as': 'Do të ruhet si',
  'The lines add up to {sum}, more than the total {total}. Check the amounts.': 'Rreshtat bëjnë {sum}, më shumë se totali {total}. Kontrollo shumat.',
  'Save {n} entry': 'Ruaj {n} shpenzim',
  'Save {n} entries': 'Ruaj {n} shpenzime',
  '{n} more': 'edhe {n}',
  'I sorted {n} lines. Change any category or amount, the app learns from it.': 'I ndava {n} rreshta. Ndrysho çdo kategori ose shumë, aplikacioni mëson prej saj.',
  "I couldn't read the item lines, so the whole kupon goes in one category. Add lines if you want to split it.": 'Nuk i lexova dot artikujt, prandaj i gjithë kuponi shkon në një kategori. Shto rreshta nëse do ta ndash.',
  "I couldn't read this kupon. Type the total, or add the lines yourself.": 'Nuk e lexova dot këtë kupon. Shkruaj totalin ose shto vetë rreshtat.',
  'Item': 'Artikulli',
  'Category': 'Kategoria',
  'Remove line': 'Hiq rreshtin',
  'changed by you': 'ndryshuar nga ti',
  'you taught me': 'më mësove ti',
  'from the name': 'nga emri',
  'like your items': 'si artikujt e tu',
  'from the shop': 'nga dyqani',
  'rest': 'pjesa tjetër',
  'not sure': 'jo i sigurt',
  'Saved {n} entry from the kupon': 'U ruajt {n} shpenzim nga kuponi',
  'Saved {n} entries from the kupon': 'U ruajtën {n} shpenzime nga kuponi',
  'Kupon deleted': 'Kuponi u fshi',
  'From a kupon': 'Nga një kupon',
  'Open the whole kupon': 'Hap të gjithë kuponin',
  'Scan kupons': 'Skano kupona',
  'Choose pictures': 'Zgjidh foto',
  'one photo or many': 'një foto ose shumë',
  'Import kupons': 'Importo kupona',
  'Kupons already read, from a file': 'Kupona të lexuar, nga një skedar',
  'Pick a kupon file (.json). Each kupon is added with its lines split into categories, like a scanned one. Kupons you already have are skipped.': 'Zgjidh një skedar kuponash (.json). Çdo kupon shtohet me rreshtat e ndarë në kategori, si një kupon i skanuar. Kuponat që i ke tashmë kapërcehen.',
  'Choose kupon file': 'Zgjidh skedarin e kuponave',
  'Found {n} kupons': 'U gjetën {n} kupona',
  'check the date': 'kontrollo datën',
  'Import {n} kupon': 'Importo {n} kupon',
  'Import {n} kupons': 'Importo {n} kupona',
  'Imported {n} kupon. Tap any entry to change it.': 'U importua {n} kupon. Prek çdo shpenzim për ta ndryshuar.',
  'Imported {n} kupons. Tap any entry to change it.': 'U importuan {n} kupona. Prek çdo shpenzim për ta ndryshuar.',
  "That file isn't a kupon file.": 'Ky skedar nuk është skedar kuponash.',
  'Changes here are kept. Opening the whole kupon and saving it rebuilds its entries.': 'Ndryshimet këtu ruhen. Nëse hap gjithë kuponin dhe e ruan, shpenzimet e tij krijohen nga e para.',
});
