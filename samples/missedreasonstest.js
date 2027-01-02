#!/usr/bin/env node
/*
 * missedreasonstest.js — why a week's sessions were missed, one answer per programme and week.
 *
 *   node samples/missedreasonstest.js
 */
"use strict";
const assert = require("node:assert/strict");
const { createReasonStore, mergeAnswer, answerOf, LOCAL_KEY } = require("../js/missed-reasons.js");

const T1 = "2026-10-12T08:00:00.000Z", T2 = "2026-10-13T08:00:00.000Z", T3 = "2026-10-14T08:00:00.000Z";

/* ---------- merging ---------- */
{
  const ill = { reason: "Ill", at: T1 }, skip = { reason: "", at: "2026-10-13T08:00:00+00:00" };
  assert.equal(mergeAnswer(ill, skip).reason, "", "the later change wins, even a skip");
  assert.equal(mergeAnswer(skip, ill).reason, "", "in either order");
  assert.equal(mergeAnswer({ reason: "", at: T1 }, ill).reason, "Ill", "on a tie a reason beats a skip");
  assert.equal(mergeAnswer(ill, { reason: "", at: T1 }).reason, "Ill", "in either order");
  assert.equal(mergeAnswer(ill, { reason: "Away", at: T1 }).reason, "Away", "then the account's");
  assert.deepEqual(answerOf({ reason: null, at: "soon" }), { reason: "", at: "1970-01-01T00:00:00.000Z" },
    "a stamp nobody can read never beats a real one");
  const long = answerOf({ reason: "x".repeat(499) + "🤕🤕", at: T1 }).reason;
  assert.equal(long, "x".repeat(499) + "🤕", "a long reason is cut between characters, never through one");
}

/* ---------- the store ---------- */
function account(options) {
  const table = { rows: new Map(), programmes: new Set(["id-a", "id-b"]), now: null, offline: false,
    missing: false, calls: [], onPull: null, onInsert: null, ...options };
  const guard = () => table.offline ? { error: { message: "Failed to fetch" } }
    : table.missing ? { error: { code: "PGRST205", message: "Could not find the table" } } : null;
  const at = r => r.program_id + "#" + r.week;
  /* As the database does it: no later than its own clock. */
  const clamp = row => { if (table.now && Date.parse(row.changed_at) > Date.parse(table.now)) row.changed_at = table.now; return row; };
  const fire = name => { if (table[name]) { const run = table[name]; table[name] = null; run(); } };
  table.client = { from(name) {
    assert.equal(name, "missed_reasons");
    return {
      async select() {
        table.calls.push("pull");
        if (guard()) return guard();
        const data = [...table.rows.values()].map(r => ({ ...r }));
        fire("onPull");
        return { data, error: null };
      },
      insert: rows => ({ select: async () => {
        table.calls.push("insert " + rows.length);
        if (guard()) return guard();
        fire("onInsert");
        if (rows.some(r => !table.programmes.has(r.program_id))) return { error: { code: "23503", message: "no programme" } };
        if (rows.some(r => table.rows.has(at(r)))) return { error: { code: "23505", message: "duplicate" } };
        rows.forEach(r => {
          assert.ok(!("owner_id" in r), "the account fills in the owner");
          table.rows.set(at(r), clamp({ ...r }));
        });
        return { data: rows.map(r => ({ ...table.rows.get(at(r)) })), error: null };
      } }),
      update(change) {
        const filters = {};
        const query = {
          eq(column, value) { filters[column] = value; return query; },
          lte(column, value) {
            assert.equal(column, "changed_at");
            return { select: async () => {
              table.calls.push("update");
              if (guard()) return guard();
              const row = table.rows.get(at(filters));
              const hit = row && Date.parse(row.changed_at) <= Date.parse(value);
              if (hit) clamp(Object.assign(row, change));
              return { data: hit ? [{ ...row }] : [], error: null };
            } };
          }
        };
        return query;
      }
    };
  } };
  table.reason = (id, week) => (table.rows.get(id + "#" + week) || {}).reason;
  return table;
}
const LIBRARY = [{ id: "id-a", key: "a" }, { id: "id-b", key: "b" }];
function phone(table, programmes, status) {
  const cells = new Map(), auth = { status: status || "authenticated", owner: { userId: "user-one" } };
  const storage = { getItem: k => cells.has(k) ? cells.get(k) : null, setItem: (k, v) => {
    if (storage.full) throw new Error("QuotaExceededError"); cells.set(k, String(v)); } };
  const made = { cells, auth, storage, merged: 0 };
  made.store = createReasonStore({ storage, auth: { getState: () => auth, _client: table.client,
    canAccessCached: () => ["authenticated", "offline-owner"].includes(auth.status) } });
  made.store.init({ programmes: () => programmes || LIBRARY, onMerged: () => { made.merged++; } });
  return made;
}
const settled = () => new Promise(resolve => setTimeout(resolve, 5));

