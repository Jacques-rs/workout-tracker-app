#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const { createProgramStore, sessionMatches, ACTIVE_KEY, LIBRARY_KEY } = require("../js/program-store.js");

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key)
  };
}

function programme(title, version = 1) {
  return {
    meta: { block: title, athlete: "Test Athlete", weeks: 4, version, schema: "tp-program-2" },
    exercises: []
  };
}

function remoteRow(id, payload, revision = 1) {
  return {
    id,
    title: payload.meta.block,
    schema_version: payload.meta.schema,
    program_version: payload.meta.version,
    payload,
    revision,
    created_at: "2026-08-15T00:00:00.000Z",
    updated_at: `2026-08-15T00:00:0${revision}.000Z`,
    deleted_at: null
  };
}

function fakeClient(seed) {
  const rows = seed.slice();
  let offline = false;

  class Query {
    constructor() { this.operation = "select"; this.value = null; this.filters = []; }
    select() { return this; }
    insert(value) { this.operation = "insert"; this.value = value; return this; }
    update(value) { this.operation = "update"; this.value = value; return this; }
    eq(key, value) { this.filters.push(row => row[key] === value); return this; }
    is(key, value) { this.filters.push(row => row[key] === value); return this; }
    order() { return this; }
    matching() { return rows.filter(row => this.filters.every(filter => filter(row))); }
    execute(one) {
      if (offline) return Promise.resolve({ data: null, error: { code: "network_error", message: "Failed to fetch" } });
      if (this.operation === "insert") {
        if (rows.some(row => row.id === this.value.id))
          return Promise.resolve({ data: null, error: { code: "23505", message: "duplicate" } });
        const row = remoteRow(this.value.id, this.value.payload);
        rows.push(row);
        return Promise.resolve({ data: row, error: null });
      }
      if (this.operation === "update") {
        const hit = this.matching()[0] || null;
        if (hit) Object.assign(hit, this.value, { revision: hit.revision + 1 });
        return Promise.resolve({ data: hit ? { id: hit.id } : null, error: null });
      }
      const found = this.matching().filter(row => !row.deleted_at);
      return Promise.resolve({ data: one ? found[0] || null : found, error: null });
    }
    single() { return this.execute(true); }
    maybeSingle() { return this.execute(true); }
    then(resolve, reject) { return this.execute(false).then(resolve, reject); }
  }

  return {
    rows,
    setOffline(value) { offline = value; },
    from(table) { assert.equal(table, "programs"); return new Query(); }
  };
}

function fakeAuth(client) {
  let state = { status: "guest", user: null };
  const listeners = new Set();
  return {
    _client: client,
    getState: () => state,
    subscribe(listener) { listeners.add(listener); listener(state); return () => listeners.delete(listener); },
    setStatus(status) { state = { ...state, status }; listeners.forEach(listener => listener(state)); }
  };
}

