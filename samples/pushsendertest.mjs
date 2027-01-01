/*
 * pushsendertest.mjs — the server side of the session reminder.
 *
 *   node samples/pushsendertest.mjs
 *
 * Runs the Edge Function's own code under Node: both have the same Web Crypto and fetch.
 * It checks the encryption against the worked example in RFC 8291, the signed header
 * against RFC 8292, and that the sender answers only its own caller, sends to nothing but
 * a push service, removes dead addresses, and never puts an address in a log.
 */
import assert from "node:assert/strict";
import { b64url, unb64url, encryptPayload, vapidHeader, pushServiceAllowed } from "../supabase/functions/_shared/web-push.mjs";
import { createSender } from "../supabase/functions/session-reminders/sender.mjs";
import { makeKeys } from "../scripts/make_push_keys.mjs";

const text = new TextEncoder();

/* RFC 8291, section 5 and appendix A. */
const asPublic = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
const point = unb64url(asPublic);
const keyPair = {
  publicKey: await crypto.subtle.importKey("raw", point, { name: "ECDH", namedCurve: "P-256" }, true, []),
  privateKey: await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: b64url(point.slice(1, 33)),
    y: b64url(point.slice(33)), d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw" },
  { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])
};
const phone = { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg" };
const sealed = await encryptPayload(phone, "When I grow up, I want to be a watermelon",
  { salt: unb64url("DGv6ra1nlYgDCS1FRnbzlw"), keyPair });
assert.equal(b64url(sealed), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A" +
  "_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN", "matches the RFC 8291 example");
assert.notDeepEqual(await encryptPayload(phone, "a"), await encryptPayload(phone, "a"), "a fresh key and salt each time");

/* Throwaway keys, made in memory for this run only. */
const keys = await makeKeys();
assert.match(keys.VAPID_PUBLIC_KEY, /^B[A-Za-z0-9_-]{86}$/);
assert.ok(keys.PUSH_SENDER_TOKEN.length >= 43, "the sender token is 32 random bytes");
assert.notEqual(keys.VAPID_PRIVATE_KEY, (await makeKeys()).VAPID_PRIVATE_KEY);

const now = Date.UTC(2027, 0, 12, 19, 30);
const header = await vapidHeader("https://web.push.apple.com/abc", keys, now);
const [, token, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header);
assert.equal(k, keys.VAPID_PUBLIC_KEY);
const [head, claims, signature] = token.split(".");
assert.deepEqual(JSON.parse(Buffer.from(head, "base64url")), { typ: "JWT", alg: "ES256" });
const claim = JSON.parse(Buffer.from(claims, "base64url"));
assert.equal(claim.aud, "https://web.push.apple.com", "the audience is the push service, not the address");
assert.match(claim.sub, /^https:\/\//, "the contact is the app's page, not somebody's email");
assert.ok(claim.exp > now / 1000 && claim.exp < now / 1000 + 86400, "it expires within a day");
assert.ok(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" },
  await crypto.subtle.importKey("raw", unb64url(k), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]),
  unb64url(signature), text.encode(head + "." + claims)), "and is signed by the private key");
assert.equal(await vapidHeader("https://web.push.apple.com/other", keys, now + 60000), header,
  "one token is reused for a service: Apple refuses a new one more than hourly");

for (const good of ["https://web.push.apple.com/x", "https://fcm.googleapis.com/fcm/send/x",
  "https://updates.push.services.mozilla.com/wpush/v2/x", "https://wns2-par02p.notify.windows.com/w/?token=x"])
  assert.ok(pushServiceAllowed(good), good);
for (const bad of ["http://web.push.apple.com/x", "https://evil.example/x", "https://push.apple.com.evil.example/x",
  "https://evilpush.apple.com/x", "https://user@web.push.apple.com/x", "https://web.push.apple.com:8443/x", "https://169.254.169.254/", "nonsense", ""])
  assert.ok(!pushServiceAllowed(bad), "refuses " + bad);

