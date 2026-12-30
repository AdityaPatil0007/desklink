// The code itself never leaves the two PCs. From it both sides derive:
//  - an address, used to find each other on the public PeerJS meeting server
//  - a secret key, used to prove to each other that they know the code
// The proof covers both ends' encryption fingerprints, so nobody in between
// (the meeting server included) can sit in the middle of the connection.
const Secure = (() => {
  const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0 or 1
  const enc = new TextEncoder();
  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

  const newCode = () => [...crypto.getRandomValues(new Uint8Array(9))].map((b) => ALPHABET[b & 31]).join('');
  const clean = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const valid = (s) => s.length === 9 && [...s].every((c) => ALPHABET.includes(c));
  const pretty = (s) => s.replace(/(.{3})(?=.)/g, '$1 ');
  const nonce = () => hex(crypto.getRandomValues(new Uint8Array(16)));

  const unhex = (h) => Uint8Array.from(h.match(/../g), (b) => parseInt(b, 16));
  const importKey = (h) => crypto.subtle.importKey('raw', unhex(h), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);

  async function derive(code) {
    const base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('desklink-v1'), iterations: 600000 }, base, 512);
    return { address: 'desklink-' + hex(bits.slice(0, 16)), key: await importKey(hex(bits.slice(32))) };
  }

  const fingerprint = (desc) => {
    const all = [...desc.sdp.matchAll(/^a=fingerprint:(.+?)\s*$/gm)].map((m) => m[1].toLowerCase());
    if (!all.length) throw new Error('No encryption fingerprint');
    return [...new Set(all)].sort().join(',');
  };

  // Both sides build the same text: role | host nonce | viewer nonce | host cert | viewer cert
  function transcript(role, pc, iAmHost, hostNonce, viewerNonce) {
    const mine = fingerprint(pc.localDescription), theirs = fingerprint(pc.remoteDescription);
    return enc.encode([role, hostNonce, viewerNonce, iAmHost ? mine : theirs, iAmHost ? theirs : mine].join('|'));
  }
  const prove = async (key, ...a) => hex(await crypto.subtle.sign('HMAC', key, transcript(...a)));
  const check = (key, proof, ...a) => {
    if (!/^[0-9a-f]{64}$/.test(proof)) return false;
    return crypto.subtle.verify('HMAC', key, unhex(proof), transcript(...a));
  };

  return { newCode, clean, valid, pretty, nonce, derive, importKey, prove, check };
})();
