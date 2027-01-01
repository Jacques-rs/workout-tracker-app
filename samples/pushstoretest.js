/*
 * pushstoretest.js — the session reminder on the phone.
 *
 *   node samples/pushstoretest.js
 *
 * The reminder is opt-in and sits outside logging, so this checks the parts that would be
 * a surprise if they slipped:
 *
 *   - when a reminder may go out: two hours after the last set, never between 21:00 and 07:00
 *   - permission is asked only on the tap that turns it on, and nothing is stored without it
 *   - a send time goes up only for a session the account already holds
 *   - switching off and signing out take the phone's address off the server, offline included
 *   - a signed-out, offline or unconfigured phone never reaches the network
 *
 * The Account screen is covered by apptest.js, the sender by pushsendertest.mjs, and the
 * tables and the "once" guarantee by supabase/tests/database/session_reminder.test.sql.
 */
"use strict";
process.env.TZ = "Europe/London";
const path = require("path");
const store = require(path.join(__dirname, "..", "js", "push-store.js"));

let failures = 0;
function ok(message) { console.log("  ok   " + message); }
function fail(message) { console.error("  FAIL " + message); failures++; }
function assert(condition, message) { condition ? ok(message) : fail(message); }
function is(actual, expected, message) {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  a === b ? ok(message) : fail(`${message}\n         expected ${b}\n         got      ${a}`);
}
/* A local wall-clock time as the instant a phone would stamp. */
const at = local => new Date(local).toISOString();
const win = local => store.reminderWindow(at(local));

console.log("\nwhen a reminder may be sent");
{
  is(win("2027-01-12T17:30:00"), { sendAt: at("2027-01-12T19:30:00"), sendBefore: at("2027-01-12T20:30:00") },
    "two hours after the last set, and dropped rather than sent more than an hour late");
  is(win("2027-01-12T18:30:00"), { sendAt: at("2027-01-12T20:30:00"), sendBefore: at("2027-01-12T21:00:00") },
    "close to the cut-off it may run late only until 21:00");
  is(win("2027-01-12T18:59:00").sendAt, at("2027-01-12T20:59:00"), "20:59 is still sent");
  is(win("2027-01-12T19:00:00"), null, "21:00 is not");
  is(win("2027-01-12T19:30:00"), null, "nor is anything later in the evening");
  is(win("2027-01-12T22:30:00"), null, "nor just after midnight");
  is(win("2027-01-13T00:30:00"), null, "nor in the small hours");
  is(win("2027-01-13T05:00:00").sendAt, at("2027-01-13T07:00:00"), "07:00 is the earliest");
  /* The clocks go forward at 01:00 on 28 March 2027: the cut-off is the wall clock's 21:00. */
  is(win("2027-03-28T18:30:00").sendBefore, "2027-03-28T20:00:00.000Z", "21:00 follows the clock change");
  is([store.reminderWindow(""), store.reminderWindow("not a time")], [null, null], "no last set, no reminder");
}

const KEY = "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
const PHONE = { userAgent: "Mozilla/5.0 (Linux; Android 15)", platform: "Linux", touchPoints: 5, standalone: false };
const IPHONE = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X)", platform: "iPhone", touchPoints: 5, standalone: false };