/* ---------- the sender ---------- */
const env = { ...keys, SUPABASE_URL: "https://project.example", SUPABASE_SECRET_KEYS: '{"default":"sb_secret_test"}' };
const due = (id, endpoint) => ({ subscription_id: id, endpoint, ...phone_(), seconds_left: 1800 });
function phone_() { return { phone_key: phone.p256dh, phone_secret: phone.auth }; }
function run(rows, answers, options = {}) {
  const calls = [], logs = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), ...init });
    if (String(url).endsWith("/rpc/claim_session_reminders"))
      return options.claimFails ? new Response("no", { status: 500 }) : Response.json(rows);
    if (String(url).startsWith(env.SUPABASE_URL)) return new Response(null, { status: 204 });
    const answer = answers[url];
    if (answer instanceof Error) throw answer;
    return new Response("", { status: answer || 201 });
  };
  const sender = createSender({ env: { ...env, ...options.env }, fetch, now: () => now, log: line => logs.push(line) });
  const request = new Request("https://project.example/functions/v1/session-reminders", { method: options.method || "POST",
    headers: options.token === null ? {} : { "x-push-sender-token": options.token === undefined ? keys.PUSH_SENDER_TOKEN : options.token } });
  return sender(request).then(async response => ({ status: response.status,
    body: await response.json().catch(() => null), calls, logs,
    pushes: calls.filter(call => !call.url.startsWith(env.SUPABASE_URL)) }));
}

for (const [options, status] of [[{ token: null }, 401], [{ token: "guess" }, 401], [{ method: "GET" }, 405],
  [{ env: { PUSH_SENDER_TOKEN: "" }, token: "" }, 401],
  [{ env: { PUSH_SENDER_TOKEN: undefined }, token: "" }, 401]]) {
  const r = await run([], {}, options);
  assert.equal(r.status, status);
  assert.equal(r.calls.length, 0, "a stranger reaches neither the database nor a phone");
}

const A = "https://web.push.apple.com/aaa", B = "https://fcm.googleapis.com/fcm/send/bbb", C = "https://web.push.apple.com/ccc";
{
  const r = await run([], {});
  assert.deepEqual([r.status, r.body, r.pushes.length], [200, { claimed: 0, sent: 0, gone: 0, failed: 0 }, 0], "nothing due, nothing sent");
  assert.equal(r.calls[0].headers.apikey, "sb_secret_test");
  assert.equal(r.calls[0].headers.Authorization, undefined, "the new secret keys are not bearer tokens");
}
{
  const r = await run([due("p1", A), due("p2", B), due("p3", C)], { [A]: 201, [B]: 410, [C]: new Error("socket " + C) });
  assert.deepEqual(r.body, { claimed: 3, sent: 1, gone: 1, failed: 1 }, "one bad phone does not stop the others");
  const push = r.pushes[0];
  assert.equal(push.headers.TTL, "1800", "a phone with no signal is not told hours later");
  assert.equal(push.headers["Content-Encoding"], "aes128gcm");
  assert.equal(push.redirect, "manual");
  assert.ok(!Buffer.from(push.body).toString("latin1").includes("session"), "the push service cannot read it");
  const removed = r.calls.filter(call => call.method === "DELETE");
  assert.deepEqual(removed.map(call => call.url), ["https://project.example/rest/v1/push_subscriptions?id=in.(p2)"],
    "only the address the service calls dead is removed");
  assert.ok(!/aaa|bbb|ccc|https/.test(r.logs.join(" ") + JSON.stringify(r.body)), "and no address is logged");
  assert.equal(r.pushes.length, 3, "nothing is retried: a missed reminder beats a second one");
}
{
  const r = await run([due("p4", "https://evil.example/hook")], {});
  assert.deepEqual([r.pushes.length, r.body.failed], [0, 1], "an address that is not a push service is never called");
}
{
  const r = await run([due("p5", A)], { [A]: 404 });
  assert.equal(r.body.gone, 1, "404 is dead too");
  const legacy = await run([], {}, { env: { SUPABASE_SECRET_KEYS: undefined, SUPABASE_SERVICE_ROLE_KEY: "a.b.c" } });
  assert.equal(legacy.calls[0].headers.Authorization, "Bearer a.b.c", "a legacy service key still works");
  const broken = await run([], {}, { claimFails: true });
  assert.equal(broken.status, 500, "a failed claim is visible in the function's own log");
}
console.log("Push sender tests passed.");
