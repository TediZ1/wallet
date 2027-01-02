// Screens for fuel and km: the small "Car" box on a fuel entry or a fuel kupon, the Car card in
// Insights and the Car sheet with refuels and stations. The maths is in fuel.js.
import { SQ, tr, trn, formatDate } from './i18n.js';
import { carStats, defaultVehicle, vehicles, lastOdo, checkOdo, stationName } from './fuel.js';

let ctx = null;
export function initFuelUI(c) { ctx = c; }
const st = () => ctx.getState();
const km = (n) => Math.round(n).toLocaleString('en-US').replace(/,/g, '\u202f'); // 123 450
const num = (v) => { const n = parseFloat(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) && n > 0 ? n : null; };
const shortDate = (ts) => formatDate(ts, { day: 'numeric', month: 'short' });
const carName = (v) => v?.name || tr('My car');

// Stations you have used, most used first.
function knownStations() {
  const count = {};
  for (const t of st().txs) if (t.fuel?.station) count[t.fuel.station] = (count[t.fuel.station] || 0) + 1;
  return Object.entries(count).sort((a, b) => b[1] - a[1]).map(([s]) => s);
}
export const lastStation = () => {
  const f = st().txs.filter((t) => t.fuel?.station).sort((a, b) => b.date - a.date)[0];
  return f?.fuel.station || '';
};

// A new refuel: full tank, same station as last time.
export const newFuel = (station = '') => ({ vehicleId: defaultVehicle(st()).id, odo: null, litres: null, full: true, station: station || lastStation() });

// The "Car" box. f is changed in place as you type. getAmount() gives the amount paid, for the price per litre.
export function mountFuelBox(el, f, { getDate = () => Date.now(), getAmount = () => null, skipId = null } = {}) {
  const stations = knownStations();
  if (f.station && !stations.includes(f.station)) stations.unshift(f.station);
  el.hidden = false;
  el.innerHTML = `
    <p class="label">⛽ ${tr('Car')}</p>
    <div class="car-box">
      <div class="kupon-two">
        <label class="kupon-field">${tr('Km on the dashboard')}<input id="fOdo" inputmode="numeric" autocomplete="off" placeholder="${tr('e.g. 123450')}" value="${f.odo ?? ''}"></label>
        <label class="kupon-field">${tr('Litres')}<input id="fLit" inputmode="decimal" autocomplete="off" placeholder="${tr('optional')}" value="${f.litres ?? ''}"></label>
      </div>
      <p class="muted small car-hint" id="fHint" role="status" aria-live="polite"></p>
      <div class="chips" id="fFull" role="group" aria-label="${tr('Full tank?')}">
        <button class="chip" data-full="1">${tr('Full tank')}</button><button class="chip" data-full="0">${tr('Not full')}</button>
      </div>
      <label class="kupon-field">${tr('Station')}<input id="fSt" list="fStList" autocomplete="off" placeholder="${tr('e.g. Shell')}" value="${ctx.esc(f.station || '')}"></label>
      <datalist id="fStList">${stations.map((s) => `<option value="${ctx.esc(s)}">`).join('')}</datalist>
      ${stations.length ? `<div class="chips scroll" id="fStChips">${stations.slice(0, 5).map((s) => `<button class="chip" data-st="${ctx.esc(s)}">${ctx.esc(s)}</button>`).join('')}</div>` : ''}
    </div>`;
  const $ = (s) => el.querySelector(s);
  const hint = () => {
    const parts = [];
    const v = f.vehicleId;
    const check = checkOdo(st(), f.odo, getDate(), v, skipId);
    if (check?.kind === 'lower') parts.push(`⚠️ ${tr('Lower than last time ({km} km on {date}). Check the number.', { km: km(check.prev.odo), date: shortDate(check.prev.date) })}`);
    else if (check?.kind === 'far') parts.push(`⚠️ ${tr('{km} km since last time. Is that right?', { km: km(check.km) })}`);
    else if (check?.kind === 'ok') parts.push(tr('{km} km since the last refuel', { km: km(check.km) }));
    else if (f.odo == null) {
      const prev = lastOdo(st(), v, getDate(), skipId);
      parts.push(prev ? tr('Last time: {km} km on {date}', { km: km(prev.odo), date: shortDate(prev.date) }) : tr('Type the total km on the dashboard. From the next refuel on, the app works out the km in between.'));
    }
    const amt = getAmount();
    if (f.litres && amt > 0) parts.push(tr('{price} per litre', { price: ctx.money(amt / f.litres) }));
    $('#fHint').textContent = parts.join(' · ');
  };
  const renderFull = () => el.querySelectorAll('[data-full]').forEach((b) => b.classList.toggle('on', (b.dataset.full === '1') === (f.full !== false)));
  const renderSt = () => el.querySelectorAll('[data-st]').forEach((b) => b.classList.toggle('on', b.dataset.st === f.station));
  $('#fOdo').addEventListener('input', (e) => { const n = num(e.target.value); f.odo = n != null ? Math.round(n) : null; hint(); });
  $('#fLit').addEventListener('input', (e) => { const n = num(e.target.value); f.litres = n != null ? Math.round(n * 100) / 100 : null; hint(); });
  $('#fSt').addEventListener('input', (e) => { f.station = e.target.value.trim(); renderSt(); });
  el.querySelectorAll('[data-full]').forEach((b) => (b.onclick = () => { f.full = b.dataset.full === '1'; renderFull(); }));
  el.querySelectorAll('[data-st]').forEach((b) => (b.onclick = () => { f.station = b.dataset.st; $('#fSt').value = f.station; renderSt(); }));
  renderFull(); renderSt(); hint();
  return { refresh: hint };
}

