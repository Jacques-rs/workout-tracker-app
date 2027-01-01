#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const { createSessionStore, samePayload, QUEUE_KEY } = require("../js/session-store.js");

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key)
  };
}

function payload(note, date = "2026-08-16") {
  return {
    schema: "tp-session-3", block: "Test block", athlete: "Test Athlete",
    athleteId: "test-athlete", programVersion: 1, week: 1,
    day: "Day 1 - Test", date, exportedAt: `${date}T10:00:00.000Z`,
    tracking: { perSetLogging: true }, session: { overall: note },
    entries: [{ exercise: "Squat", done: true, load: "80", reps: "5", rpe: "7",
      painDuring: "", notes: note, prescribed: { sets: "1", reps: "5", load: "", rpe: "" }, sets: [] }]
  };
}

function serverRow(record, revision = 1) {
  return {
    ...record,
    conflict_of: record.conflict_of || null,
    revision,
    created_at: record.created_at || "2026-08-16T10:00:00.000Z",
    updated_at: `2026-08-16T10:00:0${Math.min(9, revision)}.000Z`,
    deleted_at: record.deleted_at || null
  };
}

// Postgres returns jsonb object keys shortest first, then in byte order, at every depth.
function jsonbOrder(value) {
  if (Array.isArray(value)) return value.map(jsonbOrder);
  if (!value || typeof value !== "object") return value;
  const keys = Object.keys(value).sort((a, b) =>
    Buffer.byteLength(a) - Buffer.byteLength(b) || Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return Object.fromEntries(keys.map(key => [key, jsonbOrder(value[key])]));
}

function fromServer(row) {
  return row && { ...row, payload: jsonbOrder(row.payload) };
}

function fakeClient(seed = []) {
  const rows = seed.map(row => ({ ...row }));
  let offline = false;
  let holdUpdate = false;
  let failInserts = false;
  let loseUpdateReply = false;
  let releaseUpdate = null;
  class Query {
    constructor() { this.operation = "select"; this.value = null; this.filters = []; this.bounds = null; }
    select() { return this; }
    insert(value) { this.operation = "insert"; this.value = value; return this; }
    update(value) { this.operation = "update"; this.value = value; return this; }
    eq(key, value) { this.filters.push(row => row[key] === value); return this; }
    is(key, value) { this.filters.push(row => row[key] === value); return this; }
    not(key, operator, value) {
      assert.equal(operator, "is"); this.filters.push(row => row[key] !== value); return this;
    }
    order() { return this; }
    range(from, to) { this.bounds = [from, to]; return this; }
    matching() { return rows.filter(row => this.filters.every(filter => filter(row))); }
    execute(one) {
      if (offline) return Promise.resolve({ data: null, error: { code: "network_error", message: "Failed to fetch" } });
      if (this.operation === "insert") {
        if (failInserts) return Promise.resolve({ data: null, error: { code: "network_error", message: "Failed to fetch" } });
        if (rows.some(row => row.id === this.value.id))
          return Promise.resolve({ data: null, error: { code: "23505", message: "duplicate id" } });
        const canonical = !this.value.conflict_of && rows.some(row => !row.deleted_at && !row.conflict_of &&
          row.program_id === this.value.program_id && row.session_date === this.value.session_date && row.day === this.value.day);
        if (canonical) return Promise.resolve({ data: null, error: { code: "23505", message: "duplicate canonical" } });
        const row = serverRow(this.value);
        rows.push(row);
        return Promise.resolve({ data: fromServer(row), error: null });
      }
      if (this.operation === "update") {
        const hit = this.matching()[0] || null;
        const finish = () => {
          if (hit) Object.assign(hit, this.value, serverRow({ ...hit, ...this.value }, hit.revision + 1));
          if (loseUpdateReply) {
            loseUpdateReply = false;
            return { data: null, error: { code: "network_error", message: "Failed to fetch" } };
          }
          return { data: fromServer(hit), error: null };
        };
        if (holdUpdate) {
          holdUpdate = false;
          return new Promise(resolve => { releaseUpdate = () => { releaseUpdate = null; resolve(finish()); }; });
        }
        return Promise.resolve(finish());
      }
      let found = this.matching().slice().sort((a, b) =>
        String(b.session_date).localeCompare(String(a.session_date)) ||
        String(b.updated_at).localeCompare(String(a.updated_at))).map(fromServer);
      if (this.bounds) found = found.slice(this.bounds[0], this.bounds[1] + 1);
      return Promise.resolve({ data: one ? found[0] || null : found, error: null });
    }
    single() { return this.execute(true); }
    maybeSingle() { return this.execute(true); }
    then(resolve, reject) { return this.execute(false).then(resolve, reject); }
  }
  return {
    rows,
    setOffline(value) { offline = value; },
    setFailInserts(value) { failInserts = value; },
    holdNextUpdate() { holdUpdate = true; },
    loseNextUpdateReply() { loseUpdateReply = true; },
    releaseUpdate() { if (releaseUpdate) releaseUpdate(); },
    from(table) { assert.equal(table, "session_logs"); return new Query(); }
  };
}

function fakeAuth(client, initial = "offline-owner") {
  let state = { status: initial, user: initial === "authenticated" ? { id: "user-one" } : null };
  const listeners = new Set();
  return {
    _client: client,
    getState: () => state,
    subscribe(listener) { listeners.add(listener); listener(state); return () => listeners.delete(listener); },
    setStatus(status) {
      state = { status, user: status === "authenticated" ? { id: "user-one" } : null };
      listeners.forEach(listener => listener(state));
    }
  };
}

function fakePrograms(programId) {
  let ready = false;
  const listeners = new Set();
  const program = { meta: { block: "Test block", athlete: "Test Athlete", schema: "tp-program-2" }, exercises: [] };
  return {
    getActiveIdentity: () => ({ id: programId, revision: ready ? 1 : 0, pending: !ready }),
    isRemoteAvailable: id => ready && id === programId,
    resolveSessionProgram: session => session.block === "Test block"
      ? { id: programId, pending: !ready, payload: program } : null,
    subscribe(listener) { listeners.add(listener); listener({ status: ready ? "ready" : "offline" }); return () => listeners.delete(listener); },
    setReady(value) { ready = value; listeners.forEach(listener => listener({ status: ready ? "ready" : "offline" })); }
  };
}

(async function () {
  const programId = "10000000-0000-4000-8000-000000000001";
  const ids = [
    "20000000-0000-4000-8000-000000000001",
    "20000000-0000-4000-8000-000000000002",
    "20000000-0000-4000-8000-000000000003",
    "20000000-0000-4000-8000-000000000004"
  ];
  const client = fakeClient();
  const auth = fakeAuth(client);
  const programs = fakePrograms(programId);
  const storage = memoryStorage();
  const timers = [];
  const local = [{ key: "tp_sess_v1::2026-08-16::Day 1 - Test",
    session: { block: "Test block", athlete: "Test Athlete", week: 1,
      day: "Day 1 - Test", date: "2026-08-16", session: {}, entries: {} } }];
  const store = createSessionStore({ auth, programs, storage,
    randomUUID: () => ids.shift(), setTimer(fn, ms) { const timer = { fn, ms }; timers.push(timer); return timer; },
    clearTimer() {} });
  store.init({ readLocalSessions: () => local,
    buildPayload: session => payload(session.session.overall || "backfilled", session.date) });

  console.log("\nlocal-first queue and programme ordering");
  const key = local[0].key;
  assert.equal(store.stage(key, programId, payload("offline edit")), true);
  assert.equal(client.rows.length, 0, "staging performs no immediate network write");
  let saved = JSON.parse(storage.getItem(QUEUE_KEY));
  assert.equal(saved.items[key].dirty, true);
  assert.equal(saved.items[key].id, "20000000-0000-4000-8000-000000000001", "the queued UUID is durable");
  auth.setStatus("authenticated");
  await store.refresh();
  assert.equal(client.rows.length, 0, "a session waits for its pending programme foreign key");
  programs.setReady(true);
  await store.refresh();
  assert.equal(client.rows.length, 1, "reconnect uploads the queued snapshot");
  saved = JSON.parse(storage.getItem(QUEUE_KEY));
  assert.equal(saved.items[key].dirty, false);
  assert.equal(saved.items[key].revision, 1);
  assert.equal(saved.items[key].payload, null, "a clean mapping drops its duplicate queue payload");

  console.log("\nrevision update and recoverable conflict");
  store.stage(key, programId, { ...payload("second edit"), week: 2 });
  await store.refresh();
  assert.equal(client.rows[0].revision, 2, "a current revision updates in place");
  assert.equal(client.rows.length, 1, "a changed week does not make a second row");
  assert.equal(client.rows[0].week, 2, "it corrects the week on the same one");
  const finished = { ...payload("second edit"), finishedAt: "2026-08-16T10:30:00.000Z" };
  assert.equal(samePayload(finished, payload("second edit")), false, "a finish alone is a change worth sending");
  store.stage(key, programId, finished);
  await store.refresh();
  assert.equal(client.rows[0].payload.finishedAt, finished.finishedAt, "the account row carries the finish");
  store.stage(key, programId, { ...finished, finishedAt: "" });
  await store.refresh();
  assert.equal(client.rows[0].payload.finishedAt, "", "and a reopen clears it");
  client.rows[0].payload = payload("other device edit");
  client.rows[0].revision++;
  store.stage(key, programId, payload("stale local edit"));
  await store.refresh();
  assert.equal(client.rows.length, 2, "a stale local revision is preserved as another row");
  const conflict = client.rows.find(row => row.conflict_of === client.rows[0].id);
  assert.ok(conflict, "the preserved row points at the canonical session");
  assert.equal(conflict.payload.session.overall, "stale local edit");
  assert.equal(store.getState().conflicts, 1, "history reports the conflict copy honestly");
  assert.deepEqual([store.isSaved(key), store.savedId(key)], [true, ""], "and the copy is never the one to remind about");

  console.log("\nnewer local generation survives an in-flight upload");
  client.holdNextUpdate();
  store.stage(key, programId, payload("first in-flight edit"));
  const inFlight = store.refresh();
  await new Promise(resolve => setImmediate(resolve));
  store.stage(key, programId, payload("newer in-flight edit"));
  client.releaseUpdate();
  await inFlight;
  saved = JSON.parse(storage.getItem(QUEUE_KEY));
  assert.equal(saved.items[key].dirty, true, "an older acknowledgement cannot clear a newer snapshot");
  await store.refresh();
  saved = JSON.parse(storage.getItem(QUEUE_KEY));
  assert.equal(saved.items[key].dirty, false);
  assert.equal(client.rows.find(row => row.id === saved.items[key].id).payload.session.overall,
    "newer in-flight edit", "the follow-up revision carries the newest local generation");

  console.log("\nuncertain insert acknowledgement cannot discard a newer edit");
  const uncertainId = "25000000-0000-4000-8000-000000000001";
  const uncertainClient = fakeClient([serverRow({ id: uncertainId, program_id: programId,
    session_date: "2026-08-17", day: "Day 1 - Test", week: 1,
    schema_version: "tp-session-3", program_version: 1, payload: payload("request reached server", "2026-08-17") })]);
  const uncertainAuth = fakeAuth(uncertainClient, "authenticated");
  const uncertainPrograms = fakePrograms(programId); uncertainPrograms.setReady(true);
  const uncertain = createSessionStore({ auth: uncertainAuth, programs: uncertainPrograms,
    storage: memoryStorage(), randomUUID: () => uncertainId,
    setTimer(fn, ms) { return { fn, ms }; }, clearTimer() {} });
  uncertain.init({ readLocalSessions: () => [], buildPayload: () => null });
  await uncertain.refresh();
  uncertain.stage("uncertain-key", programId, payload("edited after timeout", "2026-08-17"));
  await uncertain.refresh();
  assert.equal(uncertainClient.rows.length, 1, "the stable UUID is adopted rather than duplicated");
  assert.equal(uncertainClient.rows[0].revision, 2);
  assert.equal(uncertainClient.rows[0].payload.session.overall, "edited after timeout",
    "the newer local payload is revision-updated after the uncertain insert");

  console.log("\nnatural-key collision and idempotent adoption");
  const secondStorage = memoryStorage();
  const secondAuth = fakeAuth(client, "authenticated");
  const secondPrograms = fakePrograms(programId); secondPrograms.setReady(true);
  const second = createSessionStore({ auth: secondAuth, programs: secondPrograms, storage: secondStorage,
    randomUUID: () => "20000000-0000-4000-8000-000000000004",
    setTimer(fn, ms) { return { fn, ms }; }, clearTimer() {} });
  second.init({ readLocalSessions: () => [], buildPayload: () => null });
  await second.refresh();
  const otherKey = "tp_sess_v1::2026-08-16::Day 1 - Test";
  second.stage(otherKey, programId, payload("another device"));
  await second.refresh();
  assert.equal(client.rows.filter(row => row.conflict_of === client.rows[0].id).length, 2,
    "a second device cannot create a second canonical row");
  const before = client.rows.length;
  await second.refresh();
  assert.equal(client.rows.length, before, "retries adopt the stable inserted conflict id");

  console.log("\nserver key order is not a difference");
  const original = payload("same session");
  const returned = jsonbOrder(original);
  assert.notEqual(JSON.stringify(returned), JSON.stringify(original), "the fixture really is reordered");
  assert.ok(samePayload(original, returned), "key order is ignored at every depth");
  assert.ok(samePayload(original, { ...returned, exportedAt: "2026-08-16T11:00:00.000Z" }),
    "exportedAt is ignored");
  assert.ok(!samePayload(original, { ...returned, finishedAt: "2026-08-16T11:00:00.000Z" }),
    "finishedAt alone is a difference");
  const nested = jsonbOrder(original);
  nested.entries[0].prescribed.reps = "6";
  assert.ok(!samePayload(original, nested), "a nested value is a difference");
  const twoEntries = { ...original, entries: [original.entries[0], { ...original.entries[0], exercise: "Row" }] };
  assert.ok(!samePayload(twoEntries, { ...twoEntries, entries: twoEntries.entries.slice().reverse() }),
    "array order is a difference");

  const replyClient = fakeClient();
  const replyPrograms = fakePrograms(programId); replyPrograms.setReady(true);
  const replyStore = nextId => {
    const made = createSessionStore({ auth: fakeAuth(replyClient, "authenticated"), programs: replyPrograms,
      storage: memoryStorage(), randomUUID: () => nextId.shift(),
      setTimer(fn, ms) { return { fn, ms }; }, clearTimer() {} });
    made.init({ readLocalSessions: () => [], buildPayload: () => null });
    return made;
  };
  const lostReply = replyStore(["40000000-0000-4000-8000-000000000001", "40000000-0000-4000-8000-000000000002"]);
  await lostReply.refresh();
  lostReply.stage(key, programId, payload("first save"));
  await lostReply.refresh();
  replyClient.loseNextUpdateReply();
  lostReply.stage(key, programId, payload("stored, reply lost"));
  await lostReply.refresh();
  assert.equal(replyClient.rows[0].revision, 2, "the update was stored");
  assert.equal(lostReply.getState().pending, 1, "without a reply the edit stays queued");
  await lostReply.refresh();
  assert.equal(replyClient.rows.length, 1, "the retry adopts the stored update instead of forking a copy");
  assert.equal(lostReply.getState().pending, 0);

  const twin = replyStore(["40000000-0000-4000-8000-000000000003", "40000000-0000-4000-8000-000000000004"]);
  await twin.refresh();
  twin.stage(key, programId, payload("stored, reply lost"));
  await twin.refresh();
  assert.equal(replyClient.rows.length, 1, "an identical canonical session is adopted by a new installation");

  console.log("\nbackfill and offline history boundary");
  const items = store.getState().items;
  assert.ok(items.some(item => item.date === "2026-08-16"), "an eligible local session appears in history");
  auth.setStatus("offline-owner");
  assert.ok(store.getState().items.every(item => !item.id.startsWith("remote-only")),
    "offline history is rebuilt from this installation only");
  auth.setStatus("authenticated"); client.setOffline(true);
  await store.refresh();
  assert.equal(store.getState().error.message,
    "Offline. Workouts from your account will show when you are back online.",
    "losing the connection is explained without sync wording");
  client.setOffline(false);
  auth.setStatus("offline-owner");
  assert.ok(store.getPayload(conflict.id), "readable detail remains available for the local conflict");

  console.log("\nprogramme identity changes cannot overwrite an older cloud session");
  const isolatedStorage = memoryStorage();
  const isolatedAuth = fakeAuth(fakeClient());
  const isolatedPrograms = fakePrograms(programId);
  const isolatedIds = ["30000000-0000-4000-8000-000000000001", "30000000-0000-4000-8000-000000000002"];
  const isolated = createSessionStore({ auth: isolatedAuth, programs: isolatedPrograms,
    storage: isolatedStorage, randomUUID: () => isolatedIds.shift(),
    setTimer(fn, ms) { return { fn, ms }; }, clearTimer() {} });
  isolated.stage("same-local-key", programId, payload("first programme"));
  isolated.stage("same-local-key", "10000000-0000-4000-8000-000000000099", payload("replacement programme"));
  const remapped = JSON.parse(isolatedStorage.getItem(QUEUE_KEY)).items["same-local-key"];
  assert.equal(remapped.id, "30000000-0000-4000-8000-000000000002");
  assert.equal(remapped.revision, 0, "a replacement programme receives a new session identity");
  assert.equal(remapped.conflictOf, null, "the new programme cannot inherit an old conflict chain");

  console.log("\nan edit saved while its programme was unresolvable is staged once the library loads");
  const gapKey = "tp_sess_v1::2026-08-18::Day 1 - Test";
  const gapId = "40000000-0000-4000-8000-000000000001";
  const gapClient = fakeClient();
  const gapAuth = fakeAuth(gapClient, "authenticated");
  const gapPrograms = fakePrograms(programId); gapPrograms.setReady(true);
  const gapStorage = memoryStorage();
  const resolveGap = gapPrograms.resolveSessionProgram;
  const gapSession = { block: "Test block", athlete: "Test Athlete", week: 1, day: "Day 1 - Test",
    date: "2026-08-18", editedAt: new Date().toISOString(), session: { overall: "synced once" }, entries: {} };
  const gapIds = [gapId, "40000000-0000-4000-8000-000000000002"];
  const openGapStore = () => {
    const opened = createSessionStore({ auth: gapAuth, programs: gapPrograms, storage: gapStorage,
      randomUUID: () => gapIds.shift(), setTimer(fn, ms) { return { fn, ms }; }, clearTimer() {} });
    opened.init({ readLocalSessions: () => [{ key: gapKey, session: gapSession }],
      buildPayload: session => payload(session.session.overall, session.date) });
    return opened;
  };
  const gapItem = () => JSON.parse(gapStorage.getItem(QUEUE_KEY)).items[gapKey];
  const later = () => new Promise(resolve => setTimeout(resolve, 5));
  let gap = openGapStore();
  await gap.refresh();
  assert.equal(gapItem().dirty, false);
  assert.equal(gapClient.rows[0].revision, 1);

  gapPrograms.resolveSessionProgram = () => null;
  gapPrograms.setReady(false);
  await later();
  gapSession.session.overall = "edited offline";
  gapSession.editedAt = new Date().toISOString();
  await gap.refresh();
  assert.equal(gapClient.rows[0].payload.session.overall, "synced once", "nothing can be staged without a programme");
  gapPrograms.resolveSessionProgram = () => ({ id: "10000000-0000-4000-8000-000000000099", pending: false, payload: {} });
  await gap.refresh();
  assert.equal(gapClient.rows.length, 1, "a different matching programme cannot claim a synced session");
  assert.equal(gapItem().id, gapId);

  gapPrograms.resolveSessionProgram = resolveGap;
  gapPrograms.setReady(true);
  assert.equal(gapItem().dirty, true, "the library becoming ready stages the missed edit");
  await gap.refresh();
  assert.equal(gapClient.rows.length, 1, "it creates neither a second row nor a conflict copy");
  assert.equal(gapClient.rows[0].id, gapId);
  assert.equal(gapClient.rows[0].revision, 2, "it updates the same account row");
  assert.equal(gapClient.rows[0].payload.session.overall, "edited offline");

  gap.destroy();
  gap = openGapStore();
  await gap.refresh();
  assert.equal(gapItem().dirty, false);
  assert.equal(gapClient.rows[0].revision, 2, "an unchanged session is not uploaded again on the next start");

  console.log("\nan edit stamp ahead of the clock uploads once, not on every start");
  gapSession.editedAt = new Date(Date.now() + 3600000).toISOString();
  await gap.refresh();
  assert.equal(gapClient.rows[0].revision, 3);
  gap.destroy();
  gap = openGapStore();
  await gap.refresh();
  assert.equal(gapClient.rows[0].revision, 3);
  gap.destroy();

  console.log("\nremoving a session: offline, across a reload, and against a second phone");
  const removeKey = "tp_sess_v1::2026-08-20::Day 1 - Test";
  let removeIds = 0;
  /* One phone: its own storage and its own stored sessions, against a shared account. */
  const phone = account => {
    const shelf = new Map();
    const made = { storage: memoryStorage(), dropped: [], timers: [], auth: fakeAuth(account, "authenticated"),
      log(note) {
        shelf.set(removeKey, { block: "Test block", athlete: "Test Athlete", week: 1, day: "Day 1 - Test",
          date: "2026-08-20", editedAt: new Date().toISOString(), session: { overall: note }, entries: {} });
        return made.store.stage(removeKey, programId, payload(note, "2026-08-20"));
      },
      remove() { const done = made.store.remove(removeKey); if (done) shelf.delete(removeKey); return done; },
      holds: () => shelf.has(removeKey),
      session: () => shelf.get(removeKey),
      queue: () => JSON.parse(made.storage.getItem(QUEUE_KEY)).items,
      shows: () => made.store.getState().items.filter(item => item.date === "2026-08-20").length,
      programs: fakePrograms(programId),
      open() {
        if (made.store) made.store.destroy();
        made.store = createSessionStore({ auth: made.auth, programs: made.programs, storage: made.storage,
          randomUUID: () => `50000000-0000-4000-8000-${String(++removeIds).padStart(12, "0")}`,
          setTimer(fn, ms) { made.timers.push(fn); return { fn, ms }; }, clearTimer() {} });
        made.store.init({
          readLocalSessions: () => Array.from(shelf, ([key, session]) => ({ key, session })),
          buildPayload: session => payload(session.session.overall, session.date),
          onRemoved: key => { made.dropped.push(key); shelf.delete(key); } });
        return made.store.refresh();
      } };
    made.programs.setReady(true);
    return made;
  };
  const live = account => account.rows.filter(row => !row.deleted_at);
  const settle = async store => { for (let i = 0; i < 4; i++) await store.refresh(); };

  {
    const account = fakeClient(), one = phone(account);
    await one.open();
    one.log("first save"); await one.store.refresh();
    assert.equal(one.store.isSaved(removeKey), true, "a session the account holds says so");
    assert.equal(one.store.savedId(removeKey), account.rows[0].id, "and gives its id, for the reminder");
    account.setOffline(true);
    one.log("edited offline");
    assert.equal(one.remove(), true);
    assert.equal(one.shows(), 0, "a removed session leaves the history at once, offline");
    assert.equal(one.store.getState().pending, 0, "a removal is not a workout still to save");
    assert.equal(one.store.getState().removing, 1, "it is counted as a removal still to send");
    await settle(one.store);
    assert.equal(live(account).length, 1, "nothing reaches the account while offline");
    await one.open();
    assert.equal(one.store.getState().removing, 1, "the waiting removal survives a reload");
    account.setOffline(false);
    await one.store.retry(); await settle(one.store);
    assert.equal(account.rows.length, 1, "the account keeps the row");
    assert.ok(account.rows[0].deleted_at, "marked as removed");
    assert.equal(account.rows[0].payload.session.overall, "edited offline", "with the last edit in it");
    assert.equal(one.shows(), 0, "and the history does not show it");
    assert.deepEqual(one.queue(), {}, "nothing is left waiting");
    assert.equal(one.store.getState().removing, 0);
  }
  {
    const account = fakeClient(), one = phone(account);
    await one.open();
    account.setOffline(true);
    one.log("never sent");
    assert.equal(one.store.isSaved(removeKey), false, "a session that never synced says so");
    assert.equal(one.store.savedId(removeKey), "", "and has no id to remind about");
    one.remove();
    assert.ok(!one.storage.getItem(QUEUE_KEY).includes("never sent"), "nothing of it is kept on the phone");
    account.setOffline(false);
    await one.store.retry(); await settle(one.store);
    assert.equal(account.rows.length, 0, "a session that never synced is gone for good");
    assert.deepEqual(one.queue(), {});
  }
  {
    /* The account stored it but the reply was lost: this phone believes it never synced. */
    const account = fakeClient(), one = phone(account);
    await one.open();
    account.setOffline(true); one.log("stored, reply lost"); await one.store.refresh();
    account.rows.push(serverRow({ id: one.queue()[removeKey].id, program_id: programId,
      session_date: "2026-08-20", day: "Day 1 - Test", week: 1, schema_version: "tp-session-3",
      program_version: 1, payload: payload("stored, reply lost", "2026-08-20") }));
    one.remove(); account.setOffline(false);
    await one.store.retry(); await settle(one.store);
    assert.equal(live(account).length, 0, "a row the phone did not know about is still marked as removed");
  }
  {
    const account = fakeClient(), one = phone(account);
    await one.open();
    one.log("wrong day"); await one.store.refresh();
    account.setOffline(true);
    one.remove(); one.log("the real one");
    account.setOffline(false);
    await one.store.retry(); await settle(one.store);
    assert.equal(live(account).length, 1, "a new session on the same date and day is its own row");
    assert.equal(live(account)[0].payload.session.overall, "the real one");
    assert.equal(live(account)[0].conflict_of, null, "and not a conflict with the one removed before it");
    assert.equal(account.rows.find(row => row.deleted_at).payload.session.overall, "wrong day");
  }
  {
    const account = fakeClient(), one = phone(account);
    await one.open();
    one.log("first save"); await one.store.refresh();
    account.holdNextUpdate();
    one.log("edit on its way");
    const sending = one.store.refresh();
    await new Promise(resolve => setImmediate(resolve));
    one.remove(); one.log("started again");
    account.releaseUpdate();
    await sending; await settle(one.store);
    assert.deepEqual(live(account).map(row => row.payload.session.overall), ["started again"],
      "removing mid-upload neither revives the old session nor ties the new one to its row");
    assert.ok(account.rows.some(row => row.deleted_at), "the old row is marked as removed");
  }
  {
    /* The same race, when the update in flight was going to be refused as stale. */
    const account = fakeClient(), one = phone(account);
    await one.open();
    one.log("first save"); await one.store.refresh();
    account.rows[0].revision++; account.rows[0].payload = payload("edited elsewhere", "2026-08-20");
    account.holdNextUpdate();
    one.log("stale edit");
    const sending = one.store.refresh();
    await new Promise(resolve => setImmediate(resolve));
    one.remove(); one.log("started again");
    account.releaseUpdate();
    await sending; await settle(one.store);
    assert.deepEqual(live(account).map(row => [row.payload.session.overall, row.conflict_of]),
      [["started again", null]], "the new session waits for the removal and is not filed as a conflict");
  }
  {
    const account = fakeClient(), one = phone(account), full = one.storage.setItem;
    await one.open();
    one.log("kept"); await one.store.refresh();
    one.storage.setItem = () => { throw new Error("full"); };
    assert.equal(one.remove(), false, "a removal that cannot be stored is refused");
    one.storage.setItem = full;
    await settle(one.store);
    assert.equal(live(account).length, 1, "and removes nothing");
    assert.equal(one.shows(), 1);
  }

  {
    const account = fakeClient(), one = phone(account);
    await one.open();
    one.log("nothing left to send"); await one.store.refresh();
    account.setOffline(true); one.remove(); await one.open();
    account.setOffline(false); await one.store.retry(); await settle(one.store);
    assert.equal(live(account).length, 0, "a removal with no edits to carry survives a reload too");
    assert.equal(account.rows[0].payload.session.overall, "nothing left to send");
  }

  const twoPhones = async () => {
    const account = fakeClient(), one = phone(account), two = phone(account);
    await one.open(); await two.open();
    one.log("same session"); await one.store.refresh();
    two.log("same session"); await two.store.refresh();
    assert.equal(account.rows.length, 1, "both phones hold the same account row");
    return { account, one, two };
  };
  {
    const { account, one, two } = await twoPhones();
    one.remove(); await settle(one.store);
    await settle(two.store); await two.open(); await settle(two.store);
    assert.equal(live(account).length, 0, "an unchanged copy on a second phone does not bring it back");
    assert.equal(account.rows.length, 1, "nor add a copy");
    assert.deepEqual(two.dropped, [removeKey], "the second phone lets go of its copy");
    assert.equal(two.shows(), 0);
  }
  {
    const { account, one, two } = await twoPhones();
    account.setOffline(true); two.log("edited on the second phone");
    account.setOffline(false);
    one.remove(); await settle(one.store);
    await two.store.retry(); await settle(two.store); await two.open(); await settle(two.store);
    assert.equal(live(account).length, 0, "an edited copy on a second phone does not bring it back either");
    assert.ok(!two.holds(), "it leaves the second phone");
    assert.ok(account.rows.some(row => row.deleted_at &&
      row.payload.session.overall === "edited on the second phone"), "the unsent edits are in a hidden copy");
    assert.ok(account.rows.some(row => row.deleted_at && row.payload.session.overall === "same session"),
      "beside the one that was removed");
    assert.deepEqual(two.queue(), {});
  }
  {
    /* Still logging on the second phone: its next save is enough, with no refresh. */
    const { account, one, two } = await twoPhones();
    one.remove(); await settle(one.store);
    two.timers.length = 0;
    two.log("same session");
    await two.timers.pop()();
    await new Promise(done => setTimeout(done, 5));
    assert.ok(!two.holds(), "the second phone's next save finds out");
    assert.equal(live(account).length, 0);
  }
  {
    /* The second phone had already found its edit stale, and lost signal before keeping it apart. */
    const { account, one, two } = await twoPhones();
    one.log("newer on the first phone"); await one.store.refresh();
    account.setFailInserts(true);
    two.log("stale on the second phone"); await two.store.refresh();
    one.remove(); await settle(one.store);
    account.setFailInserts(false);
    await two.store.retry(); await settle(two.store);
    assert.equal(live(account).length, 0, "an edit already set aside does not bring it back");
    assert.ok(!two.holds());
    assert.ok(account.rows.some(row => row.payload.session.overall === "stale on the second phone"),
      "and is kept hidden");
  }
  {
    /* The same, removed on the phone that made the stale edit. */
    const { account, one, two } = await twoPhones();
    one.log("newer on the first phone"); await one.store.refresh();
    account.setFailInserts(true);
    two.log("stale on the second phone"); await two.store.refresh();
    assert.equal(two.store.isSaved(removeKey), true, "the account has a version of this session");
    assert.equal(two.store.savedId(removeKey), "", "but a second version of a session is never reminded about");
    two.remove(); account.setFailInserts(false);
    await two.store.retry(); await settle(two.store);
    assert.deepEqual(live(account).map(row => row.payload.session.overall), ["newer on the first phone"],
      "removing this phone's version leaves the other phone's, which was never on this screen");
    assert.ok(account.rows.some(row => row.deleted_at &&
      row.payload.session.overall === "stale on the second phone"), "and keeps this one hidden");
  }
  {
    /* Not the same session: two phones logged that date separately, and one was removed. */
    const account = fakeClient(), one = phone(account), two = phone(account);
    await one.open(); await two.open();
    one.log("logged on the first phone"); await one.store.refresh();
    account.setFailInserts(true);
    two.log("logged on the second phone"); await two.store.refresh();
    one.remove(); await settle(one.store);
    account.setFailInserts(false);
    await two.store.retry(); await settle(two.store);
    assert.ok(two.holds(), "a session logged separately on another phone is not removed with it");
    assert.deepEqual(live(account).map(row => row.payload.session.overall), ["logged on the second phone"]);
  }
  {
    /* One edit waiting to be sent, and a later one its programme was not loaded for. */
    const { account, one, two } = await twoPhones();
    const resolve = two.programs.resolveSessionProgram;
    two.log("waiting edit");
    two.programs.resolveSessionProgram = () => null;
    await new Promise(done => setTimeout(done, 5));
    two.session().session.overall = "later edit";
    two.session().editedAt = new Date().toISOString();
    one.remove(); await settle(one.store); await settle(two.store);
    assert.ok(two.holds(), "the phone keeps its copy while part of it cannot be sent");
    two.programs.resolveSessionProgram = resolve;
    await settle(two.store);
    assert.ok(!two.holds());
    assert.ok(account.rows.some(row => row.deleted_at && row.payload.session.overall === "later edit"));
    assert.equal(live(account).length, 0);
  }
  {
    /* Edited while its programme was not loaded, so the queue does not know about the edit. */
    const { account, one, two } = await twoPhones();
    const resolve = two.programs.resolveSessionProgram;
    two.programs.resolveSessionProgram = () => null;
    await new Promise(done => setTimeout(done, 5));
    two.session().session.overall = "edited with no programme";
    two.session().editedAt = new Date().toISOString();
    one.remove(); await settle(one.store);
    await settle(two.store);
    assert.ok(two.holds(), "an edit the account cannot take yet keeps the copy on the phone");
    two.programs.resolveSessionProgram = resolve;
    await settle(two.store);
    assert.ok(!two.holds(), "until it can be sent");
    assert.equal(live(account).length, 0);
    assert.ok(account.rows.some(row => row.payload.session.overall === "edited with no programme"));
  }

  console.log("\nwhen everything in the account was trained");
  {
    const client = fakeClient(Array.from({ length: 45 }, (_, i) => serverRow({
      id: `80000000-0000-4000-8000-0000000000${10 + i}`, program_id: i % 2 ? "program-a" : null,
      session_date: `2026-0${1 + Math.floor(i / 15)}-${10 + i % 15}`, day: "Day 1", week: 2,
      schema_version: "tp-session-3", payload: {}, deleted_at: i ? null : "2026-09-01T00:00:00Z" })));
    /* A server that returns fewer rows than it is asked for. */
    const from = client.from.bind(client);
    client.from = table => { const query = from(table), range = query.range.bind(query);
      query.range = (start, end) => range(start, Math.min(end, start + 9)); return query; };
    const auth = fakeAuth(client, "authenticated");
    const store = createSessionStore({ auth, storage: memoryStorage() });
    const found = await store.outline();
    assert.equal(found.length, 44, "every session is read, past the page the history shows, and not a removed one");
    assert.deepEqual(Object.keys(found[0]), ["programId", "date", "week"], "with nothing that was logged in it");
    client.setOffline(true);
    await assert.rejects(() => store.outline(), "and a partial reading is an error, never a short answer");
  }

  console.log("\nall passed\n");
})().catch(error => {
  console.error(error);
  process.exit(1);
});
