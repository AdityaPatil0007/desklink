// The phone page: connects to a PC running DeskLink and turns touch into mouse and keyboard.
let current = null;
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const myName = () => $('name').value.trim() || 'My phone';
const iPhone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;

function state(text, bad) { $('state').textContent = text; $('state').classList.toggle('bad', !!bad); }

/* ---------- connecting ---------- */

function begin() {
  if (current) return null;
  $('go').disabled = true;
  $('cancel').hidden = false;
  state('Looking for the PC…');
  current = newSession({ open: false, close() {} }, 'viewer');
  return current;
}
async function connectWithCode(code) {
  const s = begin();
  if (!s) return;
  const { address, key } = await Secure.derive(code);
  if (!s.ended) dial(s, address, key, undefined, () => state('Found it. Now confirm on the PC.'));
}
async function connectToMine(pc) {
  const s = begin();
  if (!s) return;
  const key = await Secure.importKey(pc.key);
  if (!s.ended) dial(s, pc.address, key, pc.id, () => state('Opening the screen…'));
}

function end(s, reason, silent) {
  if (s.ended) return;
  if (!silent) tell(s, { t: 'bye', why: reason });
  s.ended = true;
  clearInterval(s.beat);
  clearTimeout(s.limit);
  if (s.pc) s.pc.close();
  setTimeout(() => { s.conn.close(); if (s.peer) s.peer.destroy(); }, 300);
  if (current !== s) return;
  current = null;
  $('typing').blur();
  $('video').srcObject = null;
  $('viewer').hidden = true;
  $('home').hidden = false;
  $('go').disabled = false;
  $('cancel').hidden = true;
  if (!s.paired) state(s.quiet ? '' : reason, !s.quiet);
}
const hangUp = () => { if (current) { current.quiet = true; end(current, 'They disconnected.'); } };

async function onViewerMessage(s, m) {
  if (m.t === 'pong') { $('ping').textContent = `${Math.max(1, Math.round(performance.now() - m.at))} ms`; return; }
  if (m.t === 'paired' && !s.live) {
    const pc = { id: String(m.id), key: String(m.key), address: String(m.address), name: cleanName(m.pc) };
    save('pcs', [...read('pcs', []), pc]);
    s.paired = true;
    showPcs();
    $('target').value = '';
    return state('Added. From now on, just tap Connect.');
  }
  if (m.t === 'ok' && !s.live) return openViewer(s, m);
  if (!s.live) return;
  if (m.t === 'offer') return showOffer(s, m);
  if (m.t === 'ice') return videoSignal(s, m);
  if (m.t === 'shown') { $('screens').value = m.id; $('screens').disabled = false; }
}

function openViewer(s, m) {
  s.live = true;
  s.control = !!m.control;
  state('');
  $('home').hidden = true;
  $('viewer').hidden = false;
  $('waiting').hidden = false;
  $('keybar').hidden = true;
  $('remote').textContent = cleanName(m.name);
  $('ping').textContent = '';
  $('keys').hidden = !s.control;
  $('guide').hidden = !s.control || read('guided', false);
  $('screens').replaceChildren(...m.displays.map((d) => new Option(String(d.label), String(d.id))));
  $('screens').value = m.shown;
  $('screens').disabled = false;
  $('screens').hidden = m.displays.length < 2;
  setView(1, 0, 0);
  if (navigator.wakeLock) navigator.wakeLock.request('screen').catch(() => {});
}

function showPcs() {
  const pcs = read('pcs', []);
  $('mine').hidden = !pcs.length;
  $('code-title').textContent = pcs.length ? 'Connect with a code' : 'Add your PC, or connect with a code';
  $('pcs').replaceChildren(...pcs.map((pc) => {
    const li = document.createElement('li'), name = document.createElement('span'), go = document.createElement('button'), forget = document.createElement('button');
    name.textContent = pc.name;
    go.textContent = 'Connect';
    go.onclick = () => connectToMine(pc);
    forget.textContent = 'Forget';
    forget.className = 'quiet';
    forget.onclick = () => { if (confirm(`Forget ${pc.name}? You will need a new code to add it again.`)) { save('pcs', read('pcs', []).filter((x) => x.id !== pc.id)); showPcs(); } };
    li.append(name, forget, go);
    return li;
  }));
}

/* ---------- touch ---------- */

const drive = (m) => { if (current && current.live && current.control) tell(current, m); };
const click = (p, b) => { drive({ t: 'b', b, d: 1, ...p }); drive({ t: 'b', b, d: 0, ...p }); };
const stage = $('stage');
const fingers = new Map();
const view = { z: 1, x: 0, y: 0 };
let mode = null, start = null, last = null, pinch = null, hold = null;

