// Shared by the PC app and the phone page. Each of them defines its own end(session, reason, silent).
const $ = (id) => document.getElementById(id);
// These servers only tell each PC its own public address. Screen and input go directly between the two PCs.
const ICE = { iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }] };
const PEER_OPTIONS = { debug: 0, config: ICE };
const LOST_AFTER = 12000;
const CLIP_CHUNK = 2500, CLIP_MAX = 1000000;

const cleanName = (n) => String(n || 'Someone').replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 40) || 'Someone';

function newSession(conn, role) {
  return { conn, role, queue: Promise.resolve(), nonce: Secure.nonce(), proven: false, live: false, ended: false, control: false, ice: [], clip: '' };
}
function tell(s, msg) {
  if (!s.ended && s.conn.open) s.conn.send(msg);
}

// Messages are handled strictly one after the other.
function listen(s, handler) {
  s.conn.on('data', (m) => {
    if (!m || typeof m !== 'object') return;
    s.seen = Date.now();
    s.queue = s.queue.then(() => (s.ended ? null : handler(s, m)))
      .catch((e) => { console.error(e); end(s, 'Something went wrong with the connection.'); });
  });
  s.conn.on('close', () => end(s, 'The connection was closed.', true));
  s.conn.on('error', (e) => { console.error(e); end(s, 'The connection failed.', true); });
}

function heartbeat(s) {
  s.seen = Date.now();
  s.beat = setInterval(() => {
    if (Date.now() - s.seen > LOST_AFTER) return end(s, 'The connection was lost.');
    tell(s, { t: 'ping', at: performance.now() });
  }, 2000);
}

// Video runs over its own connection. It is set up through the already proven one.
function openVideo(s) {
  const pc = s.pc = new RTCPeerConnection(ICE);
  pc.onicecandidate = (e) => tell(s, { t: 'ice', c: e.candidate && e.candidate.toJSON() });
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') end(s, 'The picture could not get through.'); };
  return pc;
}
async function videoSignal(s, m) {
  if (m.t === 'ice') {
    if (!s.pc || !s.pc.remoteDescription) s.ice.push(m.c);
    else if (m.c) await s.pc.addIceCandidate(m.c);
    return;
  }
  await s.pc.setRemoteDescription({ type: m.t, sdp: m.sdp });
  for (const c of s.ice.splice(0)) if (c) await s.pc.addIceCandidate(c);
}

function sendClip(s, text, paste) {
  if (text.length > CLIP_MAX) return false;
  for (let i = 0; i < text.length; i += CLIP_CHUNK) {
    tell(s, { t: 'clip', s: text.slice(i, i + CLIP_CHUNK), end: i + CLIP_CHUNK >= text.length, paste });
  }
  return true;
}
/* ---------- the viewing side ---------- */

// Finds the other PC and proves, both ways, that both know the same secret.
// `device` is only set for a phone that was added on the PC.
function dial(s, address, key, device, onProven) {
  s.limit = setTimeout(() => end(s, 'Could not reach the other PC. One of the two networks may be blocking the connection.'), 30000);
  const peer = s.peer = new peerjs.Peer(PEER_OPTIONS);
  peer.on('error', (e) => {
    if (e.type === 'peer-unavailable') return end(s, device ? 'Your PC is not online. It must be on, awake, and have DeskLink open.' : 'No PC is online with this code. Check the code, and that DeskLink is open there.');
    if (!s.proven) end(s, 'No connection to the internet.');
  });
  peer.on('open', () => {
    if (s.ended || s.dialed) return;
    s.dialed = true;
    s.conn = peer.connect(address, { serialization: 'json', reliable: true });
    listen(s, async (_, m) => {
      if (m.t === 'bye') return end(s, String(m.why).slice(0, 120), true);
      if (s.proven) return m.t === 'ping' ? tell(s, { t: 'pong', at: m.at }) : onViewerMessage(s, m);
      const ok = m.t === 'proof' && await Secure.check(key, String(m.p), 'host', s.conn.peerConnection, false, String(m.n), s.nonce);
      if (!ok) return end(s, 'The other PC could not prove it knows this code.');
      s.proven = true;
      clearTimeout(s.limit);
      tell(s, { t: 'proof', name: myName(), p: await Secure.prove(key, 'viewer', s.conn.peerConnection, false, String(m.n), s.nonce) });
      heartbeat(s);
      onProven();
    });
    s.conn.on('open', () => tell(s, { t: 'hello', n: s.nonce, d: device }));
  });
}

async function showOffer(s, m) {
  const pc = openVideo(s);
  pc.ontrack = (e) => {
    e.receiver.jitterBufferTarget = 0; // as little delay as possible
    $('video').srcObject = new MediaStream([e.track]);
  };
  await videoSignal(s, m);
  await pc.setLocalDescription(await pc.createAnswer());
  tell(s, { t: 'answer', sdp: pc.localDescription.sdp });
}

// Position on the remote screen as 0..1, or null in the black borders.
function spot(e, clampIt) {
  const v = $('video'), box = v.getBoundingClientRect();
  if (!v.videoWidth) return null;
  const scale = Math.min(box.width / v.videoWidth, box.height / v.videoHeight);
  const w = v.videoWidth * scale, h = v.videoHeight * scale;
  let x = (e.clientX - box.left - (box.width - w) / 2) / w;
  let y = (e.clientY - box.top - (box.height - h) / 2) / h;
  if (!clampIt && (x < 0 || x > 1 || y < 0 || y > 1)) return null;
  x = Math.min(1, Math.max(0, x)); y = Math.min(1, Math.max(0, y));
  return { x, y };
}

function combo(keys, sendOne) {
  keys.forEach((c) => sendOne({ t: 'k', c, d: 1 }));
  [...keys].reverse().forEach((c) => sendOne({ t: 'k', c, d: 0 }));
}
