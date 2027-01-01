(function (root, factory) {
  "use strict";

  const exported = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exported;
    return;
  }

  root.TPProgrammeRecords = exported.createRecordStore({
    auth: root.TPAuth,
    storage: root.localStorage
  });
  root.TPProgrammeRecords.arrange = exported.arrange;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /* When each programme started and ended, and why it was stopped: the sole `programme_records`
     Data API caller, and the rules that put every programme in Now, Next or Past. Device-first,
     like the settings store. See "Programme records" in docs/architecture.md. */
  const LOCAL_KEY = "tp_programme_records_v1";
  const COLUMNS = "program_id,started_on,ended_on,stop_reason,changed_at";
  const REASON_MAX = 500;
  /* Stamps for what the one-time sort works out, weakest first. All are older than any tap, so
     the athlete's own change always wins; between phones, the one it was trained on does. */
  const SORTED = {
    guessed: "1970-01-01T00:00:00.000Z",
    onPhone: "1970-01-02T00:00:00.000Z",
    trainedHere: "1970-01-03T00:00:00.000Z"
  };

  function text(value) {
    return String(value == null ? "" : value).trim();
  }

  function day(value) {
    const iso = text(value);
    return /^\d{4}-\d{2}-\d{2}$/.test(iso) && addDays(iso, 0) === iso ? iso : "";
  }

  /* On UTC midnights throughout, so a clock change cannot move a day. */
  function addDays(iso, count) {
    const at = Date.parse(iso + "T00:00:00Z");
    return Number.isFinite(at) ? new Date(at + count * 86400000).toISOString().slice(0, 10) : "";
  }

  function stampOf(value) {
    const at = Date.parse(text(value));
    return Number.isFinite(at) ? new Date(at).toISOString() : SORTED.guessed;
  }

  function later(a, b) { return a > b ? a : b; }
  function justBefore(stamp) { return new Date(Date.parse(stamp) - 1).toISOString(); }
  /* Newer than every stamp the one-time sort uses, so somebody tapped. */
  function tapped(stamp) { return stamp > "1971"; }

  /* A record with an end and no start is a programme put aside without ever being started. */
  function recordOf(value) {
    const raw = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    const startDate = day(raw.startDate);
    let endDate = day(raw.endDate);
    if (endDate && startDate && endDate < startDate) endDate = "";
    return { startDate, endDate, stopReason: endDate ? text(raw.stopReason).slice(0, REASON_MAX) : "",
      at: stampOf(raw.at) };
  }

  function sameRecord(a, b) {
    return JSON.stringify(a && recordOf(a)) === JSON.stringify(b && recordOf(b));
  }

  /* The later change wins whole: a start, an end and a reason are one decision. On an equal
     stamp the one that says more wins, then the account's, so phones settle on one answer. */
  function mergeRecord(mine, theirs) {
    if (!mine || !theirs) return mine || theirs || null;
    const a = recordOf(mine), b = recordOf(theirs);
    if (a.at !== b.at) return a.at > b.at ? a : b;
    const says = r => (r.startDate ? 4 : 0) + (r.endDate ? 2 : 0) + (r.stopReason ? 1 : 0);
    return says(a) > says(b) ? a : b;
  }

  function fromRow(row) {
    if (!row || !text(row.program_id)) return null;
    return recordOf({ startDate: row.started_on, endDate: row.ended_on,
      stopReason: row.stop_reason, at: row.changed_at });
  }

  function toRow(record) {
    const r = recordOf(record);
    return { started_on: r.startDate || null, ended_on: r.endDate || null,
      stop_reason: r.stopReason, changed_at: r.at };
  }

  /* ---------- Now, Next and Past ----------
     Pure, and the only place that decides. Each item is one programme as the app knows it:
       key, weeks, inOrder
       onPhone     its start is known here: the active programme or an archived block
       active      the one this phone trains from
       start       the Monday of week 1 — its anchor, or for one trained elsewhere where its
                   sessions put it. "" when nobody has started it
       trained     a session was logged in it; `lastLogged` says when, `trainedHere` on this phone
       sure        every session in the account is known, so "not trained" can be believed
       unfinished  runs in order, and its last week was not reached
       complete    every planned session was done, so an end in its last week is not an early one
       planned     the Monday the coach planned, or ""
       createdAt   when it reached the account, or ""
     `stored` is the records by key. With `sorted`, the one-time sort is behind this account, so
     an untrained programme with no record is a new one.

     Returns { now, next, past, keep }: each entry is { key, startDate, endDate, plannedEnd,
     stopReason, status }, and `keep` is what is not stored yet, as { key, record, onPhone }.
     `undo` is what can still be taken back, each a key or "": `start` is a programme started by a
     tap with nothing logged in it, `replaced` the one that start ended, and `end` the one that was
     stopped or finished with none started since. */
  function arrange(items, stored, today, sorted) {
    const keep = [], now = [], next = [], past = [];
    const lastDay = (item, start) => start && !item.inOrder
      ? addDays(start, Math.max(1, item.weeks || 1) * 7 - 1) : "";

    const all = items.map(item => {
      let record = stored[item.key] ? recordOf(stored[item.key]) : null;
      const was = record;
      /* Filed as not started, and trained after all: on a phone that had not synced. */
      if (record && !record.startDate && item.trained) record = null;
      const fresh = !record && !!item.start;
      return { item, record, fresh, start: record ? record.startDate : item.start || "",
        end: record ? record.endDate : "", reason: record ? record.stopReason : "",
        at: record ? record.at : later(was ? was.at : "", !item.onPhone ? SORTED.guessed
          : item.trainedHere ? SORTED.trainedHere : SORTED.onPhone) };
    });

    const ordered = all.filter(e => e.start).sort((a, b) =>
      a.start < b.start ? -1 : a.start > b.start ? 1
        : a.at < b.at ? -1 : a.at > b.at ? 1 : a.item.key < b.item.key ? -1 : 1);
    const current = ordered.filter(e => e.start <= today).pop() || null;
    /* Replaced before anyone trained it, so it never really started. */
    const started = ordered.filter((e, index) => {
      if (e === current || e.end || e.start > today || e.item.trained || !e.item.sure) return true;
      e.at = later(e.at, ordered[index + 1].at);
      e.start = ""; e.record = null; e.released = true;
      return false;
    });
    const active = started.find(e => e.item.active) || null;

    started.forEach((e, index) => {
      const planned = lastDay(e.item, e.start), after = started[index + 1];
      const cut = after ? addDays(after.start, -1) : "";
      /* An end still to come leaves it where it is until that day is over. */
      let open = (!e.end || e.end > today) && (e === current || e.start > today);
      /* The sort only. The latest started is still in use if it is the phone's own programme,
         or if its weeks are not over; a programme removed from the phone is not. */
      if (e.fresh && e === current && !e.item.active && !(active && active.start <= today))
        open = !(planned && planned < today) && !!(active || !e.item.onPhone);
      if (!open && !e.end) {
        e.end = [planned, cut].filter(Boolean).sort()[0] || "";
        if (!e.end || e.end > today) e.end = later(e.item.lastLogged || "", e.start);
        if (e.end > today) e.end = today;
        if (cut && e.end > cut) e.end = cut;
        if (!e.fresh && after) e.at = later(e.at, after.at);
      }
      /* One ended by hand keeps an older stamp than the start that trimmed it, so undoing that
         start does not take it for one the start ended. */
      if (!open && e.end && cut && e.end > cut) { e.end = cut; e.at = later(e.at, justBefore(after.at)); }
      e.byNext = !open && !!after && !e.reason && e.at >= after.at && e.end === [planned, cut].filter(Boolean).sort()[0];
      e.open = open;
      /* Two started on one Monday: the later choice has the dates and this one has none. */
      e.noDates = !!e.end && e.end < e.start;
      const record = { startDate: e.start, endDate: e.end, stopReason: e.reason, at: e.at };
      if (!e.noDates && !sameRecord(record, e.record)) keep.push({ key: e.item.key, record, onPhone: !!e.item.onPhone });
    });

    /* What "after the current one started" and "newer" are measured against. */
    const since = current || active || started[started.length - 1] || null;
    function waiting(item, released) {
      if ((sorted && !released) || !since) return true;
      if (item.planned) return item.planned > since.start;
      const created = text(item.createdAt), then = text(since.item.createdAt);
      return then ? created > then : created.slice(0, 10) >= since.start;
    }

    all.forEach(e => {
      const item = e.item, out = { key: item.key, startDate: e.start, endDate: "",
        plannedEnd: lastDay(item, e.start), stopReason: e.reason, status: "" };
      const order = e.start || item.planned || text(item.createdAt).slice(0, 10);
      if (e.start && e.open) {
        out.status = e === current ? "running" : "waiting";
        out.endDate = e.end;
        (e === current ? now : next).push({ out, order: e.start, item });
        return;
      }
      if (e.start && !(e.noDates && !item.trained)) {
        const early = item.inOrder ? item.unfinished : !e.noDates && e.end < out.plannedEnd && !item.complete;
        if (e.noDates) out.startDate = out.plannedEnd = "";
        else out.endDate = e.end;
        out.status = early || e.reason || e.noDates ? "stopped" : "ended";
        past.push({ out, order, item });
        return;
      }
      if (!e.start && (e.record ? !e.record.endDate : waiting(item, e.released))) {
        if (e.released) keep.push({ key: item.key, onPhone: !!item.onPhone,
          record: { startDate: "", endDate: "", stopReason: "", at: e.at } });
        out.startDate = item.planned || "";
        out.plannedEnd = lastDay(item, out.startDate);
        out.status = "waiting";
        next.push({ out, order: item.planned || "", item });
        return;
      }
      if (!e.start && !e.record) keep.push({ key: item.key, onPhone: !!item.onPhone,
        record: { startDate: "", endDate: today, stopReason: "", at: e.at } });
      out.startDate = out.plannedEnd = "";
      out.status = "never-started";
      past.push({ out, order, item });
    });

    const byCreated = (a, b) => text(a.item.createdAt) < text(b.item.createdAt) ? -1 : 1;
    next.sort((a, b) => a.order === b.order ? byCreated(a, b)
      : !a.order ? 1 : !b.order ? -1 : a.order < b.order ? -1 : 1);
    past.sort((a, b) => a.order === b.order ? -byCreated(a, b) : a.order < b.order ? 1 : -1);
    const undo = { start: "", replaced: "", end: "" };
    if (current && current.record && tapped(current.at)) {
      if (!current.open) undo.end = current.item.key;
      else if (!current.item.trained) {
        const before = started[started.indexOf(current) - 1];
        undo.start = current.item.key;
        undo.replaced = before && before.byNext ? before.item.key : "";
      }
    }
    return { now: now.length ? now[0].out : null, next: next.map(x => x.out),
      past: past.map(x => x.out), keep, undo };
  }

  /* ---------- the store ---------- */
  function isNetworkError(error) {
    const message = text(error && error.message).toLowerCase();
    const code = text(error && error.code).toLowerCase();
    return code === "network_error" || code === "request_timeout" ||
      message.includes("failed to fetch") || message.includes("network") ||
      message.includes("load failed") || message.includes("fetch failed");
  }

  /* The account has no such table yet: the app is out before its migration. */
  function isMissingTable(error) {
    return ["PGRST205", "42P01"].includes(text(error && error.code));
  }

  function createRecordStore(deps) {
    deps = deps || {};
    const auth = deps.auth;
    const storage = deps.storage;
    const listeners = new Set();
    let options = {};
    let run = null, again = false;
    let pending = false;
    let state = { status: "idle", error: null };

    function readLocal() {
      let raw = null;
      try { raw = JSON.parse(storage && storage.getItem(LOCAL_KEY) || "null"); } catch (_) {}
      const source = raw && typeof raw === "object" && raw.records &&
        typeof raw.records === "object" && !Array.isArray(raw.records) ? raw.records : {};
      const records = {};
      Object.keys(source).forEach(key => { if (text(key)) records[key] = recordOf(source[key]); });
      return { sorted: !!(raw && raw.sorted === true), records };
    }

    function writeLocal(next) {
      try {
        if (storage) storage.setItem(LOCAL_KEY, JSON.stringify(next));
        return true;
      } catch (_) { return false; }
    }

    function publicState() {
      return { status: state.status, error: state.error ? { ...state.error } : null, pending };
    }

    function emit(next) {
      state = { ...state, ...(next || {}) };
      const snapshot = publicState();
      listeners.forEach(listener => { try { listener(snapshot); } catch (_) {} });
    }

    function online() {
      return !!(auth && auth.getState && auth.getState().status === "authenticated" && auth._client);
    }

    /* Whose data this phone may hold now. An answer that arrives after the account was deleted
       from it must not be written back, where the next person would get it. */
    function owner() {
      if (auth && auth.canAccessCached && !auth.canAccessCached()) return "";
      return text(((auth && auth.getState && auth.getState() || {}).owner || {}).userId);
    }

    /* Every programme the account holds, as { id, key }, the one to write first for its key. */
    function saved() {
      const list = options.programmes ? options.programmes() : [];
      return (Array.isArray(list) ? list : []).filter(p => p && text(p.id) && text(p.key));
    }

    async function pull() {
      const result = await auth._client.from("programme_records").select(COLUMNS);
      if (result.error) throw result.error;
      const rows = new Map();
      (Array.isArray(result.data) ? result.data : []).forEach(row => {
        const record = fromRow(row);
        if (record) rows.set(text(row.program_id), record);
      });
      return rows;
    }

    /* Inserts go as one statement, so no phone ever reads half a sort. An update leaves a row
       alone that another phone has changed since it was read; the next sync merges that. */
    async function push(rows, programmes, records) {
      const done = new Set(), inserts = [], updates = [], held = new Map();
      programmes.forEach(({ id, key }) => {
        const record = records[key];
        if (!record || done.has(key)) return;
        done.add(key);
        if (!rows.has(id)) inserts.push({ program_id: id, ...toRow(record) });
        else if (!sameRecord(record, rows.get(id))) updates.push({ id, record });
      });
      const table = () => auth._client.from("programme_records");
      const keyOf = new Map(programmes.map(p => [p.id, p.key]));
      /* The server holds back a clock that runs ahead. Keeping our own time would let this phone
         undo what another does next. */
      const settle = data => {
        const local = readLocal();
        let changed = false;
        (data || []).forEach(row => {
          const key = keyOf.get(text(row.program_id)), stored = fromRow(row);
          if (!stored || !records[key]) return;
          held.set(records[key].at, stored.at);
          if (!sameRecord(local.records[key], records[key]) || sameRecord(stored, records[key])) return;
          local.records[key] = stored;
          changed = true;
        });
        if (changed) writeLocal(local);
      };
      if (inserts.length) {
        const result = await table().insert(inserts).select(COLUMNS);
        /* Another phone got there first. */
        if (result.error && text(result.error.code) === "23505") again = true;
        else if (result.error) throw result.error;
        else settle(result.data);
      }
      for (const { id, record } of updates) {
        /* A start and the end it caused share a stamp, which is how another phone knows to undo
           both. So they still share one after the server has held it back. */
        const at = held.get(record.at) || record.at;
        const result = await table().update(toRow({ ...record, at })).eq("program_id", id)
          .lte("changed_at", at).select(COLUMNS);
        if (result.error) throw result.error;
        settle(result.data);
      }
    }

    async function performSync() {
      if (!online()) return publicState();
      emit({ status: "loading", error: null });
      const who = owner();
      try {
        const rows = await pull();
        if (owner() !== who) { emit({ status: "idle" }); return performSync(); }
        /* Read after the wait: a tap during it is in the local copy and nowhere else. */
        const programmes = saved(), local = readLocal(), theirs = {};
        programmes.forEach(({ id, key }) => {
          if (rows.has(id)) theirs[key] = mergeRecord(theirs[key], rows.get(id));
        });
        const records = { ...local.records };
        Object.keys(theirs).forEach(key => { records[key] = mergeRecord(local.records[key], theirs[key]); });
        const merged = { sorted: local.sorted || rows.size > 0, records };
        if (JSON.stringify(merged) !== JSON.stringify(local)) {
          writeLocal(merged);
          if (options.onMerged) options.onMerged();
        }
        /* Held back until the sort is done, because a phone that finds records here takes the
           account as sorted. */
        if (merged.sorted) await push(rows, programmes, records);
        pending = false;
        emit({ status: "ready", error: null });
      } catch (error) {
        const missing = isMissingTable(error);
        pending = true;
        emit(missing ? { status: "unavailable", error: null } : {
          status: isNetworkError(error) ? "offline" : "error",
          error: { message: isNetworkError(error) ? "You appear to be offline."
            : "Could not save your programme dates to your account." } });
      }
      return publicState();
    }

    function sync() {
      if (run) { again = true; return run; }
      run = (async () => {
        let tries = 0;
        do { again = false; await performSync(); } while (again && ++tries < 3);
        return publicState();
      })().finally(() => { run = null; });
      return run;
    }

    /* Synchronous and local; the account hears about it afterwards. False when the phone could
       not store it. */
    function write(change) {
      const local = readLocal();
      change(local);
      const ok = writeLocal(local);
      pending = true;
      if (online() && local.sorted) Promise.resolve().then(sync).catch(() => {});
      return ok;
    }

    return {
      /* `programmes()` is asked at sync time; `onMerged()` runs when the account changed what is
         stored here. Syncing waits for the app, which knows when the library has been read. */
      init(nextOptions) { options = { ...options, ...(nextOptions || {}) }; },
      read: readLocal,
      /* The athlete's own change. `change` holds only the fields that move. */
      put(key, change, at) {
        return write(local => {
          local.records[key] = recordOf({ ...local.records[key], ...change, at: at || new Date().toISOString() });
        });
      },
      /* What arrange() worked out, each with its own stamp. */
      keep(list, sorted) {
        if (!list.length && !sorted) return true;
        return write(local => {
          list.forEach(({ key, record }) => { local.records[key] = recordOf(record); });
          if (sorted) local.sorted = true;
        });
      },
      forget(key) { return write(local => { delete local.records[key]; }); },
      sync,
      getState: publicState,
      subscribe(listener) {
        listeners.add(listener);
        listener(publicState());
        return () => listeners.delete(listener);
      }
    };
  }

  return { createRecordStore, arrange, mergeRecord, recordOf, addDays, LOCAL_KEY, SORTED };
});
