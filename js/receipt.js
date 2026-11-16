// Receipt scanning. The text is read on your phone (Tesseract OCR, bundled with the app);
// the photo is never uploaded anywhere.
const BASE = new URL('../vendor/tesseract/', import.meta.url).href;
const TESS_URL = BASE + 'tesseract.min.js';

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.Tesseract) return resolve();
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load the scanner. Try again.'));
    document.head.appendChild(s);
  });
}

// Shrink big photos so reading is quick.
async function prepare(file) {
  const img = await createImageBitmap(file);
  const max = 1800;
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale);
  c.height = Math.round(img.height * scale);
  const ctx = c.getContext('2d');
  ctx.filter = 'grayscale(1) contrast(1.4)';
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

// English and Albanian words that mark the total on a receipt.
const TOTAL_WORDS = /(total|totali|shuma|gjithsej|per t[eë] paguar|p[eë]r pages[eë]|vlera totale|vlera|amount due|to pay|grand|balance due|tot\.?)/i;
const SKIP_WORDS = /(subtotal|sub total|n[eë]ntotal|vat|tax|tvsh|change|kusur|kthim|mbetja|cash back|discount|zbritje|ulje|pa tvsh)/i;

function numbersIn(line, allowInt = false) {
  if (allowInt) {
    const withDec = numbersIn(line);
    if (withDec.length) return withDec;
    return [...line.matchAll(/(?<![\d.,])(\d{1,3}(?:[.,\s]\d{3})+|\d+)(?![\d.,]*\d)/g)].map((m) => parseFloat(m[1].replace(/[.,\s]/g, ''))).filter((n) => n > 0 && n < 10000000);
  }
  return [...line.matchAll(/(\d{1,3}(?:[.,\s]\d{3})*[.,]\d{2}|\d+[.,]\d{2})(?!\d)/g)].map((m) => {
    let n = m[1].replace(/\s/g, '');
    const lastSep = Math.max(n.lastIndexOf(','), n.lastIndexOf('.'));
    n = n.slice(0, lastSep).replace(/[.,]/g, '') + '.' + n.slice(lastSep + 1);
    return parseFloat(n);
  });
}

export function parseReceipt(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  let total = null;
  for (const l of lines) {
    if (TOTAL_WORDS.test(l) && !SKIP_WORDS.test(l)) {
      const n = numbersIn(l, true);
      if (n.length) total = n[n.length - 1];
    }
  }
  if (total == null) {
    const all = lines.flatMap(numbersIn).filter((n) => n < 100000);
    if (all.length) total = Math.max(...all);
  }
  const merchant = (lines.find((l) => /[a-z]{3,}/i.test(l) && !/\d{4,}/.test(l)) || '').replace(/[^\p{L}\p{N}&' -]/gu, '').trim();
  let date = null;
  const dm = text.match(/(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  const im = text.match(/(20\d{2})-(\d{2})-(\d{2})/);
  if (im) date = new Date(+im[1], +im[2] - 1, +im[3]);
  else if (dm) {
    let y = +dm[3];
    if (y < 100) y += 2000;
    date = new Date(y, +dm[2] - 1, +dm[1]);
  }
  if (date && (isNaN(date) || date > new Date() || date.getFullYear() < 2000)) date = null;
  return { total, merchant: merchant.slice(0, 40), date: date ? date.getTime() : null, text };
}

export async function scanReceipt(file, onProgress = () => {}) {
  onProgress('Loading the scanner…');
  await loadScript(TESS_URL);
  const canvas = await prepare(file);
  onProgress('Reading the receipt…');
  const worker = await window.Tesseract.createWorker(['eng', 'sqi'], 1, {
    workerPath: BASE + 'worker.min.js',
    corePath: BASE,
    langPath: BASE + 'lang',
    logger: (m) => {
      if (m.status === 'recognizing text') onProgress(`Reading the receipt… ${Math.round(m.progress * 100)}%`);
    },
  });
  try {
    const { data } = await worker.recognize(canvas);
    return parseReceipt(data.text || '');
  } finally {
    worker.terminate();
  }
}
