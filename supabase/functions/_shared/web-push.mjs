/* Web Push with Web Crypto alone: message encryption (RFC 8291, aes128gcm) and the signed
   sender header (RFC 8292). No package, so there is nothing to keep patched and the same file
   is tested under Node against the RFC's own worked example, in samples/pushsendertest.mjs. */
const P256 = { name: "ECDH", namedCurve: "P-256" };
const SIGN = { name: "ECDSA", namedCurve: "P-256" };
const RECORD_SIZE = 4096;
const TOKEN_LIFE = 12 * 3600;
const TOKEN_REUSE = 3600 * 1000;
const text = new TextEncoder();

export function b64url(bytes) {
  let out = "";
  for (const byte of new Uint8Array(bytes)) out += String.fromCharCode(byte);
  return btoa(out).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function unb64url(value) {
  return Uint8Array.from(atob(String(value).replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
}
function join(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  parts.forEach(p => { out.set(p, at); at += p.length; });
  return out;
}
async function hkdf(salt, secret, info, length) {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

/* `fixed` is for the worked example only: reusing a key or salt would break the encryption. */
export async function encryptPayload(phone, message, fixed = {}) {
  const salt = fixed.salt || crypto.getRandomValues(new Uint8Array(16));
  const keyPair = fixed.keyPair || await crypto.subtle.generateKey(P256, true, ["deriveBits"]);
  const theirs = unb64url(phone.p256dh);
  const ours = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "ECDH", public: await crypto.subtle.importKey("raw", theirs, P256, false, []) }, keyPair.privateKey, 256));
  const secret = await hkdf(unb64url(phone.auth), shared, join(text.encode("WebPush: info\0"), theirs, ours), 32);
  const key = await crypto.subtle.importKey("raw",
    await hkdf(salt, secret, text.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const iv = await hkdf(salt, secret, text.encode("Content-Encoding: nonce\0"), 12);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key,
    join(text.encode(message), new Uint8Array([2]))));
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, RECORD_SIZE);
  return join(salt, size, new Uint8Array([ours.length]), ours, body);
}

/* Kept for an hour per service: Apple refuses a sender that signs a new one more often. */
const tokens = new Map();
export async function vapidHeader(endpoint, keys, now = Date.now()) {
  const audience = new URL(endpoint).origin;
  const held = tokens.get(audience + keys.VAPID_PUBLIC_KEY);
  if (held && now - held.at < TOKEN_REUSE) return held.header;
  const point = unb64url(keys.VAPID_PUBLIC_KEY);
  const key = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", d: keys.VAPID_PRIVATE_KEY,
    x: b64url(point.slice(1, 33)), y: b64url(point.slice(33)) }, SIGN, false, ["sign"]);
  const part = value => b64url(text.encode(JSON.stringify(value)));
  const unsigned = part({ typ: "JWT", alg: "ES256" }) + "." +
    part({ aud: audience, exp: Math.floor(now / 1000) + TOKEN_LIFE, sub: keys.VAPID_SUBJECT });
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, text.encode(unsigned));
  const header = `vapid t=${unsigned}.${b64url(signature)}, k=${keys.VAPID_PUBLIC_KEY}`;
  tokens.set(audience + keys.VAPID_PUBLIC_KEY, { at: now, header });
  return header;
}

/* An athlete writes their own address, so without this list the sender would post to any
   server an account names. */
const SERVICES = [/\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^jmt17\.google\.com$/,
  /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
export function pushServiceAllowed(endpoint) {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && !url.port && !url.username && !url.password &&
      SERVICES.some(service => service.test(url.hostname));
  } catch (_) {
    return false;
  }
}

/* "sent", "gone" when the service says the address is dead, or "failed". */
export async function sendPush({ phone, message, seconds, keys, now, fetch }) {
  if (!pushServiceAllowed(phone.endpoint)) return "failed";
  const response = await fetch(phone.endpoint, {
    method: "POST",
    redirect: "manual",
    headers: {
      Authorization: await vapidHeader(phone.endpoint, keys, now),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(Math.max(60, seconds)),
      Urgency: "high"
    },
    body: await encryptPayload(phone, message)
  });
  if (response.body && response.body.cancel) await response.body.cancel();
  if (response.status === 404 || response.status === 410) return "gone";
  return response.ok ? "sent" : "failed";
}
