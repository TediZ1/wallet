// Screens for kupon tatimor: scan one or many kupons, check how the brain split each one,
// fix anything, then save one entry per category. Entries made from a kupon stay normal
// entries: you can edit or delete them like any other, or reopen the whole kupon.
import { SQ, tr, trn, formatDate } from './i18n.js';
import { norm } from './brain.js';
import { CATEGORIES } from './dictionary.js';
import { paymentHint, parseFiscalQR, buildKupon, splitByCategory, learnFromKupon, findDuplicate, kuponJudge, categorizeLine } from './kupon.js';

let ctx = null;
export function initKuponUI(c) { ctx = c; }

const st = () => ctx.getState();
const round = (n) => Math.round(n * 100) / 100;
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
      $('#kAccs').innerHTML = ctx.activeAccounts().map((a) => `<button class="chip ${k.accountId === a.id ? 'on' : ''}" data-acc="${a.id}">${ctx.accIcon(a)} ${ctx.esc(a.name)}</button>`).join('');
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
          <small class="kl-how">${l.changed ? tr('changed by you') : tr(HOW[l.how] || '')}</small>
        </div>`).join('');
      root.querySelectorAll('.kupon-line').forEach((row) => {
        const l = k.lines[+row.dataset.i];
        row.querySelector('.kl-cat').onchange = (e) => { l.cat = e.target.value; l.changed = true; if (l.rest) k.shopCat = l.cat; row.querySelector('.kl-how').textContent = tr('changed by you'); renderSplit(); };
        if (l.rest) return;
        row.querySelector('.kl-name').onchange = (e) => {
          l.name = e.target.value.trim();
          if (!l.changed) { Object.assign(l, categorizeLine(st(), l.name, k.shopCat)); renderLines(); }
        };
        row.querySelector('.kl-amt').onchange = (e) => { const v = ctx.evalAmount(e.target.value); l.amount = Number.isFinite(v) && v > 0 ? round(v) : 0; renderLines(); };
        row.querySelector('.kl-x').onclick = () => { k.lines.splice(+row.dataset.i, 1); renderLines(); };
      });
      renderSplit();
    };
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
function saveKupon(k) {
  const state = st();
  state.receipts ||= [];
  k.lines = k.lines.filter((l) => l.amount > 0).map((l) => ({ ...l, name: l.name || tr('Something') }));
  learnFromKupon(state, k);
  const old = state.txs.filter((t) => t.receiptId === k.id);
  state.txs = state.txs.filter((t) => t.receiptId !== k.id);
  const groups = splitByCategory(k.lines);
  const shop = k.merchant || tr('Kupon');
  groups.forEach((g, i) => {
    const item = categoryItem(g.cat);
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
    });
  });
  const keep = { id: k.id, iic: k.iic, nipt: k.nipt, merchant: k.merchant, date: k.date, total: k.total, fromQR: k.fromQR, shopCat: k.shopCat, accountId: k.accountId, savedAt: Date.now(), lines: k.lines.map(({ name, amount, cat, how, rest }) => ({ name, amount, cat, how, ...(rest ? { rest } : {}) })) };
  state.receipts = [...state.receipts.filter((r) => r.id !== k.id), keep];
  ctx.persist();
  ctx.render();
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
  'Changes here are kept. Opening the whole kupon and saving it rebuilds its entries.': 'Ndryshimet këtu ruhen. Nëse hap gjithë kuponin dhe e ruan, shpenzimet e tij krijohen nga e para.',
});