function harness(options) {
  options = options || {};
  const cells = new Map(Object.entries(options.cells || {}));
  const storage = {
    getItem: key => (cells.has(key) ? cells.get(key) : null),
    setItem: (key, value) => cells.set(key, String(value)),
    removeItem: key => cells.delete(key)
  };
  const h = { cells, calls: [], asked: 0, unsubscribed: 0, fail: null, saved: 0,
    permission: options.permission || "default", answer: options.answer || "granted",
    auth: options.auth || { status: "authenticated", online: true, user: { id: "user-1" }, owner: { userId: "user-1", signedOut: false } },
    last: options.last === undefined ? null : options.last, ids: options.ids || {},
    now: options.now || at("2027-01-12T17:31:00"), endpoint: 0, subscription: options.subscription || null };
  const reply = (name, args, data) => {
    h.calls.push([name, args]);
    if (h.fail) { const error = h.fail; h.fail = null; return Promise.resolve({ data: null, error }); }
    return Promise.resolve({ data: data === undefined ? null : data, error: null });
  };
  const makeSub = () => {
    const mine = { endpoint: "https://web.push.apple.com/" + (++h.endpoint),
      toJSON() { return { endpoint: mine.endpoint, keys: { p256dh: "phone-key", auth: "phone-secret" } }; },
      async unsubscribe() { h.unsubscribed++; h.subscription = null; return true; } };
    return mine;
  };
  if (options.subscribed) h.subscription = makeSub();
  const authListeners = new Set(), sessionListeners = new Set();
  const auth = {
    getState: () => h.auth,
    subscribe(fn) { authListeners.add(fn); fn(h.auth); return () => authListeners.delete(fn); },
    beforeSignOut(fn) { h.leave = fn; },
    _client: {
      rpc: (name, args) => reply(name, args, name === "save_push_subscription" ? "phone-" + (++h.saved) : null),
      from: table => ({ delete: () => ({ eq: (column, value) => reply("delete " + table, { [column]: value }) }) })
    }
  };
  const sessions = {
    getState: () => ({ syncing: false, lastSyncedAt: h.syncedAt || "" }),
    subscribe(fn) { sessionListeners.add(fn); fn(sessions.getState()); return () => sessionListeners.delete(fn); },
    savedId: key => h.ids[key] || ""
  };
  h.push = store.createPushStore({ auth, sessions, storage,
    publicKey: options.key === undefined ? KEY : options.key,
    now: () => new Date(h.now).getTime(),
    device: { ...(options.device || PHONE),
      supported: options.supported !== false,
      permission: () => h.permission,
      requestPermission: async () => { h.asked++; h.permission = h.answer; return h.answer; },
      registration: async () => ({ pushManager: {
        getSubscription: async () => h.subscription,
        subscribe: async opts => { h.subscribedWith = opts; h.subscription = makeSub(); return h.subscription; }
      } }) } });
  h.push.init({ latestSet: () => h.last });
  h.setAuth = next => { h.auth = next; authListeners.forEach(fn => fn(next)); };
  h.sync = stamp => { h.syncedAt = stamp; sessionListeners.forEach(fn => fn(sessions.getState())); };
  h.settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
  h.names = () => h.calls.map(call => call[0]);
  h.record = () => JSON.parse(cells.get("tp_push_v1") || "null");
  return h;
}
const GUEST = { status: "guest", online: true, user: null, owner: { userId: "user-1", signedOut: true } };
const OFFLINE = { status: "offline-owner", online: false, user: null, owner: { userId: "user-1", signedOut: false } };
const open = (local, key) => ({ key: key || "tp_sess_v1::a", lastSetAt: at(local), open: true });