// What is kept on the entry.
export const cleanFuel = (f) => ({ vehicleId: f.vehicleId || defaultVehicle(st()).id, odo: f.odo ?? null, litres: f.litres ?? null, full: f.full !== false, station: (f.station || '').trim(), ...(f.amount ? { amount: f.amount } : {}) });

// The station from a kupon's shop name, e.g. "SHELL ALBANIA SHPK" → "Shell".
export const stationFromShop = (merchant) => stationName(merchant);

// ---------- The Car card (Insights) ----------
export function carCard() {
  const state = st();
  const s = carStats(state);
  if (!s.fills.length) return '';
  const best = s.stations.find((x) => x.avgPrice != null);
  const lines = [];
  if (s.next) lines.push(`<div class="kv"><span>${tr('Next refuel')}</span><b>${s.next.daysLeft <= 0 ? tr('about now') : trn(s.next.daysLeft, 'in about {n} day', 'in about {n} days')}</b></div>`);
  if (s.per100 != null) lines.push(`<div class="kv"><span>${tr('Uses')}</span><b>${tr('{n} litres / 100 km', { n: s.per100.toLocaleString() })}</b></div>`);
  if (s.perKm != null) lines.push(`<div class="kv"><span>${tr('Each km costs')}</span><b>${ctx.money(s.perKm)}</b></div>`);
  if (best && s.stations.filter((x) => x.avgPrice != null).length > 1) lines.push(`<div class="kv"><span>${tr('Cheapest fuel')}</span><b>${ctx.esc(best.station)} · ${tr('{price} / litre', { price: ctx.money(best.avgPrice) })}</b></div>`);
  if (!lines.length) lines.push(`<p class="muted small">${s.fills.some((f) => f.odo != null) ? tr('One more full tank with the km and the app can tell how far you go.') : tr('Add the km on the dashboard when you refuel, and the app works out how far you go and what a km costs.')}</p>`);
  return `<section class="blk"><h2>⛽ ${ctx.esc(carName(defaultVehicle(state)))}</h2>
    <button class="card car-card" data-action="car">
      <div class="kv"><span>${tr('Last refuel')}</span><b>${ctx.esc(s.last.station || '')}${s.last.station ? ' · ' : ''}${shortDate(s.last.date)}</b></div>
      ${lines.join('')}
      <small class="car-more">${tr('Refuels and stations')} ›</small>
    </button></section>`;
}

