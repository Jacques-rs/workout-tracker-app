(function (root, factory) {
  "use strict";

  const exported = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exported;
    return;
  }

  root.TPMissedReasons = exported.createReasonStore({
    auth: root.TPAuth,
    storage: root.localStorage
  });
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /* Why a week's sessions were missed: one answer per programme and week, and the sole
     `missed_reasons` Data API caller. Device-first, like programme-records.js.

     A reason can name an illness or injury, so the app asks for, stores and shows one only while
     the athlete's consent covers it. See "Missed-session reasons" in docs/backend.md. */
  const LOCAL_KEY = "tp_missed_reasons_v1";
  const COLUMNS = "program_id,week,reason,changed_at";
  const REASON_MAX = 500;
  const UNKNOWN = "1970-01-01T00:00:00.000Z";

  function text(value) {
    return String(value == null ? "" : value).trim();
  }

  /* 0 when it is not a week the account would take. */
  function weekOf(value) {
    const week = Number(text(value));
    return Number.isInteger(week) && week >= 1 ? week : 0;
  }

  /* An empty reason is a skip, which is an answer too. */
  function answerOf(value) {
    const raw = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    const at = Date.parse(text(raw.at));
    /* Cut by whole characters: half an emoji is refused by the account every time it is sent. */
    return { reason: Array.from(text(raw.reason)).slice(0, REASON_MAX).join(""),
      at: Number.isFinite(at) ? new Date(at).toISOString() : UNKNOWN };
  }

  function sameAnswer(a, b) {
    return JSON.stringify(a && answerOf(a)) === JSON.stringify(b && answerOf(b));
  }

  /* The later change wins. On an equal stamp a reason beats a skip, then the account's wins, so
     phones settle on one answer. */
  function mergeAnswer(mine, theirs) {
    if (!mine || !theirs) return mine || theirs || null;
    const a = answerOf(mine), b = answerOf(theirs);
    if (a.at !== b.at) return a.at > b.at ? a : b;
    return a.reason && !b.reason ? a : b;
  }

  function mergeWeeks(mine, theirs) {
    const weeks = { ...mine };
    Object.keys(theirs || {}).forEach(week => { weeks[week] = mergeAnswer(weeks[week], theirs[week]); });
    return weeks;
  }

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

  function createReasonStore(deps) {
    deps = deps || {};
    const auth = deps.auth;
    const storage = deps.storage;
    let options = {};
    let run = null, again = false;
    let pending = false;
    let state = { status: "idle", error: null };

    /* { <programKey>: { <week>: { reason, at } } } */
    function readLocal() {
      let raw = null;
      try { raw = JSON.parse(storage && storage.getItem(LOCAL_KEY) || "null"); } catch (_) {}
      const source = raw && raw.answers && typeof raw.answers === "object" ? raw.answers : {};
      const answers = {};
      Object.keys(source).forEach(key => {
        const weeks = source[key];
        if (!text(key) || !weeks || typeof weeks !== "object") return;
        Object.keys(weeks).forEach(week => {
          if (!weekOf(week) || !weeks[week] || typeof weeks[week] !== "object") return;
          (answers[key] = answers[key] || {})[weekOf(week)] = answerOf(weeks[week]);
        });
      });
      return answers;
    }

    function writeLocal(answers) {
      try {
        if (storage) storage.setItem(LOCAL_KEY, JSON.stringify({ answers }));
        return true;
      } catch (_) { return false; }
    }

    function publicState() {
      return { status: state.status, error: state.error ? { ...state.error } : null, pending };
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

    /* The library as { id, key }, the one to write first for its key. */
    function saved() {
      const list = options.programmes ? options.programmes() : [];
      return (Array.isArray(list) ? list : []).filter(p => p && text(p.id) && text(p.key));
    }

    async function pull() {
      const result = await auth._client.from("missed_reasons").select(COLUMNS);
      if (result.error) throw result.error;
      const rows = new Map();
      (Array.isArray(result.data) ? result.data : []).forEach(row => {
        const id = text(row && row.program_id), week = weekOf(row && row.week);
        if (!id || !week) return;
        if (!rows.has(id)) rows.set(id, {});
        rows.get(id)[week] = answerOf({ reason: row.reason, at: row.changed_at });
      });
      return rows;
    }

    /* True when everything was sent. One programme at a time, because one the account does not
       have yet must not hold back the others. An update leaves a row alone that another phone
       has changed since it was read; the next sync merges that. */
    async function push(rows, programmes, answers, who) {
      const done = new Set(), table = () => auth._client.from("missed_reasons");
      const toRow = answer => ({ reason: answer.reason, changed_at: answer.at });
      /* The server holds back a clock that runs ahead. Keeping our own time would let this phone
         undo what another does next. */
      const settle = (key, data) => {
        const local = readLocal();
        let changed = false;
        (data || []).forEach(row => {
          const week = weekOf(row.week), stored = answerOf({ reason: row.reason, at: row.changed_at });
          const mine = local[key] && local[key][week];
          if (!mine || !sameAnswer(mine, answers[key][week]) || sameAnswer(stored, mine)) return;
          local[key][week] = stored;
          changed = true;
        });
        if (changed) writeLocal(local);
      };
      let all = true;
      for (const { id, key } of programmes) {
        if (!answers[key] || done.has(key)) continue;
        done.add(key);
        const theirs = rows.get(id) || {}, weeks = Object.keys(answers[key]);
        const inserts = weeks.filter(week => !theirs[week])
          .map(week => ({ program_id: id, week: weekOf(week), ...toRow(answers[key][week]) }));
        if (inserts.length) {
          if (owner() !== who) return false;
          const result = await table().insert(inserts).select(COLUMNS);
          const code = text(result.error && result.error.code);
          /* Another phone got there first. */
          if (code === "23505") again = true;
          /* Not in the account yet. Sent by the sync that follows its upload. */
          else if (code === "23503") { all = false; continue; }
          else if (result.error) throw result.error;
          else settle(key, result.data);
        }
        for (const week of weeks) {
          if (!theirs[week] || sameAnswer(answers[key][week], theirs[week])) continue;
          if (owner() !== who) return false;
          const answer = answers[key][week];
          const result = await table().update(toRow(answer)).eq("program_id", id)
            .eq("week", weekOf(week)).lte("changed_at", answer.at).select(COLUMNS);
          if (result.error) throw result.error;
          settle(key, result.data);
        }
      }
      return all;
    }

    async function performSync() {
      if (!online()) return;
      const who = owner();
      try {
        const rows = await pull();
        /* Somebody else's turn, or nobody's: start again as whoever is here now. */
        if (owner() !== who) { again = true; return; }
        /* Read after the wait: a tap during it is in the local copy and nowhere else. */
        const programmes = saved(), local = readLocal(), merged = { ...local };
        programmes.forEach(({ id, key }) => {
          if (rows.has(id)) merged[key] = mergeWeeks(merged[key], rows.get(id));
        });
        if (JSON.stringify(merged) !== JSON.stringify(local)) {
          writeLocal(merged);
          if (options.onMerged) options.onMerged();
        }
        pending = !(await push(rows, programmes, merged, who));
        state = { status: "ready", error: null };
      } catch (error) {
        pending = true;
        const offline = isNetworkError(error);
        state = isMissingTable(error) ? { status: "unavailable", error: null } : {
          status: offline ? "offline" : "error",
          error: { message: offline ? "You appear to be offline."
            : "Could not save why sessions were missed to your account." } };
      }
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
    function write(answers) {
      const ok = writeLocal(answers);
      pending = true;
      if (online()) Promise.resolve().then(sync).catch(() => {});
      return ok;
    }

    return {
      /* `programmes()` is asked at sync time; `onMerged()` runs when the account changed what is
         stored here. Syncing waits for the app, which knows when the library has been read. */
      init(nextOptions) { options = { ...options, ...(nextOptions || {}) }; },
      /* null until the week is answered or skipped; a skip is { reason: "" }. Local and
         synchronous: safe to call from a render. */
      get(key, week) {
        const weeks = readLocal()[key];
        return weeks && weeks[weekOf(week)] || null;
      },
      put(key, week, reason, at) {
        if (!text(key) || !weekOf(week)) return false;
        const answers = readLocal();
        answers[key] = { ...answers[key], [weekOf(week)]: answerOf({ reason, at: at || new Date().toISOString() }) };
        return write(answers);
      },
      /* A programme removed before it was trained takes its answers off this phone. */
      forget(key) {
        const answers = readLocal();
        if (!answers[key]) return true;
        delete answers[key];
        return write(answers);
      },
      sync,
      getState: publicState
    };
  }

  return { createReasonStore, mergeAnswer, answerOf, LOCAL_KEY };
});