function setView(z, x, y) {
  const w = stage.clientWidth, h = stage.clientHeight;
  view.z = Math.min(8, Math.max(1, z));
  view.x = Math.min(0, Math.max(w - w * view.z, x));
  view.y = Math.min(0, Math.max(h - h * view.z, y));
  $('video').style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`;
}
function grip() {
  const [a, b] = [...fingers.values()], box = stage.getBoundingClientRect();
  return { d: Math.max(20, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)), x: (a.clientX + b.clientX) / 2 - box.left, y: (a.clientY + b.clientY) / 2 - box.top };
}
const far = (e) => Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) > 10;

stage.addEventListener('pointerdown', (e) => {
  e.preventDefault(); // also keeps the phone keyboard open
  stage.setPointerCapture(e.pointerId);
  fingers.set(e.pointerId, e);
  clearTimeout(hold);
  if (fingers.size === 1) {
    mode = 'tap';
    start = last = e;
    hold = setTimeout(() => { mode = 'hold'; if (navigator.vibrate) navigator.vibrate(15); }, 450);
  } else if (fingers.size === 2) {
    if (mode === 'drag') drive({ t: 'r' });
    mode = 'pinch';
    pinch = grip();
  }
});
stage.addEventListener('pointermove', (e) => {
  if (!fingers.has(e.pointerId)) return;
  fingers.set(e.pointerId, e);
  if (mode === 'pinch' && fingers.size === 2) {
    const g = grip(), z = Math.min(8, Math.max(1, view.z * g.d / pinch.d)), k = z / view.z;
    setView(z, g.x - (pinch.x - view.x) * k, g.y - (pinch.y - view.y) * k);
    pinch = g;
    return;
  }
  if (mode === 'tap' && far(e)) {
    clearTimeout(hold);
    mode = 'scroll';
    const p = spot(start);
    if (p) drive({ t: 'm', ...p }); // scroll what is under the finger
  }
  if (mode === 'hold' && far(e)) {
    const p = spot(start);
    mode = p ? 'drag' : null;
    if (p) drive({ t: 'b', b: 0, d: 1, ...p });
  }
  if (mode === 'scroll') {
    const x = Math.trunc((last.clientX - e.clientX) * 3), y = Math.trunc((e.clientY - last.clientY) * 3);
    if (x || y) { drive({ t: 'w', x, y }); last = e; }
  }
  if (mode === 'drag') drive({ t: 'm', ...spot(e, true) });
});
function lift(e, cancelled) {
  if (!fingers.delete(e.pointerId)) return;
  clearTimeout(hold);
  const p = !cancelled && spot(start);
  if (mode === 'tap' && p) click(p, 0);
  if (mode === 'hold' && p) click(p, 2);
  if (mode === 'drag') drive({ t: 'b', b: 0, d: 0, ...spot(e, true) });
  mode = null;
}
stage.addEventListener('pointerup', (e) => lift(e));
stage.addEventListener('pointercancel', (e) => lift(e, true));
stage.addEventListener('contextmenu', (e) => e.preventDefault());

/* ---------- keyboard ---------- */

// Phone keyboards report changed text, not keys. So the text is compared with what was there before.
const field = $('typing');
const FILL = ' '.repeat(12); // something for Backspace to remove
let before = '';
const mods = new Set();
const resetField = () => { field.value = before = FILL; field.setSelectionRange(FILL.length, FILL.length); };

function press(code) {
  combo([...mods, code], drive);
  mods.clear();
  document.querySelectorAll('[data-mod]').forEach((b) => b.classList.remove('on'));
}
function type(text) {
  for (const part of text.split(/(\n)/)) {
    if (part === '\n') press('Enter');
    else if (mods.size && /^[a-z0-9]$/i.test(part)) press((/\d/.test(part) ? 'Digit' : 'Key') + part.toUpperCase());
    else for (let i = 0; i < part.length; i += 1000) drive({ t: 'x', s: part.slice(i, i + 1000) });
  }
}
field.addEventListener('input', (e) => {
  const a = [...before], b = [...field.value];
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same++;
  for (let i = same; i < a.length; i++) press('Backspace');
  if (b.length > same) type(b.slice(same).join(''));
  before = field.value;
  if (!e.isComposing && (before.length < 4 || before.length > 200 || before.endsWith('\n'))) resetField();
});
field.addEventListener('focus', () => { resetField(); $('keybar').hidden = false; $('keys').textContent = 'Hide keys'; });
field.addEventListener('blur', () => { $('keybar').hidden = true; $('keys').textContent = 'Keyboard'; });
for (const b of document.querySelectorAll('#keys, #keybar button')) b.addEventListener('pointerdown', (e) => e.preventDefault()); // keep focus
$('keys').onclick = () => (document.activeElement === field ? field.blur() : field.focus());
document.querySelectorAll('[data-mod]').forEach((b) => { b.onclick = () => { const m = b.dataset.mod; mods.has(m) ? mods.delete(m) : mods.add(m); b.classList.toggle('on', mods.has(m)); }; });
document.querySelectorAll('[data-key]').forEach((b) => { b.onclick = () => press(b.dataset.key); });

// iPhone draws its keyboard over the page, so shrink the view to what is really visible.
const vv = window.visualViewport;
const fit = () => { $('viewer').style.height = `${vv.height}px`; $('viewer').style.top = `${vv.offsetTop}px`; setView(view.z, view.x, view.y); };
if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); }

/* ---------- buttons ---------- */

$('connect').onsubmit = (e) => {
  e.preventDefault();
  const code = Secure.clean($('target').value);
  if (!Secure.valid(code)) return state('A code has 9 letters and numbers. It never contains I, O, 0 or 1.', true);
  $('target').blur();
  connectWithCode(code).catch((err) => { console.error(err); if (current) end(current, 'Could not connect.'); });
};
$('cancel').onclick = $('leave').onclick = hangUp;
$('understood').onclick = () => { save('guided', true); $('guide').hidden = true; };
$('video').onresize = () => { $('waiting').hidden = true; };
$('screens').onchange = () => { $('screens').disabled = true; setView(1, 0, 0); tell(current, { t: 'screen', id: $('screens').value }); };
$('name').value = read('name', iPhone ? 'My iPhone' : 'My phone');
$('name').onchange = () => save('name', $('name').value.trim());
window.addEventListener('pagehide', hangUp);
if (!installed) {
  $('install').hidden = false;
  $('install').textContent = iPhone
    ? 'First add this page to your home screen: in Safari tap Share, then Add to Home Screen. Open DeskLink from there before you add your PC.'
    : 'First add this page to your home screen: in Chrome tap the ⋮ menu, then Add to Home screen. Open DeskLink from there.';
}
showPcs();
