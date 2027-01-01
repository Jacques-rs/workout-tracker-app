/* Claims what is due and sends it. The database decides what is due and marks it before this
   sends anything, so this never retries. It answers only the scheduled job, which holds the
   token, and it says counts and nothing else: an address is never logged or returned. */
import { sendPush } from "../_shared/web-push.mjs";

/* The words are in sw.js, on the phone. The push service and this function see only a kind. */
const MESSAGE = JSON.stringify({ kind: "session-open" });

async function sameToken(given, expected) {
  if (!given || !expected) return false;
  const digest = async value => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  return a.reduce((diff, byte, i) => diff | (byte ^ b[i]), 0) === 0;
}

function databaseHeaders(env) {
  const named = JSON.parse(env.SUPABASE_SECRET_KEYS || "{}");
  if (named.default) return { apikey: named.default };
  return { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY };
}

export function createSender({ env, fetch, now = Date.now, log = console.log }) {
  return async request => {
    if (request.method !== "POST") return Response.json({ error: "method" }, { status: 405 });
    if (!await sameToken(request.headers.get("x-push-sender-token"), env.PUSH_SENDER_TOKEN))
      return Response.json({ error: "token" }, { status: 401 });

    const api = env.SUPABASE_URL + "/rest/v1", headers = databaseHeaders(env);
    const claim = await fetch(api + "/rpc/claim_session_reminders", { method: "POST",
      headers: { ...headers, "Content-Type": "application/json" }, body: "{}" });
    if (!claim.ok) {
      log("claim failed: " + claim.status);
      return Response.json({ error: "claim" }, { status: 500 });
    }
    const due = await claim.json();
    const results = await Promise.all(due.map(row => sendPush({
      phone: { endpoint: row.endpoint, p256dh: row.phone_key, auth: row.phone_secret },
      message: MESSAGE, seconds: row.seconds_left, keys: env, now: now(), fetch
    }).catch(() => "failed")));

    const gone = due.filter((_, i) => results[i] === "gone").map(row => row.subscription_id);
    if (gone.length) await fetch(`${api}/push_subscriptions?id=in.(${gone.join(",")})`, { method: "DELETE", headers });
    const count = kind => results.filter(result => result === kind).length;
    const totals = { claimed: due.length, sent: count("sent"), gone: gone.length, failed: count("failed") };
    log(JSON.stringify(totals));
    return Response.json(totals);
  };
}