(async function () {
  const firstId = "10000000-0000-4000-8000-000000000001";
  const importedId = "10000000-0000-4000-8000-000000000002";
  const offlineId = "10000000-0000-4000-8000-000000000003";
  const first = programme("Existing cloud block", 2);
  first.meta.changeNote = "W2 squat held";
  first.meta.startDate = "not a date";
  const client = fakeClient([remoteRow(firstId, first)]);
  const auth = fakeAuth(client);
  const storage = memoryStorage();
  let cached = null;
  const activations = [];
  let clears = 0;
  const ids = [importedId, offlineId];
  const store = createProgramStore({ auth, storage, randomUUID: () => ids.shift() });
  store.init({
    getCachedProgram: () => cached,
    onActivate(program) { cached = program; activations.push(program.meta.block); },
    onClearActive() { cached = null; clears++; }
  });

  console.log("\nprivate programme library reads");
  assert.equal(store.getState().status, "idle", "a guest never opens the private library");
  auth.setStatus("authenticated");
  await store.refresh();
  assert.deepEqual(store.getState().items.map(item => item.title), ["Existing cloud block"]);
  assert.equal(store.getState().items[0].programVersion, 2);
  assert.equal(store.getState().items[0].changeNote, "W2 squat held",
    "a revision's change note reaches the library summary");
  assert.equal(store.getState().items[0].startDate, "",
    "a malformed start date is dropped rather than shown");
  assert.equal(store.getState().items[0].payload, undefined, "the summary still carries no payload");
  assert.deepEqual(store.getActiveIdentity(), null, "no cloud identity is invented before activation");

  console.log("\nimport is local first and then backed up");
  const imported = programme("Imported block", 3);
  const importResult = await store.importProgram(imported);
  assert.deepEqual(importResult, { ok: true, pending: false, id: importedId });
  assert.equal(cached, imported, "the imported payload is active in the device cache");
  assert.equal(client.rows.find(row => row.id === importedId).payload, imported, "the contract payload is stored unchanged");
  assert.deepEqual(JSON.parse(storage.getItem(ACTIVE_KEY)), { id: importedId, revision: 1, pending: false });
  assert.equal(store.getState().items.find(item => item.id === importedId).active, true);
  assert.equal(store.getState().items.find(item => item.id === importedId).current, true);
  assert.deepEqual(store.getActiveIdentity(), { id: importedId, revision: 1, pending: false },
    "session sync can read the stable active programme identity");

  console.log("\nactivation uses a fetched payload without another network write");
  const activated = store.activate(firstId);
  assert.equal(activated.ok, true);
  assert.equal(cached, first);
  assert.deepEqual(activations, ["Imported block", "Existing cloud block"]);
  assert.equal(store.getState().activeId, firstId);

  console.log("\noffline import queues one stable remote identity");
  client.setOffline(true);
  auth.setStatus("offline-owner");
  const queued = programme("Offline block", 1);
  const queuedResult = await store.importProgram(queued);
  assert.deepEqual(queuedResult, { ok: true, pending: true, id: offlineId });
  assert.equal(cached, queued, "offline import still replaces the active device cache immediately");
  assert.equal(store.getState().pending, true);
  assert.equal(client.rows.some(row => row.id === offlineId), false);

  client.setOffline(false);
  auth.setStatus("authenticated");
  await store.refresh();
  assert.equal(client.rows.filter(row => row.id === offlineId).length, 1, "reconnect retries with the same UUID once");
  assert.equal(store.getState().pending, false);
  assert.equal(store.getState().activeId, offlineId);

  console.log("\nthe library is still readable with no signal");
  assert.deepEqual(store.library().map(row => row.id).sort(), [firstId, importedId, offlineId].sort());
  assert.equal(store.library().find(row => row.id === firstId).createdAt, "2026-08-15T00:00:00.000Z");
  const reopened = createProgramStore({ auth, storage });
  assert.equal(reopened.isListed(), false, "a restart has not read the account yet");
  assert.deepEqual(reopened.library().map(row => row.payload.meta.block).sort(), ["Existing cloud block", "Imported block"],
    "but has every programme except the active one, which the phone holds already");
  assert.deepEqual(reopened.getState().items, [], "and what the library screen lists is unchanged");
  auth.canAccessCached = () => false;
  assert.deepEqual(reopened.library(), [], "nothing is shown while the account is hidden");
  delete auth.canAccessCached;
  let used = null;
  reopened.init({ getCachedProgram: () => cached, onActivate(program) { used = program; }, onClearActive() {} });
  auth.setStatus("offline-owner");
  assert.equal(reopened.activate(firstId).ok, true, "one kept on the phone can be used with no signal");
  assert.equal(used.meta.block, "Existing cloud block");
  assert.match((await reopened.remove(firstId)).error.message, /Go online/, "but removing it waits for one, and says so");
  store.activate(offlineId); auth.setStatus("authenticated"); await store.refresh();
  const big = programme("Too big to keep"); big.notes = "x".repeat(700000);
  client.rows.push(remoteRow("10000000-0000-4000-8000-000000000009", big));
  await store.refresh();
  assert.ok(storage.getItem(LIBRARY_KEY).length < 600100, "what is kept is bounded, so it cannot crowd out logged sets");
  assert.equal(store.library().length, 4, "while the account's own list is whole");
  client.rows.pop(); await store.refresh();

  console.log("\nremove is a revision-checked soft delete");
  const removed = await store.remove(offlineId);
  assert.equal(removed.ok, true);
  assert.ok(client.rows.find(row => row.id === offlineId).deleted_at, "the remote row is tombstoned, not hard-deleted");
  assert.equal(cached, null, "removing the active programme clears only the active device payload");
  assert.equal(clears, 1);
  assert.equal(store.getState().items.some(item => item.id === offlineId), false);

  console.log("\nlocal session programme matching");
  const matchable = programme("Matching block", 1);
  matchable.exercises = [{ id: "w1d1e1", week: 1, day: "Day 1" }];
  assert.equal(sessionMatches(matchable, { block: "Matching block", athlete: "Test Athlete",
    week: 1, day: "Day 1", entries: { w1d1e1: {} } }), true,
  "a stored session matches the programme that supplied its exercise ids");
  assert.equal(sessionMatches(matchable, { block: "Matching block", athlete: "Test Athlete",
    week: 1, day: "Day 1", entries: { another: {} } }), false,
  "an exercise-id mismatch blocks unsafe history backfill");

  console.log("\nadding one without using it, and putting one away");
  {
    const made = ["n1", "n2", "n3"], box = memoryStorage(), cloud = fakeClient([remoteRow("r1", programme("In use"))]), who = fakeAuth(cloud);
    let held = programme("In use"), refuse = false;
    box.setItem(ACTIVE_KEY, JSON.stringify({ id: "r1", revision: 1, pending: false }));
    const open = () => { const s = createProgramStore({ auth: who, storage: box, randomUUID: () => made.shift() });
      s.init({ getCachedProgram: () => held, onClearActive() { held = null; },
        onActivate(p) { if (refuse) throw new Error("QuotaExceededError"); held = p; } }); return s; };
    cloud.setOffline(true); who.setStatus("offline-owner");
    let s = open();
    assert.deepEqual(await s.addProgram(programme("Next")), { ok: true, pending: true, id: "n1" });
    assert.equal(held.meta.block, "In use", "the programme in use is left alone");
    s = open();
    assert.deepEqual([s.library().map(r => r.id), s.getState().pending], [["n1"], true], "one added offline survives a restart, and is known to be unsaved");
    assert.equal(s.activate("n1").ok, true, "and can be started before it is saved");
    assert.deepEqual([s.getActiveIdentity().pending, s.library().map(r => r.id)], [true, ["r1"]], "the one it replaces goes to the library, with no signal");
    assert.equal(s.activate("r1", { payload: held = programme("In use"), revision: 1, pending: false }).ok, true);
    assert.deepEqual(s.library().map(r => r.id), ["n1"], "and back again, still unsaved and not lost");
    cloud.setOffline(false); who.setStatus("authenticated"); await s.refresh();
    assert.deepEqual([cloud.rows.map(r => r.id), s.getState().pending], [["r1", "n1"], false], "the account gets it once, under the same id");
    await s.refresh(); assert.equal(cloud.rows.length, 2);
    assert.equal((await s.addProgram(programme("Third"))).pending, false, "online it is saved at once");
    refuse = true;
    assert.equal(s.activate("n1").ok, false, "one that does not fit is refused");
    assert.equal(s.getActiveIdentity().id, "r1", "and the one in use stays marked"); refuse = false;
    const mine = programme("In use", 1); s.activate("r1", { payload: mine, revision: 0, pending: false });
    assert.equal(s.getState().items.find(i => i.id === "r1").current, false, "an older copy put back still has its update waiting");
    s.release();
    assert.deepEqual([s.getActiveIdentity(), s.library().length, cloud.rows.some(r => r.deleted_at)], [null, 3, false], "putting one away deletes nothing");
    cloud.setOffline(true); who.setStatus("offline-owner"); s = open();
    await s.addProgram(programme("Mistake"));
    assert.equal((await s.remove("n3")).ok, true, "one never saved can be removed with no signal");
  }

  {
    console.log("\nan account deleted while its library is being read");
    const box = memoryStorage(), cloud = fakeClient([remoteRow("theirs", programme("Theirs"))]), who = fakeAuth(cloud);
    let owner = "user-one"; const state = who.getState;
    who.getState = () => ({ ...state(), owner: owner && { userId: owner } }); who.canAccessCached = () => !!owner;
    const s = createProgramStore({ auth: who, storage: box }); s.init({ getCachedProgram: () => null });
    who.setStatus("authenticated"); await s.refresh(); assert.equal(s.library().length, 1);
    const late = s.refresh(); box.removeItem(LIBRARY_KEY); owner = ""; who.setStatus("guest"); await late;
    assert.deepEqual([box.getItem(LIBRARY_KEY), s.library()], [null, []], "the late answer is not kept");
    owner = "user-one"; who.setStatus("authenticated"); await s.refresh();
    const swap = s.refresh(); box.removeItem(LIBRARY_KEY); cloud.rows.length = 0; cloud.rows.push(remoteRow("mine", programme("Mine"))); owner = "user-two"; await swap;
    assert.deepEqual(s.library().map(r => r.id), ["mine"], "and the next person gets their own");
  }

  {
    console.log("\nan account deleted while an added programme is being saved");
    const box = memoryStorage(), cloud = fakeClient([]), who = fakeAuth(cloud);
    let owner = { userId: "user-one" }, ids = 0; const state = who.getState, set = who.setStatus;
    who.getState = () => ({ ...state(), owner }); who.canAccessCached = () => !!owner;
    const s = createProgramStore({ auth: { ...who, subscribe: l => who.subscribe(v => l({ ...v, owner })) }, storage: box, randomUUID: () => "p" + ++ids });
    s.init({ getCachedProgram: () => null });
    who.setStatus("offline-owner"); await s.addProgram(programme("One")); await s.addProgram(programme("Two"));
    assert.equal(s.library().length, 2);
    who.setStatus("authenticated"); const late = s.refresh();
    box.removeItem(LIBRARY_KEY); owner = null; set("guest"); await late;
    assert.equal(box.getItem(LIBRARY_KEY), null, "nothing is put back on the phone");
    assert.ok(cloud.rows.length < 2, "and the rest are not sent");
    cloud.rows.length = 0; owner = { userId: "user-two" }; set("authenticated"); await s.refresh();
    assert.deepEqual([s.library(), cloud.rows], [[], []], "nor saved to the next person's account");
  }

  console.log("\nall passed\n");
})().catch(error => {
  console.error(error);
  process.exit(1);
});
