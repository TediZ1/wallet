// The kupon camera: a full-screen view of the phone's back camera with a frame to line up the
// kupon. Take one photo or several in a row, then tap Done and they are read one after another.
// It watches for the fiscal QR code while you aim, so you know the kupon is sharp enough.
// If the camera can't be opened (no permission, old phone), the phone's own camera app is used.
import { SQ, tr, trn } from './i18n.js';

let open = false;

export function cameraSupported() {
  return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
}

// onDone(files): called with the photos taken (File objects). onPick(): "choose pictures" instead.
// onFallback(): the camera couldn't start, use the phone's camera app.
export async function openKuponCamera({ onDone, onPick, onFallback, buzz = () => {} }) {
  if (open) return;
  if (!cameraSupported()) return onFallback();
  open = true;
  const shots = [];
  const el = document.createElement('div');
  el.className = 'kcam';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', tr('Kupon camera'));
  el.innerHTML = `
    <video class="kcam-video" playsinline muted autoplay></video>
    <div class="kcam-frame" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
    <div class="kcam-top">
      <button class="kcam-round" data-k="close" aria-label="${tr('Close')}">✕</button>
      <p class="kcam-hint" role="status" aria-live="polite">${tr('Starting the camera…')}</p>
      <button class="kcam-round" data-k="torch" aria-label="${tr('Flash')}" hidden>⚡</button>
    </div>
    <div class="kcam-flash" aria-hidden="true"></div>
    <div class="kcam-bottom">
      <button class="kcam-side" data-k="pick"><span>🖼️</span>${tr('Choose pictures')}</button>
      <button class="kcam-shutter" data-k="shot" aria-label="${tr('Take a photo')}" disabled><span></span></button>
      <button class="kcam-side kcam-done" data-k="done" disabled><b class="kcam-count">0</b>${tr('Done')}</button>
    </div>`;
  document.body.appendChild(el);
  document.body.classList.add('noscroll');
  const $ = (q) => el.querySelector(q);
  const video = $('video');
  const hint = $('.kcam-hint');
  let stream = null, track = null, torchOn = false, timer = null, detector = null, busy = false;

  const setHint = (t, ok = false) => { hint.textContent = t; el.classList.toggle('qr-ok', ok); };
  const idleHint = () => (shots.length
    ? trn(shots.length, '{n} kupon taken. Take the next one or tap Done.', '{n} kupons taken. Take the next one or tap Done.', { n: shots.length })
    : tr('Fit the whole kupon inside the frame'));

  const close = () => {
    if (!open) return;
    open = false;
    clearInterval(timer);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    document.removeEventListener('keydown', onKey);
    el.remove();
    document.body.classList.remove('noscroll');
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);

  $('[data-k="close"]').onclick = close;
  $('[data-k="pick"]').onclick = () => { const had = shots.slice(); close(); had.length ? onDone(had) : onPick(); };
  $('[data-k="done"]').onclick = () => { const had = shots.slice(); close(); if (had.length) onDone(had); };

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
    });
  } catch (err) {
    close();
    return onFallback(err);
  }
  if (!open) { stream.getTracks().forEach((t) => t.stop()); return; }
  track = stream.getVideoTracks()[0];
  video.srcObject = stream;
  try { await video.play(); } catch { /* autoplay is allowed for muted video */ }
  // Sharper photos of paper: ask for continuous focus where the phone supports it.
  try { const c = track.getCapabilities?.() || {}; if (c.focusMode?.includes('continuous')) await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch { /* not supported */ }
  try {
    const caps = track.getCapabilities?.() || {};
    if (caps.torch) {
      const b = $('[data-k="torch"]');
      b.hidden = false;
      b.onclick = async () => {
        torchOn = !torchOn;
        try { await track.applyConstraints({ advanced: [{ torch: torchOn }] }); b.classList.toggle('on', torchOn); } catch { torchOn = !torchOn; }
      };
    }
  } catch { /* no torch */ }
  $('[data-k="shot"]').disabled = false;
  setHint(idleHint());

  // Look for the fiscal QR code while aiming.
  if ('BarcodeDetector' in window) {
    try { detector = new window.BarcodeDetector({ formats: ['qr_code'] }); } catch { detector = null; }
  }
  if (detector) {
    timer = setInterval(async () => {
      if (busy || video.readyState < 2) return;
      busy = true;
      try {
        const codes = await detector.detect(video);
        const ok = codes.some((c) => /tatime\.gov\.al|iic=/i.test(c.rawValue || ''));
        setHint(ok ? tr('QR code found. Hold still and take the photo.') : idleHint(), ok);
      } catch { /* try again next time */ }
      busy = false;
    }, 600);
  }

  $('[data-k="shot"]').onclick = async () => {
    const btn = $('[data-k="shot"]');
    if (btn.disabled) return;
    btn.disabled = true;
    el.classList.add('snap');
    setTimeout(() => el.classList.remove('snap'), 180);
    buzz();
    try {
      const file = await takePhoto(track, video, shots.length + 1);
      shots.push(file);
      $('.kcam-count').textContent = shots.length;
      $('[data-k="done"]').disabled = false;
      setHint(idleHint());
    } catch {
      setHint(tr("Couldn't take the photo. Try again."));
    }
    btn.disabled = false;
  };
}

// A full-resolution still where the phone allows it, otherwise the current video frame.
async function takePhoto(track, video, n) {
  let blob = null;
  if ('ImageCapture' in window) {
    try { blob = await new window.ImageCapture(track).takePhoto(); } catch { blob = null; }
  }
  if (!blob) {
    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext('2d').drawImage(video, 0, 0);
    blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('blob'))), 'image/jpeg', 0.92));
  }
  return new File([blob], `kupon-${Date.now()}-${n}.jpg`, { type: blob.type || 'image/jpeg' });
}

Object.assign(SQ, {
  'Kupon camera': 'Kamera e kuponave',
  'Starting the camera…': 'Po hap kamerën…',
  'Flash': 'Drita',
  'Done': 'Gati',
  'Fit the whole kupon inside the frame': 'Fute gjithë kuponin brenda kornizës',
  '{n} kupon taken. Take the next one or tap Done.': 'U bë {n} kupon. Bëj tjetrin ose shtyp Gati.',
  '{n} kupons taken. Take the next one or tap Done.': 'U bënë {n} kupona. Bëj tjetrin ose shtyp Gati.',
  'QR code found. Hold still and take the photo.': 'U gjet kodi QR. Mbaje drejt dhe bëj foton.',
  "Couldn't take the photo. Try again.": 'Nuk u bë fotoja. Provo përsëri.',
  "The camera didn't open, so the phone's camera app is used.": 'Kamera nuk u hap, prandaj po përdoret aplikacioni i kamerës së telefonit.',
});
