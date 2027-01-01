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
    /* Another open tab wrote to storage. No key means all of it was cleared. */
    watch: changed => root.addEventListener("storage", event => {
      if (event.key === exported.LOCAL_KEY || event.key === null) changed();
    }),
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

  /* This phone's two opt-in notifications, the reminder for an unfinished session and the one
     for a programme the coach changed, and the only caller of their tables and functions. It
     sits beside logging, never in front of it: it listens to what the session store has already
     saved, and a failure here is never shown while the athlete trains.

     The switches belong to the phone, because permission and the address do. Both share one
     address, which leaves the account only when neither is on. The phone works out a reminder's
     send time itself, so the account never holds a time zone. */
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
    let on = read().on, updates = read().updates;
    /* Whether the account can send programme updates yet, and what it holds for each phone: a
       new row is off, and null is an answer that never came back. */
    let available = false;
    const told = new Map();
    let savedEndpoint = "", scheduled = "", seenSync = "";

    function read() {
      let raw = null;
      try { raw = JSON.parse(storage && storage.getItem(LOCAL_KEY) || "null"); } catch (_) {}
      raw = raw && typeof raw === "object" ? raw : {};
      return { on: raw.on === true, updates: raw.updates === true, id: text(raw.id),
        clear: raw.clear === true,
        drop: (Array.isArray(raw.drop) ? raw.drop : []).map(text).filter(Boolean) };
    }

    /* `drop` lists rows that still have to leave the account, and `clear` says this phone's
       waiting reminders do. Nothing left, nothing kept. */
    function write(change) {
      const next = { ...read(), ...change };
      on = next.on; updates = next.updates;
      const kept = { on, id: next.id, drop: next.drop };
      if (updates) kept.updates = true;
      if (next.clear) kept.clear = true;
      try {
        if (anyOn() || next.drop.length) storage.setItem(LOCAL_KEY, JSON.stringify(kept));
        else storage.removeItem(LOCAL_KEY);
      } catch (_) {}
    }

    function anyOn() { return on || updates; }

    /* A switch changed in another tab. Taken up, or this tab's next write would undo it; what
       this one remembers telling the account may no longer hold, so it is told again. */
    function followOtherTab() {
      const record = read();
      if (busy || (record.on === on && record.updates === updates)) return;
      on = record.on; updates = record.updates;
      savedEndpoint = ""; scheduled = "";
      if (record.id) told.set(record.id, null);
      emit();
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
      return { support: support(), on, busy, error: error ? { ...error } : null,
        updates: { available: available || updates, on: updates } };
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
      if (anyOn()) write({ on, updates, id });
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

    async function clearReminders() {
      const record = read();
      if (!record.clear) return;
      if (record.id) await call(auth._client.from("session_reminders").delete().eq("subscription_id", record.id));
      scheduled = "";
      write({ clear: false });
    }

    async function tellUpdates(again) {
      const id = read().id;
      if (!available || !id || (told.has(id) ? told.get(id) : false) === updates) return;
      const wanted = updates;
      told.set(id, null);
      const rows = await call(auth._client.from("push_subscriptions")
        .update({ programme_updates: wanted }).eq("id", id).select("id"));
      if (rows && rows.length) { told.set(id, wanted); return; }
      if (!wanted) return;
      /* The server removed this phone's address after a failed send. */
      if (again) throw new Error("The phone could not be saved.");
      savedEndpoint = "";
      await saveAddress();
      await tellUpdates(true);
    }

    /* Asked each time the account is reached, until it says yes: an app can be ahead of the
       server. The answer also shows a choice this phone has changed since without a signal. */
    async function checkUpdates() {
      if (available || !publicKey || !signedIn()) return;
      try {
        const rows = await call(auth._client.from("push_subscriptions").select("id,programme_updates"));
        (rows || []).forEach(row => told.set(text(row.id), row.programme_updates === true));
        available = true;
        emit();
        await tellUpdates();
      } catch (_) {}
    }

    function switchOff() {
      const record = read();
      error = null;
      write({ on: false, updates: false, clear: false, id: "", drop: record.id ? record.drop.concat([record.id]) : record.drop });
      emit();
    }

    /* Brings the account in line with this phone. Quiet: whatever fails is tried again the
       next time a session is saved or the app opens. */
    async function settle() {
      if (!signedIn()) return;
      try {
        if (anyOn() && support() !== "ready") { switchOff(); await unsubscribe(); }
        await dropRows();
        if (!anyOn()) return;
        await saveAddress();
      } catch (_) { return; }
      /* Apart, so a fault in one never costs the other. */
      try { await (on ? remind() : clearReminders()); } catch (_) {}
      try { await tellUpdates(); } catch (_) {}
    }

    async function remind() {
      try { await schedule(); }
      catch (failure) {
        /* The server removed this phone's address after a failed send. */
        if (text(failure && failure.code) !== "23503") throw failure;
        savedEndpoint = "";
        await saveAddress();
        await schedule();
      }
    }

    /* `which` is "updates" for programme updates; anything else is the session reminder. */
    function turnOn(which) {
      const forUpdates = which === "updates";
      if (busy) return Promise.resolve({ ok: false });
      const refuse = message => { error = { message, which: forUpdates ? "updates" : "reminder" }; emit();
        return Promise.resolve({ ok: false }); };
      if (support() !== "ready") { emit(); return Promise.resolve({ ok: false }); }
      if (!signedIn()) return refuse("You appear to be offline. Try again when you have a signal.");
      if (forUpdates && !available) return refuse("Programme updates are not available yet. Try again later.");
      busy = true; error = null;
      /* Asked before anything else waits: the phone accepts it only as part of the tap. */
      const asked = device.requestPermission();
      emit();
      return enqueue(async () => {
        try {
          if (await asked !== "granted") return { ok: false };
          if (forUpdates) updates = true; else on = true;
          await saveAddress();
          write(forUpdates ? { on, updates } : { on, updates, clear: false });
          if (forUpdates) await tellUpdates();
        } catch (failure) {
          if (forUpdates) updates = false; else on = false;
          if (anyOn()) write({ on, updates });
          else { switchOff(); await unsubscribe(); }
          error = { which: forUpdates ? "updates" : "reminder", message: isNetworkError(failure)
            ? "You appear to be offline. Try again when you have a signal."
            : (forUpdates ? "Programme updates" : "The reminder") + " could not be turned on. Try again later." };
          return { ok: false };
        } finally {
          busy = false;
          emit();
        }
        await settle();
        return { ok: true };
      });
    }

    /* Off on the phone at once, signal or not; the account follows when it can. */
    function turnOff(which) {
      const forUpdates = which === "updates";
      if (!(forUpdates ? on : updates)) return stop();
      error = null;
      write(forUpdates ? { updates: false } : { on: false, clear: true });
      emit();
      return enqueue(async () => { await settle(); return { ok: true }; });
    }

    /* Neither is on any more, so the address goes too. */
    function stop() {
      switchOff();
      return enqueue(async () => { await unsubscribe(); await settle(); return { ok: true }; });
    }

    function handleAuth(next) {
      const status = next && next.status;
      if (status === "authenticated") { enqueue(settle); enqueue(checkUpdates); return; }
      /* Signed out on purpose, or the account is gone. A session that only needs signing in
         again keeps its owner, and keeps its notifications. */
      if (status === "guest" && anyOn() && (!next.owner || next.owner.signedOut)) stop();
    }

    function handleSessions(next) {
      if (!next || next.syncing || next.lastSyncedAt === seenSync) return;
      seenSync = next.lastSyncedAt;
      if (anyOn()) enqueue(settle);
    }

    return {
      init(nextOptions) {
        options = { ...options, ...(nextOptions || {}) };
        if (initialized) return;
        initialized = true;
        if (deps.watch) deps.watch(followOtherTab);
        if (sessions && sessions.subscribe) { seenSync = text(sessions.getState().lastSyncedAt); sessions.subscribe(handleSessions); }
        if (auth && auth.beforeSignOut) auth.beforeSignOut(() => anyOn() ? stop() : null);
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
