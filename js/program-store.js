(function (root, factory) {
  "use strict";

  const exported = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exported;
    return;
  }

  root.TPPrograms = exported.createProgramStore({
    auth: root.TPAuth,
    storage: root.localStorage,
    randomUUID: root.crypto && root.crypto.randomUUID
      ? root.crypto.randomUUID.bind(root.crypto) : null
  });
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const ACTIVE_KEY = "tp_active_program_v1";
  /* The library as last read, so a programme that is not on the phone yet can still be shown with
     no signal. Newest first and bounded, because logged sessions share this storage. */
  const LIBRARY_KEY = "tp_library_v1";
  const LIBRARY_MAX = 600000;
  const COLUMNS = "id,title,schema_version,program_version,payload,revision,created_at,updated_at";

  function text(value) {
    return String(value == null ? "" : value).trim();
  }

  function validProgram(program) {
    return !!(program && typeof program === "object" && program.meta &&
      Array.isArray(program.exercises));
  }

  function safeActive(storage) {
    try {
      const value = JSON.parse(storage && storage.getItem(ACTIVE_KEY) || "null");
      if (!value || typeof value !== "object") return null;
      if (!text(value.id)) return null;
      return {
        id: text(value.id),
        revision: Math.max(0, Number(value.revision) || 0),
        pending: !!value.pending
      };
    } catch (_) {
      return null;
    }
  }

  function isNetworkError(error) {
    const message = text(error && error.message).toLowerCase();
    const code = text(error && error.code).toLowerCase();
    return code === "network_error" || code === "request_timeout" ||
      message.includes("failed to fetch") || message.includes("network") ||
      message.includes("load failed") || message.includes("fetch failed");
  }

  function messageFor(error, fallback) {
    if (isNetworkError(error)) return "You appear to be offline.";
    return text(error && error.message) || fallback || "Programme request failed.";
  }

  function fallbackUUID() {
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 15) | 64;
      bytes[8] = (bytes[8] & 63) | 128;
      const hex = Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
    throw new Error("This browser cannot create a secure programme identifier.");
  }

  function normalizeRow(row) {
    if (!row || !text(row.id) || !validProgram(row.payload)) return null;
    const version = Number(row.program_version);
    const revision = Number(row.revision);
    const meta = row.payload.meta || {};
    return {
      id: text(row.id),
      title: text(row.title) || text(meta.block) || "Untitled programme",
      schemaVersion: text(row.schema_version || meta.schema),
      programVersion: Number.isFinite(version) && version > 0 ? Math.floor(version) : 0,
      revision: Number.isFinite(revision) && revision > 0 ? Math.floor(revision) : 1,
      createdAt: text(row.created_at),
      updatedAt: text(row.updated_at),
      athlete: text(meta.athlete),
      weeks: Math.max(1, Number(meta.weeks) || 1),
      changeNote: text(meta.changeNote).slice(0, 280),
      startDate: /^\d{4}-\d{2}-\d{2}$/.test(text(meta.startDate)) ? text(meta.startDate) : "",
      payload: row.payload
    };
  }

  function sessionMatches(program, session) {
    if (!validProgram(program) || !session || typeof session !== "object") return false;
    const meta = program.meta || {};
    if (text(session.block) && text(meta.block) !== text(session.block)) return false;
    if (text(session.athlete) && text(meta.athlete) !== text(session.athlete)) return false;
    const week = Math.max(1, Number(session.week) || 1);
    const day = text(session.day);
    const exercises = program.exercises.filter(exercise => {
      if (text(exercise && exercise.day) !== day) return false;
      return text(meta.schema) !== "tp-program-2" || Number(exercise.week) === week;
    });
    if (!exercises.length) return false;
    const ids = new Set(exercises.map(exercise => text(exercise && exercise.id)).filter(Boolean));
    const loggedIds = session.entries && typeof session.entries === "object"
      ? Object.keys(session.entries) : [];
    return loggedIds.every(id => ids.has(text(id)));
  }

  function createProgramStore(deps) {
    deps = deps || {};
    const auth = deps.auth;
    const storage = deps.storage;
    const listeners = new Set();
    const uuid = deps.randomUUID || fallbackUUID;
    let options = {};
    let active = safeActive(storage);
    let rows = [];
    let listed = false;
    let lastRead = null;
    let unsubscribe = null;
    let initialized = false;
    let run = null;
    let state = { status: "idle", error: null };

    function publicState() {
      return {
        status: state.status,
        error: state.error ? { ...state.error } : null,
        activeId: active && active.id || "",
        pending: !!(active && active.pending) || unsaved().length > 0,
        items: rows.map(row => ({
          id: row.id,
          title: row.title,
          schemaVersion: row.schemaVersion,
          programVersion: row.programVersion,
          revision: row.revision,
          updatedAt: row.updatedAt,
          athlete: row.athlete,
          weeks: row.weeks,
          changeNote: row.changeNote,
          startDate: row.startDate,
          active: !!(active && active.id === row.id),
          current: !!(active && active.id === row.id && !active.pending && active.revision === row.revision)
        }))
      };
    }

    function emit(next) {
      state = { ...state, ...(next || {}) };
      const snapshot = publicState();
      listeners.forEach(listener => {
        try { listener(snapshot); } catch (_) {}
      });
    }

    function writeActive(next) {
      active = next;
      try {
        if (storage) {
          if (next) storage.setItem(ACTIVE_KEY, JSON.stringify(next));
          else storage.removeItem(ACTIVE_KEY);
        }
      } catch (_) {}
    }

    function authState() {
      return auth && auth.getState ? auth.getState() : { status: "unavailable" };
    }

    /* Whose data this phone may hold now. An answer that arrives after the account was deleted
       from it must not be written back, where the next person would get it. */
    function owner() {
      if (auth && auth.canAccessCached && !auth.canAccessCached()) return "";
      return text(((auth && auth.getState && auth.getState() || {}).owner || {}).userId);
    }

    function client() {
      return auth && auth._client;
    }

    function recordFor(id, program) {
      const meta = program.meta || {};
      const rawVersion = Number(meta.version);
      return {
        id,
        title: text(meta.block) || "Untitled programme",
        schema_version: text(meta.schema),
        program_version: Number.isFinite(rawVersion) && rawVersion > 0 ? Math.floor(rawVersion) : 0,
        payload: program
      };
    }

    async function findRemote(id) {
      const result = await client().from("programs").select(COLUMNS)
        .eq("id", id).is("deleted_at", null).maybeSingle();
      if (result.error) throw result.error;
      return normalizeRow(result.data);
    }

    async function insertRemote(id, program) {
      const result = await client().from("programs").insert(recordFor(id, program))
        .select(COLUMNS).single();
      if (result.error) {
        if (String(result.error.code || "") === "23505") {
          const existing = await findRemote(id);
          if (existing) return existing;
        }
        throw result.error;
      }
      const row = normalizeRow(result.data);
      if (!row) throw new Error("The programme service returned an invalid record.");
      return row;
    }

    function readLibrary() {
      if (lastRead) return lastRead;
      try {
        const value = JSON.parse(storage && storage.getItem(LIBRARY_KEY) || "null");
        lastRead = Array.isArray(value) ? value.filter(row => row && text(row.id) && validProgram(row.payload)) : [];
      } catch (_) { lastRead = []; }
      return lastRead;
    }

    /* Added on this phone and not in the account yet. They live in the kept library alone, so
       they are never dropped to save room. */
    function unsaved() {
      return readLibrary().filter(row => row.pending && !rows.some(known => known.id === row.id) &&
        !(active && active.id === row.id));
    }

    /* The active programme is left out: the phone holds it already. False when it did not fit. */
    function writeLibrary(more) {
      const kept = [...(more || []), ...unsaved()];
      let size = 2;
      (listed ? rows : readLibrary()).forEach(row => {
        if ((active && active.id === row.id) || kept.some(known => known.id === row.id)) return;
        size += JSON.stringify(row).length + 1;
        if (size <= LIBRARY_MAX) kept.push(row);
      });
      const was = lastRead;
      lastRead = kept;
      try { if (storage) storage.setItem(LIBRARY_KEY, JSON.stringify(kept)); return true; }
      catch (_) {
        if (kept.some(row => row.pending)) { lastRead = was; return false; }
        try { storage.removeItem(LIBRARY_KEY); } catch (_) {}
        return false;
      }
    }

    function localRow(id, program, revision, pending) {
      const stamp = new Date().toISOString();
      return { ...normalizeRow({ ...recordFor(id, program), revision: 1, created_at: stamp, updated_at: stamp }),
        revision: revision || 0, pending: !!pending };
    }

    /* The active programme as a row of the library, for when another takes its place: with no
       signal the library does not hold it, and one not saved yet is nowhere else. */
    function outgoing(nextId) {
      const program = options.getCachedProgram && options.getCachedProgram();
      if (!active || active.id === nextId || !validProgram(program)) return [];
      return active.pending || !library().some(row => row.id === active.id)
        ? [localRow(active.id, program, active.revision, active.pending)] : [];
    }

    /* Every programme in the account with its payload, newest first, as last read: with no
       signal, what this phone kept. Nothing while the account is hidden. */
    function library() {
      if (!listed && auth && auth.canAccessCached && !auth.canAccessCached()) return [];
      return listed ? [...unsaved(), ...rows] : readLibrary().slice();
    }

    function addRow(row) {
      rows = [row, ...rows.filter(item => item.id !== row.id)];
      rows.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    }

    async function savePending(program) {
      if (!active || !active.id || !active.pending) return null;
      if (authState().status !== "authenticated" || !client()) return null;
      const who = owner();
      try {
        const row = await insertRemote(active.id, program);
        if (owner() !== who) return null;
        writeActive({ id: row.id, revision: row.revision, pending: false });
        addRow(row);
        emit({ status: "ready", error: null });
        return row;
      } catch (error) {
        if (!isNetworkError(error)) writeActive(null);
        emit({ status: isNetworkError(error) ? "offline" : "error",
          error: { message: messageFor(error, "Could not save the programme to your account.") } });
        return null;
      }
    }

    async function performRefresh() {
      if (authState().status !== "authenticated" || !client()) return publicState();
      emit({ status: "loading", error: null });
      const who = owner();
      const cached = options.getCachedProgram && options.getCachedProgram();
      if (active && active.pending) {
        if (validProgram(cached)) await savePending(cached);
        else writeActive(null);
      }
      await saveAdded();
      try {
        const result = await client().from("programs").select(COLUMNS)
          .is("deleted_at", null).order("updated_at", { ascending: false });
        if (owner() !== who) { emit({ status: "idle" }); return performRefresh(); }
        if (result.error) throw result.error;
        rows = (Array.isArray(result.data) ? result.data : []).map(normalizeRow).filter(Boolean);
        listed = true;
        writeLibrary();
        emit({ status: "ready", error: null });
      } catch (error) {
        emit({ status: isNetworkError(error) ? "offline" : "error",
          error: { message: messageFor(error, "Could not load the programme library.") } });
      }
      return publicState();
    }

    /* One that cannot be saved stays on the phone and is tried again at the next refresh. */
    async function saveAdded() {
      const who = owner();
      let error = null;
      for (const row of unsaved()) {
        try {
          const saved = await insertRemote(row.id, row.payload);
          if (owner() === who) addRow(saved);
        } catch (failure) { error = failure; }
        if (owner() !== who) return error;
      }
      writeLibrary();
      return error;
    }

    function refresh() {
      if (run) return run;
      run = performRefresh().finally(() => { run = null; });
      return run;
    }

    function handleAuth(next) {
      const status = next && next.status;
      if (status === "authenticated") { refresh(); return; }
      if (status === "offline-owner" || status === "unavailable") {
        emit({ status: "offline", error: next && next.error || null });
        return;
      }
      rows = [];
      listed = false;
      /* No account on this phone: what is in memory must not outlive what was cleared from it. */
      if (storage && !(next && next.owner)) { lastRead = null; active = safeActive(storage); }
      emit({ status: status === "loading" ? "loading" : "idle", error: null });
    }

    function beginLocal(program, shouldActivate) {
      if (!validProgram(program)) throw new Error("This file isn't a programme.");
      const id = uuid();
      if (shouldActivate && options.onActivate) options.onActivate(program);
      writeActive({ id, revision: 0, pending: true });
      emit({ error: null });
      return id;
    }

    async function importProgram(program) {
      const id = beginLocal(program, true);
      if (authState().status !== "authenticated" || !client()) {
        emit({ status: "offline", error: null });
        return { ok: true, pending: true, id };
      }
      const row = await savePending(program);
      return row
        ? { ok: true, pending: false, id: row.id }
        : { ok: false, pending: !!(active && active.pending), id,
            error: publicState().error };
    }

    /* Into the library without using it: starting it is the athlete's own tap. */
    async function addProgram(program) {
      if (!validProgram(program)) throw new Error("This file isn't a programme.");
      const id = uuid(), kept = writeLibrary([localRow(id, program, 0, true)]);
      const online = authState().status === "authenticated" && !!client();
      if (!kept && !online) return { ok: false, error: { message: "There is no room for it on this device." } };
      if (!kept) lastRead = [localRow(id, program, 0, true), ...readLibrary()];
      emit({ error: null });
      if (!online) { emit({ status: "offline", error: null }); return { ok: true, pending: true, id }; }
      const error = await saveAdded();
      const saved = rows.some(row => row.id === id);
      emit(saved ? { status: "ready", error: null } : { status: isNetworkError(error) ? "offline" : "error",
        error: { message: messageFor(error, "Could not save the programme to your account.") } });
      return saved || kept ? { ok: true, pending: !saved, id } : { ok: false, error: publicState().error };
    }

    async function backUpCached() {
      const cached = options.getCachedProgram && options.getCachedProgram();
      const id = beginLocal(cached, false);
      if (authState().status !== "authenticated" || !client()) {
        emit({ status: "offline", error: null });
        return { ok: true, pending: true, id };
      }
      const row = await savePending(cached);
      return row ? { ok: true, pending: false, id: row.id }
        : { ok: false, pending: !!(active && active.pending), id, error: publicState().error };
    }

    /* With no signal, the copy kept on this phone will do: the next refresh offers anything newer.
       `copy` is one the app kept itself, as { payload, revision, pending }, and is used as it is. */
    function activate(id, copy) {
      const row = copy || library().find(item => item.id === id);
      if (!row) return { ok: false, error: { message: "That programme is not available on this device." } };
      const replaced = outgoing(id);
      /* The marker first: the app asks which row is in use while it loads the programme. */
      const was = active;
      writeActive({ id, revision: row.revision, pending: !!row.pending });
      try { if (options.onActivate) options.onActivate(row.payload); }
      catch (_) {
        writeActive(was);
        return { ok: false, error: { message: "There is no room for it on this device." } };
      }
      writeLibrary(replaced);
      emit({ error: null });
      return { ok: true };
    }

    /* No programme is in use any more, and the one that was stays in the library. */
    function release() {
      const replaced = outgoing("");
      writeActive(null);
      writeLibrary(replaced);
      emit({ error: null });
    }

    async function remove(id) {
      if (unsaved().some(item => item.id === id)) {
        lastRead = readLibrary().filter(item => item.id !== id);
        writeLibrary();
        emit({ error: null });
        return { ok: true };
      }
      if (authState().status !== "authenticated" || !client())
        return { ok: false, error: { message: "Go online before removing a programme." } };
      const row = rows.find(item => item.id === id);
      if (!row) return { ok: false, error: { message: "That programme was already removed." } };
      try {
        const result = await client().from("programs")
          .update({ deleted_at: new Date().toISOString() })
          .eq("id", row.id).eq("revision", row.revision)
          .select("id").maybeSingle();
        if (result.error) throw result.error;
        if (!result.data) {
          await refresh();
          return { ok: false, error: { message: "This programme changed on another device. Check it and try again." } };
        }
        rows = rows.filter(item => item.id !== row.id);
        writeLibrary();
        if (active && active.id === row.id) {
          writeActive(null);
          if (options.onClearActive) options.onClearActive();
        }
        emit({ status: "ready", error: null });
        return { ok: true };
      } catch (error) {
        emit({ status: isNetworkError(error) ? "offline" : "error",
          error: { message: messageFor(error, "Could not remove the programme.") } });
        return { ok: false, error: publicState().error };
      }
    }

    function init(nextOptions) {
      options = { ...options, ...(nextOptions || {}) };
      if (initialized) { handleAuth(authState()); return; }
      initialized = true;
      if (auth && auth.subscribe) unsubscribe = auth.subscribe(handleAuth);
      else handleAuth({ status: "unavailable" });
    }

    return {
      init,
      refresh,
      importProgram,
      addProgram,
      backUpCached,
      activate,
      release,
      remove,
      library,
      isListed() { return listed; },
      getActiveIdentity() {
        return active ? { id: active.id, revision: active.revision, pending: active.pending } : null;
      },
      isRemoteAvailable(id) {
        if (!text(id)) return false;
        if (active && active.id === id && !active.pending) return true;
        return rows.some(row => row.id === id);
      },
      resolveSessionProgram(session) {
        const cached = options.getCachedProgram && options.getCachedProgram();
        const matches = rows.filter(row => sessionMatches(row.payload, session))
          .map(row => ({ id: row.id, pending: false, payload: row.payload }));
        if (active && sessionMatches(cached, session) && !matches.some(match => match.id === active.id)) {
          matches.push({ id: active.id, pending: active.pending, payload: cached });
        }
        return matches.length === 1
          ? matches[0]
          : null;
      },
      getState: publicState,
      subscribe(listener) {
        listeners.add(listener);
        listener(publicState());
        return () => listeners.delete(listener);
      },
      destroy() {
        if (unsubscribe) unsubscribe();
        unsubscribe = null;
        initialized = false;
      }
    };
  }

  return { createProgramStore, safeActive, normalizeRow, validProgram, isNetworkError,
    sessionMatches, ACTIVE_KEY, LIBRARY_KEY };
});