(async () => {
  {
    const table = account(), one = phone(table), two = phone(table);
    assert.equal(one.store.get("a", 2), null, "a week nobody answered is asked about");
    assert.equal(one.store.put("a", 2, " Ill or hurt ", T1), true);
    assert.deepEqual(one.store.get("a", 2), { reason: "Ill or hurt", at: T1 }, "an answer is on the phone at once");
    assert.deepEqual([one.store.get("a", "2").reason, one.store.get("a", 1), one.store.get("b", 2)], ["Ill or hurt", null, null],
      "for that programme and week only");
    one.store.put("a", 3, "", T1);
    assert.deepEqual(one.store.get("a", 3), { reason: "", at: T1 }, "a skip is kept as an answer without a reason");
    await settled();
    assert.equal(table.rows.size, 2, "both reach the account without being asked to");

    await two.store.sync();
    assert.deepEqual([two.store.get("a", 2).reason, two.store.get("a", 3).reason], ["Ill or hurt", ""],
      "so another phone asks about neither, the skipped one included");
    assert.equal(two.merged, 1, "and is told once");
    const quiet = table.calls.length;
    await one.store.sync(); await two.store.sync();
    assert.deepEqual(table.calls.slice(quiet), ["pull", "pull"], "with nothing new, nothing is written");

    /* Changed on both, the later one offline. */
    one.auth.status = "offline-owner";
    one.store.put("a", 2, "Travelling", T3); await settled();
    two.store.put("a", 2, "", T2); two.store.put("a", 4, "Busy", T2); await settled();
    assert.equal(table.reason("id-a", 2), "");
    one.auth.status = "authenticated";
    await one.store.sync(); await two.store.sync();
    assert.deepEqual([one, two].map(p => [p.store.get("a", 2).reason, p.store.get("a", 4).reason]),
      [["Travelling", "Busy"], ["Travelling", "Busy"]], "each week ends as its later change, on both phones");
  }
  {
    /* Both answered the same week before either synced. */
    const table = account(), one = phone(table), two = phone(table);
    one.store.put("a", 1, "Ill", T1); two.store.put("a", 1, "", T2);
    table.onInsert = () => table.rows.set("id-a#1", { program_id: "id-a", week: 1, reason: "Ill", changed_at: T1 });
    await two.store.sync(); await one.store.sync();
    assert.deepEqual([table.reason("id-a", 1), one.store.get("a", 1).reason, two.store.get("a", 1).reason], ["", "", ""],
      "one that loses the race to the account is merged, not an error");
    assert.equal(two.store.getState().status, "ready");
  }
  {
    const table = account({ offline: true }), one = phone(table);
    one.store.put("a", 1, "Ill", T1);
    await one.store.sync();
    assert.deepEqual([one.store.getState().status, one.store.getState().pending, one.store.get("a", 1).reason], ["offline", true, "Ill"],
      "with no signal the answer is kept");
    table.offline = false;
    /* A tap while the account is being read. */
    table.onPull = () => one.store.put("a", 2, "Busy", T2);
    await one.store.sync();
    assert.deepEqual([table.reason("id-a", 1), table.reason("id-a", 2), one.store.getState().pending], ["Ill", "Busy", false],
      "and sent later, with a tap made during the sync");
  }
  {
    const table = account(), one = phone(table, LIBRARY, "guest");
    one.auth.owner = null;
    one.store.put("a", 1, "", T1);
    await one.store.sync();
    assert.deepEqual([one.store.get("a", 1).reason, table.calls], ["", []], "signed out, it is kept and nothing reaches the network");
    one.auth.status = "conflict";
    one.store.put("a", 2, "Ill", T1); await one.store.sync();
    assert.deepEqual(table.calls, [], "nor while another person's account is being refused");
  }
  {
    /* One programme the account does not have yet, first in the list. */
    const list = [{ id: "id-new", key: "new" }, ...LIBRARY], table = account(), one = phone(table, list);
    one.store.put("new", 1, "Ill", T1); one.store.put("a", 1, "Busy", T1); one.store.put("file-only", 1, "", T1);
    await one.store.sync(); await settled();
    assert.deepEqual([table.reason("id-a", 1), table.reason("id-new", 1)], ["Busy", undefined], "holds back no other programme");
    assert.deepEqual([one.store.getState().status, one.store.getState().error, one.store.getState().pending], ["ready", null, true]);
    table.programmes.add("id-new");
    await one.store.sync();
    assert.deepEqual([table.reason("id-new", 1), one.store.getState().pending], ["Ill", false], "and is sent once it is there");
    assert.equal(one.store.get("file-only", 1).reason, "", "one in no account stays on the phone");
  }
  {
    const table = account({ missing: true }), one = phone(table);
    one.store.put("a", 1, "Ill", T1);
    await one.store.sync();
    assert.deepEqual([one.store.getState().status, one.store.getState().error], ["unavailable", null],
      "an account without the table is not an error");
    table.missing = false;
    await one.store.sync();
    assert.equal(table.reason("id-a", 1), "Ill", "and is sent once the table is there");
  }
  for (const next of ["", "user-two"]) {
    /* The account is deleted from the phone while it is being read. */
    const table = account(), one = phone(table);
    one.store.put("a", 1, "Ill", T1); await one.store.sync(); await settled();
    const merged = one.merged, leave = () => {
      one.cells.clear(); table.rows.clear();
      one.auth.owner = next ? { userId: next } : null; one.auth.status = next ? "authenticated" : "guest";
    };
    table.onPull = leave;
    await one.store.sync();
    assert.deepEqual([one.store.get("a", 1), one.cells.size, one.merged - merged, table.rows.size], [null, 0, 0, 0],
      "one person's answers are not written back, shown or sent for the next");
  }
  {
    /* And while its answers are being sent. */
    const table = account(), one = phone(table);
    one.auth.status = "offline-owner";
    one.store.put("a", 1, "Ill", T1); one.store.put("b", 1, "Hurt", T1);
    one.auth.status = "authenticated"; table.now = T1;
    table.onInsert = () => { one.cells.clear(); one.auth.owner = { userId: "user-two" }; };
    await one.store.sync();
    assert.deepEqual([one.cells.size, table.reason("id-b", 1)], [0, undefined], "nor is what was still waiting");
  }
  {
    const table = account({ now: T2 }), fast = phone(table), other = phone(table);
    fast.store.put("a", 1, "Ill", "2026-10-20T08:00:00Z"); await fast.store.sync(); await settled();
    assert.equal(fast.store.get("a", 1).at, T2, "the phone takes the account's time for it");
    await other.store.sync();
    table.now = T3;
    other.store.put("a", 1, "", T3); await other.store.sync(); await fast.store.sync();
    assert.deepEqual([fast, other].map(p => p.store.get("a", 1).reason), ["", ""],
      "so a clock that runs ahead does not undo what another phone does next");
  }
  {
    /* One file imported twice is one programme with two rows. */
    const table = account(), one = phone(table, [{ id: "id-a", key: "a" }, { id: "id-b", key: "a" }]);
    table.rows.set("id-b#1", { program_id: "id-b", week: 1, reason: "Ill", changed_at: T1 });
    await one.store.sync();
    assert.equal(one.store.get("a", 1).reason, "Ill", "an answer under either row counts");
  }
  {
    const table = account(), one = phone(table, LIBRARY, "guest");
    one.store.put("a", 1, "Ill", T1); one.store.put("b", 1, "Busy", T1);
    one.store.forget("a");
    assert.deepEqual([one.store.get("a", 1), one.store.get("b", 1).reason], [null, "Busy"], "a removed programme takes only its own answers");
    assert.deepEqual([one.store.put("", 1, "x"), one.store.put("a", 0, "x"), one.store.put("a", 1.5, "x")], [false, false, false],
      "an answer the account would refuse is never stored");
    one.storage.full = true;
    assert.equal(one.store.put("a", 1, "x"), false, "a full phone is reported, not thrown");
    one.storage.full = false;
    for (const junk of ["{", "[]", "null", '{"answers":7}', '{"answers":{"a":{"0":{"reason":"x"},"1":"x","two":{}}}}']) {
      one.cells.set(LOCAL_KEY, junk);
      assert.equal(one.store.get("a", 1), null, "hand-edited storage is never trusted");
    }
  }
  console.log("Missed-session reason tests passed.");
})().catch(error => { console.error(error); process.exit(1); });