(async () => {
  console.log("\noff until it is turned on");
  {
    const h = harness({ last: open("2027-01-12T17:30:00"), ids: { "tp_sess_v1::a": "session-1" } });
    await h.settle(); h.sync("t1"); await h.settle();
    is(h.push.getState().on, false, "off by default");
    is([h.asked, h.calls, h.record()], [0, [], null], "nothing asked, sent or stored");
  }
  {
    const h = harness();
    const result = await h.push.turnOn();
    is([result.ok, h.push.getState().on, h.asked], [true, true, 1], "turning it on asks once");
    is(h.subscribedWith && h.subscribedWith.userVisibleOnly, true, "and promises every push is shown");
    is(Buffer.from(h.subscribedWith.applicationServerKey).length, 65, "with the app's public key as bytes");
    is(h.calls, [["save_push_subscription", { phone_endpoint: "https://web.push.apple.com/1",
      phone_key: "phone-key", phone_secret: "phone-secret" }]], "the phone's address goes to the account");
    is(h.record(), { on: true, id: "phone-1", drop: [] }, "the phone keeps only the row's id");
  }
  {
    const h = harness({ answer: "denied" });
    const result = await h.push.turnOn();
    is([result.ok, h.push.getState().on, h.push.getState().support, h.calls.length], [false, false, "blocked", 0],
      "refusing permission leaves it off, with nothing sent");
  }
  {
    const h = harness({ auth: OFFLINE });
    const result = await h.push.turnOn();
    is([result.ok, h.push.getState().on, h.calls.length], [false, false, 0], "it cannot be turned on offline");
    assert(/offline/i.test(h.push.getState().error.message), "and says why");
  }
  {
    const h = harness(); h.fail = { message: "no such function" };
    const result = await h.push.turnOn();
    is([result.ok, h.push.getState().on, h.unsubscribed, h.record()], [false, false, 1, null],
      "if the account does not take the address, the phone does not pretend it is on");
  }

  console.log("\nwhich phones can have it");
  {
    const support = options => harness(options).push.getState().support;
    is(support({}), "ready", "an Android browser");
    is(support({ device: IPHONE }), "home-screen", "an iPhone browser tab is told to use the Home Screen");
    is(support({ device: IPHONE, supported: false }), "home-screen", "even though that tab has no push at all");
    is(support({ device: { ...IPHONE, standalone: true } }), "ready", "an iPhone Home Screen app");
    is(support({ device: { ...IPHONE, userAgent: "Mozilla/5.0 (Macintosh)", platform: "MacIntel" } }), "home-screen",
      "an iPad that calls itself a Mac");
    is(support({ device: { ...PHONE, platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh)", touchPoints: 0 } }), "ready", "a real Mac");
    is(support({ supported: false }), "unsupported", "a browser without push");
    is(support({ permission: "denied" }), "blocked", "a phone where notifications are blocked");
    is(support({ key: "" }), "off", "and nobody while the app has no key");
    const h = harness({ key: "" });
    is([(await h.push.turnOn()).ok, h.asked], [false, 0], "which cannot be turned on at all");
  }

  console.log("\nthe send time follows the last saved set");
  const ON = { "tp_push_v1": JSON.stringify({ on: true, id: "phone-9", drop: [] }) };
  const started = { cells: ON, permission: "granted", subscribed: true };
  const reminders = h => h.calls.filter(call => call[0] !== "save_push_subscription");
  {
    const h = harness({ ...started, last: open("2027-01-12T17:30:00") });
    await h.settle(); h.sync("t1"); await h.settle();
    is(reminders(h), [], "a session the account does not hold yet sends nothing");
    h.ids["tp_sess_v1::a"] = "session-1";
    h.sync("t2"); await h.settle();
    is(reminders(h), [["schedule_session_reminder", { workout: "session-1", phone: "phone-1",
      due_at: at("2027-01-12T19:30:00"), expires_at: at("2027-01-12T20:30:00") }]], "once it does, the time goes up");
    h.sync("t3"); await h.settle();
    is(reminders(h).length, 1, "the same last set is not sent twice");
    h.last = open("2027-01-12T17:40:00"); h.now = at("2027-01-12T17:41:00");
    h.sync("t4"); await h.settle();
    is(reminders(h)[1][1].due_at, at("2027-01-12T19:40:00"), "another set moves it");
    h.last = open("2027-01-12T19:05:00"); h.now = at("2027-01-12T19:06:00");
    h.sync("t5"); await h.settle();
    is(reminders(h)[2], ["delete session_reminders", { session_id: "session-1" }],
      "a set too late in the evening takes the earlier reminder away");
  }
  {
    const h = harness({ ...started, last: open("2027-01-12T17:30:00"), ids: { "tp_sess_v1::a": "session-1" } });
    h.fail = null; await h.settle();
    const first = reminders(h).length;
    h.last = open("2027-01-12T17:45:00"); h.fail = { message: "Failed to fetch" };
    h.sync("t1"); await h.settle(); h.sync("t2"); await h.settle();
    is([first, reminders(h).length], [1, 3], "opening the app midway schedules it, and a dropped send is tried again");
    is(h.push.getState().error, null, "without an error on a screen nobody is looking at");
  }
  {
    const finished = { key: "tp_sess_v1::a", lastSetAt: at("2027-01-12T17:30:00"), open: false };
    const h = harness({ ...started, last: finished, ids: { "tp_sess_v1::a": "session-1" } });
    await h.settle(); h.sync("t1"); await h.settle();
    is(reminders(h), [], "a finished session schedules nothing");
  }
  {
    const h = harness({ ...started, last: open("2027-01-12T13:00:00"), ids: { "tp_sess_v1::a": "session-1" } });
    await h.settle(); h.sync("t1"); await h.settle();
    is(reminders(h), [], "a set from hours ago, saved late, does not go off in the athlete's hand");
  }
  {
    const h = harness({ ...started, last: open("2027-01-12T17:30:00"), ids: { "tp_sess_v1::a": "session-1" } });
    await h.settle();
    h.last = open("2027-01-12T17:50:00"); h.fail = { code: "23503", message: "foreign key" };
    h.sync("t1"); await h.settle();
    is(h.names().slice(-2), ["save_push_subscription", "schedule_session_reminder"],
      "if the server has dropped this phone's address, it is saved again");
  }

  console.log("\nturning it off");
  {
    const h = harness(started); await h.settle();
    await h.push.turnOff(); await h.settle();
    is([h.push.getState().on, h.unsubscribed, h.record()], [false, 1, null], "off at once, and the phone unsubscribes");
    is(h.calls.slice(-1)[0], ["delete push_subscriptions", { id: "phone-1" }], "and its address leaves the account");
  }
  {
    const h = harness(started); await h.settle();
    h.setAuth(OFFLINE); const before = h.calls.length;
    await h.push.turnOff(); await h.settle();
    is([h.push.getState().on, h.unsubscribed, h.calls.length - before], [false, 1, 0], "offline it is off at once too");
    is(h.record(), { on: false, id: "", drop: ["phone-1"] }, "and remembers what is left to remove");
    h.setAuth({ status: "authenticated", online: true, user: { id: "user-1" }, owner: { userId: "user-1", signedOut: false } });
    await h.settle();
    is([h.calls.slice(-1)[0], h.record()], [["delete push_subscriptions", { id: "phone-1" }], null], "which happens when it is back online");
  }
  {
    const h = harness(started); await h.settle();
    await h.leave(); await h.settle();
    is([h.push.getState().on, h.calls.slice(-1)[0][0]], [false, "delete push_subscriptions"],
      "signing out takes the address away while the account can still be reached");
  }
  {
    const h = harness(started); await h.settle();
    h.cells.clear(); h.setAuth({ status: "guest", online: true, user: null, owner: null }); await h.settle();
    is([h.push.getState().on, h.unsubscribed, h.cells.size], [false, 1, 0],
      "deleting the account unsubscribes the phone and leaves nothing behind");
  }
  {
    const h = harness({ ...started, auth: { ...GUEST, owner: { userId: "user-1", signedOut: false } } });
    await h.settle();
    is([h.push.getState().on, h.calls.length], [true, 0], "a session that only needs signing in again is not a sign-out");
  }
  {
    const h = harness({ ...started, permission: "denied" }); await h.settle();
    is([h.push.getState().on, h.calls[0]], [false, ["delete push_subscriptions", { id: "phone-9" }]],
      "blocking notifications in the phone's settings turns it off");
  }
  {
    const h = harness({ cells: ON, permission: "granted" }); await h.settle();
    is([h.asked, h.names()], [0, ["save_push_subscription"]], "an address the phone has lost is replaced without asking again");
  }
  {
    const h = harness({ cells: { tp_push_v1: "{nonsense" } }); await h.settle();
    is(h.push.getState().on, false, "a damaged record reads as off");
  }

  console.log(failures ? `\n${failures} FAILED\n` : "\nall passed\n");
  process.exit(failures ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