// ---------- The Car sheet ----------
export function openCar() {
  const state = st();
  const v = defaultVehicle(state);
  const s = carStats(state, v.id);
  const rows = s.fills.slice().reverse();
  const segByEnd = new Map(s.segments.map((g) => [g.to.id, g]));
  const priced = s.stations.filter((x) => x.avgPrice != null);
  const cheapest = priced[0]?.avgPrice;
  ctx.openSheet(`
    <div class="sheet-head"><h2>⛽ ${ctx.esc(carName(v))}</h2><button class="x" data-action="close">✕</button></div>
    ${s.next ? `<div class="rhythm car ${s.next.daysLeft <= 1 ? 'soon' : ''}">
      <div><small>${tr('Next refuel')}</small><b>${s.next.daysLeft <= 0 ? tr('about now') : trn(s.next.daysLeft, 'in about {n} day', 'in about {n} days')}</b><small>${formatDate(s.next.date, { weekday: 'short', day: 'numeric', month: 'short' })}</small></div>
      <div><small>${tr('Since the last one')}</small><b>~${km(s.next.kmSince)} km</b><small>${tr('about {km} km left', { km: km(s.next.kmLeft) })}</small></div>
    </div>` : ''}
    <div class="stats three">
      <div class="stat"><small>${tr('Uses')}</small><b>${s.per100 != null ? s.per100.toLocaleString() : '–'}</b><small>${tr('litres / 100 km')}</small></div>
      <div class="stat"><small>${tr('Each km')}</small><b>${s.perKm != null ? ctx.money(s.perKm) : '–'}</b><small>${tr('fuel only')}</small></div>
      <div class="stat"><small>${tr('A day')}</small><b>${s.kmPerDay != null ? km(s.kmPerDay) : '–'}</b><small>km</small></div>
    </div>
    <div class="stats">
      <div class="stat"><small>${tr('Fuel this month')}</small><b>${ctx.money(s.monthSpent)}</b><small>${trn(s.monthFills, '{n} refuel', '{n} refuels')}</small></div>
      <div class="stat"><small>${tr('One full tank takes you')}</small><b>${s.kmPerTank != null ? km(s.kmPerTank) + ' km' : '–'}</b><small>${trn(s.segments.length, 'from {n} full tank', 'from {n} full tanks')}</small></div>
    </div>
    ${!s.segments.length ? `<div class="note">${tr('How it works: each time you refuel, type the total km on the dashboard and fill the tank to the top. After two full tanks the app knows how far you go, what a km costs and when you will need fuel again.')}</div>` : ''}
    ${s.stations.length ? `<h3>${tr('Stations')}</h3>
    <div class="card">${s.stations.map((x) => `<div class="station-row"><span class="grow"><b>${ctx.esc(x.station)}</b>${x.avgPrice === cheapest && priced.length > 1 ? ` <span class="pill on">${tr('cheapest')}</span>` : ''}<small>${trn(x.fills, '{n} refuel', '{n} refuels')}${x.lastPrice ? ' · ' + tr('last {price} / litre', { price: ctx.money(x.lastPrice) }) : ''}${x.perKm != null ? ' · ' + tr('{price} a km', { price: ctx.money(x.perKm) }) : ''}</small></span><b>${x.avgPrice != null ? tr('{price} / litre', { price: ctx.money(x.avgPrice) }) : '–'}</b></div>`).join('')}</div>
    <p class="muted small">${priced.length ? tr('Price per litre is worked out from what you paid and the litres. Km per tank for a station shows after 3 full tanks there; how you drive changes it much more than the fuel does.') : tr('Add the litres (printed on the fuel kupon) to compare prices per litre.')}</p>` : ''}
    <h3>${tr('Refuels')}</h3>
    <div class="list car-rows">${rows.map((f) => {
      const g = segByEnd.get(f.id);
      const bits = [f.odo != null ? km(f.odo) + ' km' : tr('no km'), f.litres ? tr('{n} litres', { n: f.litres.toLocaleString() }) : null, f.full ? null : tr('not full'), g ? tr('{km} km since the last full tank', { km: km(g.km) }) + (g.litres ? ' · ' + tr('{n} litres / 100 km', { n: (Math.round((g.litres / g.km) * 1000) / 10).toLocaleString() }) : '') : null].filter(Boolean);
      return `<button class="row" data-action="editTx" data-id="${f.id}"><span class="ico tone-transport">⛽</span><span class="grow"><b>${ctx.esc(f.station || tr('Fuel'))} · ${shortDate(f.date)}</b><small>${bits.join(' · ')}</small></span><span class="amt">${ctx.money(f.amount)}</span></button>`;
    }).join('')}</div>
    <h3>${tr('Details')}</h3>
    <div class="card form"><label>${tr('Name of the car')}<input id="carName" placeholder="${tr('My car')}" value="${ctx.esc(v.name || '')}"></label></div>
  `, (root) => {
    root.querySelector('#carName').onchange = (e) => { vehicles(st()).find((x) => x.id === v.id).name = e.target.value.trim(); ctx.persist(); ctx.render(); };
  });
}

