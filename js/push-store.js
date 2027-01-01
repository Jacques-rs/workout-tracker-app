(function (root, factory) {
  "use strict";

  const exported = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exported;
    return;
  }

  const nav = root.navigator || {};
  root.TPPush = exported.createPushStore({
    auth: root.TPAuth,
    sessions: root.TPSessions,
    storage: root.localStorage,
    publicKey: root.TPAuthConfig && root.TPAuthConfig.pushPublicKey,
    device: {
      userAgent: String(nav.userAgent || ""),
      platform: String(nav.platform || ""),
      touchPoints: Number(nav.maxTouchPoints) || 0,
      standalone: !!(nav.standalone ||
        (root.matchMedia && root.matchMedia("(display-mode: standalone)").matches)),
      supported: !!(nav.serviceWorker && root.PushManager && root.Notification),
      permission: () => root.Notification ? root.Notification.permission : "denied",
      requestPermission: () => root.Notification.requestPermission(),
      registration: () => nav.serviceWorker.ready
    }
  });
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /* The opt-in reminder for an unfinished session, and the only caller of its tables and
     functions. It sits beside logging, never in front of it: it listens to what the session
     store has already saved, and a failure here is never shown while the athlete trains.

     The switch belongs to the phone, because permission and the address do. The phone works
     out the send time itself, so the account never holds a time zone. */
  const LOCAL_KEY = "tp_push_v1";
  const AFTER = 2 * 3600 * 1000;
  const LATE = 3600 * 1000;
  const FIRST_HOUR = 7, LAST_HOUR = 21;

  function text(value) {
    return String(value == null ? "" : value).trim();
  }

  /* When to send for a set logged at this instant, and when it stops being worth sending, or
     null for never. Both are on the phone's own clock. */
  function reminderWindow(lastSetAt) {
    const set = Date.parse(text(lastSetAt));
    if (isNaN(set)) return null;
    const due = new Date(set + AFTER);
    const first = new Date(due), last = new Date(due);
    first.setHours(FIRST_HOUR, 0, 0, 0);
    last.setHours(LAST_HOUR, 0, 0, 0);
    if (due < first || due >= last) return null;
    return { sendAt: due.toISOString(),
      sendBefore: new Date(Math.min(due.getTime() + LATE, last.getTime())).toISOString() };
  }

  function keyBytes(value) {
    const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(raw, c => c.charCodeAt(0));
  }

  function isNetworkError(error) {
    return /failed to fetch|network|load failed|fetch failed/i.test(text(error && error.message));
  }

  function createPushStore(deps) {
    deps = deps || {};
    const auth = deps.auth, sessions = deps.sessions, storage = deps.storage;
    const device = deps.device || {}, publicKey = text(deps.publicKey);
    const now = deps.now || Date.now;
    const listeners = new Set();
    let options = {};
    let initialized = false;
    let tail = Promise.resolve();
    let busy = false, error = null;
    /* Held apart from storage, which deleting the account clears before this hears of it. */
    let on = read().on;
    let savedEndpoint = "", scheduled = "", seenSync = "";

    function read() {
      let raw = null;
      try { raw = JSON.parse(storage && storage.getItem(LOCAL_KEY) || "null"); } catch (_) {}
      raw = raw && typeof raw === "object" ? raw : {};
      return { on: raw.on === true, id: text(raw.id),
        drop: (Array.isArray(raw.drop) ? raw.drop : []).map(text).filter(Boolean) };
    }

    /* `drop` lists rows that still have to leave the account. Nothing left, nothing kept. */
    function write(change) {
      const next = { ...read(), ...change };
      on = next.on;
      try {
        if (next.on || next.drop.length) storage.setItem(LOCAL_KEY, JSON.stringify(next));
        else storage.removeItem(LOCAL_KEY);
      } catch (_) {}
    }

    function authState() {
      return auth && auth.getState ? auth.getState() : { status: "unavailable" };
    }
    function signedIn() { return authState().status === "authenticated" && !!auth._client; }

    /* An iPhone or iPad browser tab has no push at all, and Apple's answer is the Home Screen,
       so that is checked before whether the browser can. An iPad can call itself a Mac. */
    function support() {
      if (!publicKey) return "off";
      const apple = /iPhone|iPad|iPod/.test(device.userAgent) ||
        (device.platform === "MacIntel" && device.touchPoints > 1);
      if (apple && !device.standalone) return "home-screen";
      if (!device.supported) return "unsupported";
      return device.permission() === "denied" ? "blocked" : "ready";
    }

    function publicState() {
      return { support: support(), on, busy, error: error ? { ...error } : null };
    }
    function emit() {
      const snapshot = publicState();
      listeners.forEach(listener => { try { listener(snapshot); } catch (_) {} });
    }

    /* One thing at a time, in the order asked, so turning it off cannot overtake a save. */
    function enqueue(work) {
      const run = tail.then(work);
      tail = run.catch(() => {});
      return run;
    }

    async function call(request) {
      const result = await request;
      if (result && result.error) throw result.error;
      return result && result.data;
    }

    async function subscription(create) {
      const manager = (await device.registration()).pushManager;
      const current = await manager.getSubscription();
      if (current || !create) return current;
      return manager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    }

    async function unsubscribe() {
      savedEndpoint = ""; scheduled = "";
      try {
        const current = await subscription(false);
        if (current) await current.unsubscribe();
      } catch (_) {}
    }

    async function saveAddress() {
      const current = (await subscription(true)).toJSON();
      if (read().id && current.endpoint === savedEndpoint) return;
      const id = text(await call(auth._client.rpc("save_push_subscription", {
        phone_endpoint: current.endpoint, phone_key: current.keys.p256dh, phone_secret: current.keys.auth })));
      savedEndpoint = current.endpoint;
      if (on) write({ on: true, id });
      else write({ drop: read().drop.concat([id]) });
    }

    async function dropRows() {
      for (const id of read().drop) {
        await call(auth._client.from("push_subscriptions").delete().eq("id", id));
        write({ drop: read().drop.filter(other => other !== id) });
      }
    }

    /* Only for a session the account already holds: the row it belongs to has to exist. */
    async function schedule() {
      const latest = options.latestSet ? options.latestSet() : null;
      if (!latest || !latest.open) return;
      const id = sessions && sessions.savedId ? sessions.savedId(latest.key) : "";
      const when = reminderWindow(latest.lastSetAt);
      const stamp = id + " " + (when ? when.sendAt : "never");
      if (!id || stamp === scheduled) return;
      if (when && Date.parse(when.sendAt) <= now()) return;
      if (when) await call(auth._client.rpc("schedule_session_reminder", {
        workout: id, phone: read().id, due_at: when.sendAt, expires_at: when.sendBefore }));
      else await call(auth._client.from("session_reminders").delete().eq("session_id", id));
      scheduled = stamp;
    }

    function switchOff() {
      const record = read();
      error = null;
      write({ on: false, id: "", drop: record.id ? record.drop.concat([record.id]) : record.drop });
      emit();
    }

    /* Brings the account in line with this phone. Quiet: whatever fails is tried again the
       next time a session is saved or the app opens. */
    async function settle() {
      if (!signedIn()) return;
      try {
        if (on && support() !== "ready") { switchOff(); await unsubscribe(); }
        await dropRows();
        if (!on) return;
        await saveAddress();
        try { await schedule(); }
        catch (failure) {
          /* The server removed this phone's address after a failed send. */
          if (text(failure && failure.code) !== "23503") throw failure;
          savedEndpoint = "";
          await saveAddress();
          await schedule();
        }
      } catch (_) {}
    }

    function turnOn() {
      if (busy) return Promise.resolve({ ok: false });
      const refuse = message => { error = { message }; emit(); return Promise.resolve({ ok: false }); };
      if (support() !== "ready") { emit(); return Promise.resolve({ ok: false }); }
      if (!signedIn()) return refuse("You appear to be offline. Try again when you have a signal.");
      busy = true; error = null;
      /* Asked before anything else waits: the phone accepts it only as part of the tap. */
      const asked = device.requestPermission();
      emit();
      return enqueue(async () => {
        try {
          if (await asked !== "granted") return { ok: false };
          on = true;
          await saveAddress();
        } catch (failure) {
          on = false;
          await unsubscribe();
          write({ on: false, id: "" });
          error = { message: isNetworkError(failure)
            ? "You appear to be offline. Try again when you have a signal."
            : "The reminder could not be turned on. Try again later." };
          return { ok: false };
        } finally {
          busy = false;
          emit();
        }
        await settle();
        return { ok: true };
      });
    }

    /* Off on the phone at once, signal or not; the account's row follows when it can. */
    function turnOff() {
      switchOff();
      return enqueue(async () => { await unsubscribe(); await settle(); return { ok: true }; });
    }

    function handleAuth(next) {
      const status = next && next.status;
      if (status === "authenticated") { enqueue(settle); return; }
      /* Signed out on purpose, or the account is gone. A session that only needs signing in
         again keeps its owner, and keeps its reminder. */
      if (status === "guest" && on && (!next.owner || next.owner.signedOut)) turnOff();
    }

    function handleSessions(next) {
      if (!next || next.syncing || next.lastSyncedAt === seenSync) return;
      seenSync = next.lastSyncedAt;
      if (on) enqueue(settle);
    }

    return {
      init(nextOptions) {
        options = { ...options, ...(nextOptions || {}) };
        if (initialized) return;
        initialized = true;
        if (sessions && sessions.subscribe) { seenSync = text(sessions.getState().lastSyncedAt); sessions.subscribe(handleSessions); }
        if (auth && auth.beforeSignOut) auth.beforeSignOut(() => on ? turnOff() : null);
        if (auth && auth.subscribe) auth.subscribe(handleAuth);
      },
      turnOn,
      turnOff,
      getState: publicState,
      subscribe(listener) {
        if (typeof listener !== "function") return () => {};
        listeners.add(listener);
        return () => listeners.delete(listener);
      }
    };
  }

  return { createPushStore, reminderWindow, LOCAL_KEY };
});