Object.assign(SQ, {
  'Car': 'Makina',
  'My car': 'Makina ime',
  'Km on the dashboard': 'Km në panel',
  'e.g. 123450': 'p.sh. 123450',
  'Litres': 'Litra',
  'optional': 'jo e detyrueshme',
  'Full tank?': 'Plot depozita?',
  'Full tank': 'Depozita plot',
  'Not full': 'Jo plot',
  'Station': 'Karburanti',
  'e.g. Shell': 'p.sh. Shell',
  'Lower than last time ({km} km on {date}). Check the number.': 'Më pak se herën e kaluar ({km} km më {date}). Kontrollo numrin.',
  '{km} km since last time. Is that right?': '{km} km nga herën e kaluar. A është e saktë?',
  '{km} km since the last refuel': '{km} km nga mbushja e fundit',
  'Last time: {km} km on {date}': 'Herën e kaluar: {km} km më {date}',
  'Type the total km on the dashboard. From the next refuel on, the app works out the km in between.': 'Shkruaj km totale në panel. Nga mbushja tjetër, aplikacioni llogarit km mes tyre.',
  '{price} per litre': '{price} për litër',
  'Next refuel': 'Mbushja tjetër',
  'about now': 'rreth tani',
  'in about {n} day': 'pas rreth {n} dite',
  'in about {n} days': 'pas rreth {n} ditësh',
  'Uses': 'Harxhon',
  '{n} litres / 100 km': '{n} litra / 100 km',
  '{n} litres': '{n} litra',
  'Each km costs': 'Çdo km kushton',
  'Cheapest fuel': 'Karburanti më i lirë',
  '{price} / litre': '{price} / litre',
  'One more full tank with the km and the app can tell how far you go.': 'Edhe një depozitë plot me km dhe aplikacioni të thotë sa larg shkon.',
  'Add the km on the dashboard when you refuel, and the app works out how far you go and what a km costs.': 'Shkruaj km në panel kur mbush, dhe aplikacioni llogarit sa larg shkon dhe sa kushton një km.',
  'Last refuel': 'Mbushja e fundit',
  'Refuels and stations': 'Mbushjet dhe karburantet',
  'Since the last one': 'Nga e fundit',
  'about {km} km left': 'rreth {km} km mbeten',
  'litres / 100 km': 'litra / 100 km',
  'Each km': 'Çdo km',
  'fuel only': 'vetëm karburanti',
  'A day': 'Në ditë',
  'Fuel this month': 'Karburant këtë muaj',
  '{n} refuel': '{n} mbushje',
  '{n} refuels': '{n} mbushje',
  'One full tank takes you': 'Një depozitë plot të çon',
  'from {n} full tank': 'nga {n} depozitë plot',
  'from {n} full tanks': 'nga {n} depozita plot',
  'How it works: each time you refuel, type the total km on the dashboard and fill the tank to the top. After two full tanks the app knows how far you go, what a km costs and when you will need fuel again.': 'Si funksionon: sa herë mbush, shkruaj km totale në panel dhe mbush depozitën plot. Pas dy depozitave plot, aplikacioni di sa larg shkon, sa kushton një km dhe kur do të duhet karburant përsëri.',
  'Stations': 'Karburantet',
  'cheapest': 'më i liri',
  'last {price} / litre': 'e fundit {price} / litër',
  '{price} a km': '{price} për km',
  'Price per litre is worked out from what you paid and the litres. Km per tank for a station shows after 3 full tanks there; how you drive changes it much more than the fuel does.': 'Çmimi për litër llogaritet nga sa pagove dhe litrat. Km për depozitë te një karburant shfaqen pas 3 depozitave plot atje; mënyra si ngas e ndryshon shumë më tepër se karburanti.',
  'Add the litres (printed on the fuel kupon) to compare prices per litre.': 'Shto litrat (shkruhen në kuponin e karburantit) për të krahasuar çmimet për litër.',
  'Refuels': 'Mbushjet',
  'no km': 'pa km',
  'not full': 'jo plot',
  '{km} km since the last full tank': '{km} km nga depozita e fundit plot',
  'Name of the car': 'Emri i makinës',
});
