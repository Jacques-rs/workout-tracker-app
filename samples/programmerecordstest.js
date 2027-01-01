#!/usr/bin/env node
/*
 * programmerecordstest.js — when each programme started and ended.
 *
 *   node samples/programmerecordstest.js
 *
 * arrange() puts every programme in Now, Next or Past; the store keeps the records on the phone
 * and brings two phones to the same answer. What the app feeds them is covered by apptest.js.
 */
"use strict";
const assert = require("node:assert/strict");
const { createRecordStore, arrange, mergeRecord, recordOf, addDays, LOCAL_KEY, SORTED } =
  require("../js/programme-records.js");

const TODAY = "2026-10-14";   /* a Wednesday; its Monday is the 12th */
const item = (key, more) => ({ key, weeks: 4, inOrder: false, onPhone: false, active: false, start: "",
  trained: false, trainedHere: false, sure: true, lastLogged: "", unfinished: false, planned: "", createdAt: "", ...more });
const archived = (key, start, more) => item(key, { onPhone: true, start, trained: true, trainedHere: true, ...more });
const active = (key, start, more) => archived(key, start, { active: true, ...more });
const keys = list => list.map(p => p.key);
const first = (items, sorted) => arrange(items, {}, TODAY, !!sorted);
const stored = places => Object.fromEntries(places.keep.map(k => [k.key, recordOf(k.record)]));
const find = (places, key) => [places.now, ...places.next, ...places.past].find(p => p && p.key === key);

/* ---------- the one-time sort ---------- */
{
  const p = first([archived("a", "2026-06-01"), archived("b", "2026-09-07", { weeks: 8 }), active("c", "2026-10-05")]);
  assert.equal(p.now.key, "c", "the one in use is Now");
  assert.deepEqual([p.now.startDate, p.now.endDate, p.now.plannedEnd, p.now.status],
    ["2026-10-05", "", "2026-11-01", "running"]);
  assert.deepEqual(keys(p.past), ["b", "a"], "earlier ones are Past, newest first");
  assert.deepEqual([find(p, "a").endDate, find(p, "a").status], ["2026-06-28", "ended"], "ending on the planned end");
  assert.deepEqual([find(p, "b").endDate, find(p, "b").plannedEnd, find(p, "b").status],
    ["2026-10-04", "2026-11-01", "stopped"], "or the day before the next one started, if that came first");
}
{
  const p = first([active("now", "2026-10-05", { createdAt: "2026-10-01T09:00:00Z" }),
    item("after", { planned: "2026-11-02", createdAt: "2026-09-01T09:00:00Z" }),
    item("before", { planned: "2026-08-03", createdAt: "2026-10-09T09:00:00Z" }),
    item("same-week", { planned: "2026-10-05" }),
    item("newer", { createdAt: "2026-10-09T09:00:00Z" }),
    item("older", { createdAt: "2026-09-09T09:00:00Z" })]);
  assert.deepEqual(keys(p.next), ["after", "newer"],
    "never trained: Next if planned for after the current one started, or undated and newer; undated last");
  assert.deepEqual([p.next[0].startDate, p.next[0].status], ["2026-11-02", "waiting"]);
  assert.deepEqual(keys(p.past).sort(), ["before", "older", "same-week"], "otherwise Past");
  assert.ok(p.past.every(x => x.status === "never-started" && !x.startDate && !x.endDate && !x.plannedEnd),
    "shown as never started, with no dates of its own");
  const again = arrange([item("before", { planned: "2026-08-03" }), item("brand-new", { planned: "2026-08-03" })],
    stored(p), TODAY, true);
  assert.deepEqual([keys(again.past), keys(again.next)], [["before"], ["brand-new"]],
    "sorted once: what arrives afterwards is new, whatever its date");
}
{
  const later = first([archived("a", "2026-09-28"), active("b", "2026-10-26")]);
  assert.deepEqual([later.now.key, keys(later.next), later.now.endDate], ["a", ["b"], ""],
    "a picked future date leaves the one being trained in Now");
  const gap = first([archived("a", "2026-06-01"), active("b", "2026-10-19")]);
  assert.deepEqual([gap.now, keys(gap.next), keys(gap.past)], [null, ["b"], ["a"]],
    "in a gap nothing is running, and the next one waits for its date");
  const arrived = arrange([archived("a", "2026-09-28"), active("b", "2026-10-26")], stored(later), "2026-10-26", true);
  assert.deepEqual([arrived.now.key, arrived.past[0].endDate], ["b", "2026-10-25"],
    "and it starts by itself on the date that was picked");
  const over = first([active("a", "2026-06-01")]);
  assert.deepEqual([over.now.key, over.now.endDate], ["a", ""], "one in use past its last week stays in Now");
}
{
  const removed = first([archived("a", "2026-10-05", { lastLogged: "2026-10-08" })]);
  assert.deepEqual([removed.now, removed.past[0].endDate, removed.past[0].status], [null, "2026-10-08", "stopped"],
    "one removed part way ended with its last session, never on a day still to come");
  const order = first([archived("a", "2026-06-01", { inOrder: true, lastLogged: "2026-08-20", unfinished: true }),
    active("b", "2026-10-05", { inOrder: true })]);
  assert.deepEqual([order.past[0].endDate, order.past[0].plannedEnd, order.past[0].status], ["2026-10-04", "", "stopped"],
    "one that runs in order has no planned end, so it runs up to the next");
  const elsewhere = first([item("a", { trained: true, start: "2026-09-28" })]);
  assert.equal(elsewhere.now.key, "a", "a new phone sees the one being trained on another");
  const old = first([item("a", { trained: true, start: "2026-06-01" })]);
  assert.deepEqual([old.now, old.past[0].endDate], [null, "2026-06-28"], "but not one that is long over");
}
{
  const replaced = arrange([active("a", "2026-10-12"), item("wrong", { onPhone: true, start: "2026-10-05", createdAt: "2026-10-05T09:00:00Z" })],
    { a: { startDate: "2026-10-12", at: "2026-10-12T09:00:00Z" }, wrong: { startDate: "2026-10-05", at: "2026-10-05T09:00:00Z" } }, TODAY, true);
  assert.equal(find(replaced, "wrong").status, "never-started", "one replaced before it was trained never started");
  const unsure = arrange([active("a", "2026-10-12"), item("b", { sure: false })],
    { a: { startDate: "2026-10-12", at: "2026-10-12T09:00:00Z" }, b: { startDate: "2026-10-05", at: "2026-10-05T09:00:00Z" } }, TODAY, true);
  assert.equal(find(unsure, "b").status, "stopped", "unless this phone cannot tell");
  const found = arrange([active("a", "2026-10-12"), item("b", { trained: true, start: "2026-09-07" })],
    { a: { startDate: "2026-10-12", at: "2026-10-12T09:00:00Z" }, b: { endDate: "2026-10-01", at: SORTED.guessed } }, TODAY, true);
  assert.deepEqual([find(found, "b").status, find(found, "b").startDate], ["ended", "2026-09-07"],
    "and a session that turns up later puts a never-started one right");
  const reason = arrange([active("a", "2026-10-12")],
    { a: { startDate: "2026-09-07", endDate: "2026-10-04", stopReason: "Moved house", at: "2026-10-04T09:00:00Z" } }, TODAY, true);
  assert.deepEqual([reason.now, reason.past[0].stopReason, reason.past[0].status], [null, "Moved house", "stopped"],
    "a recorded end and its reason stand, even for the programme on the phone");
}

/* ---------- what can be taken back ---------- */
{
  const T1 = "2026-09-07T09:00:00.000Z", T2 = "2026-10-12T09:00:00.000Z", MON = "2026-10-12";
  const pair = (a, b, more) => arrange([archived("a", "2026-09-28"), active("b", MON, { trained: false, trainedHere: false, ...more })], { a, b }, TODAY, true);
  const a = { startDate: "2026-09-28", at: T1 }, b = { startDate: MON, at: T2 };
  const p = pair(a, b);
  assert.deepEqual([p.undo, p.past[0].endDate], [{ start: "b", replaced: "a", end: "" }, "2026-10-11"], "a start with nothing logged, and what it ended");
  assert.equal(stored(p).a.at, recordOf(b).at, "the end carries the start's stamp, so another phone can pair them");
  assert.deepEqual(pair(stored(p).a, b).undo, p.undo, "which still holds once it is stored");
  assert.equal(pair(a, b, { trained: true }).undo.start, "", "a logged session ends it");
  assert.equal(pair(a, { ...b, at: SORTED.onPhone }).undo.start, "", "what the sort worked out was no tap");
  const byHand = { startDate: "2026-09-28", endDate: "2026-10-09", at: T1 };
  assert.equal(pair(byHand, b).undo.replaced, "", "one already stopped by hand is not reopened with it");
  const trimmed = pair({ ...byHand, endDate: "2026-10-13" }, b);
  assert.deepEqual([trimmed.past[0].endDate, trimmed.undo.replaced], ["2026-10-11", ""], "nor one the start only cut shorter");
  const end = e => arrange([active("a", "2026-09-28")], { a: { ...a, endDate: e, at: T2 } }, TODAY, true);
  assert.deepEqual([end("2026-10-12").undo.end, end("2026-10-12").now], ["a", null], "a stop, until another starts");
  assert.deepEqual([end("2026-10-20").now.status, end("2026-10-20").now.endDate, end("2026-10-20").undo.end], ["running", "2026-10-20", ""],
    "an end still to come leaves it in Now until that day is over");
  assert.equal(end(TODAY).now, null, "and one of today is over");
  const early = done => arrange([active("a", "2026-09-21", { complete: done })], { a: { startDate: "2026-09-21", endDate: "2026-10-13", at: T2 } }, TODAY, true).past[0].status;
  assert.deepEqual([early(false), early(true)], ["stopped", "ended"], "finished a few days early with every session done is not stopped early");
}

/* Any mix of programmes: one place each, one Now, no shared dates, and nothing left to settle. */
{
  let seed = 7;
  const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  for (let round = 0; round < 4000; round++) {
    const activeAt = rnd(7), records = {}, sorted = !!rnd(2);
    const items = Array.from({ length: 1 + rnd(6) }, (_, i) => {
      const onPhone = !!rnd(2) || i === activeAt, trained = (onPhone && i !== activeAt) || !!rnd(2);
      const start = onPhone || trained ? addDays("2026-08-03", 7 * rnd(16)) : "";
      if (!rnd(3)) records["p" + i] = recordOf({ startDate: rnd(4) ? addDays("2026-08-03", 7 * rnd(16)) : "",
        endDate: rnd(2) ? addDays("2026-08-03", rnd(72)) : "", at: new Date(Date.UTC(2026, 9, 1 + rnd(12))).toISOString() });
      return item("p" + i, { onPhone, active: i === activeAt, start, trained, trainedHere: trained && onPhone,
        weeks: 1 + rnd(6), inOrder: !rnd(4), sure: !!rnd(4), unfinished: !!rnd(2),
        lastLogged: trained ? addDays(start, rnd(20)) : "",
        planned: rnd(2) ? addDays("2026-08-03", 7 * rnd(16)) : "", createdAt: `2026-0${7 + rnd(3)}-1${rnd(9)}T09:00:00Z` });
    });
    const before = JSON.stringify([items, records]);
    const p = arrange(items, records, TODAY, sorted), all = [p.now, ...p.next, ...p.past].filter(Boolean);
    const at = `round ${round}: ${before}`;
    assert.equal(JSON.stringify([items, records]), before, "nothing it was given is changed");
    assert.deepEqual(keys(all).sort(), keys(items).sort(), "each programme is in exactly one place · " + at);
    const spans = [p.now, ...p.past].filter(x => x && x.startDate).map(x => [x.startDate, x.endDate || TODAY]).sort();
    spans.forEach(([from, to], i) => {
      assert.ok(from <= to, "a programme ends after it starts · " + at);
      if (i) assert.ok(spans[i - 1][1] < from, "no two share a date · " + at);
    });
    const next = arrange(items, { ...records, ...stored(p) }, TODAY, true);
    assert.deepEqual([next.now, next.next, next.past], [p.now, p.next, p.past], "storing it changes nothing · " + at);
    assert.deepEqual(next.keep, [], "and leaves nothing more to store · " + at);
  }
}

/* ---------- merging ---------- */
{
  const tap = { startDate: "2026-10-05", at: "2026-10-05T08:00:00.000Z" };
  const undo = { startDate: "", at: "2026-10-06T08:00:00+00:00" };
  assert.equal(mergeRecord(tap, undo).startDate, "", "the later change wins whole, even when it says less");
  assert.equal(mergeRecord(undo, tap).startDate, "", "in either order");
  const sort = (startDate, at) => recordOf({ startDate, at });
  assert.equal(mergeRecord(sort("2026-09-07", SORTED.onPhone), sort("2026-09-14", SORTED.trainedHere)).startDate, "2026-09-14",
    "between two sorted phones, the one it was trained on is believed");
  const ended = recordOf({ startDate: "2026-09-07", endDate: "2026-10-04", at: SORTED.onPhone });
  assert.equal(mergeRecord(ended, sort("2026-09-07", SORTED.onPhone)).endDate, "2026-10-04", "on a tie, the one that says more");
  assert.deepEqual(recordOf({ startDate: "2026-02-31", endDate: 7, stopReason: "x", at: "soon" }),
    { startDate: "", endDate: "", stopReason: "", at: SORTED.guessed }, "hand-edited storage is never trusted");
}

/* ---------- the store ---------- */
function account(options) {
  const table = { rows: new Map(), now: null, offline: false, missing: false, calls: [], onPull: null, ...options };
  const guard = () => table.offline ? { error: { message: "Failed to fetch" } }
    : table.missing ? { error: { code: "PGRST205", message: "Could not find the table" } } : null;
  /* As the database does it: no later than its own clock. */
  const clamp = row => { if (table.now && Date.parse(row.changed_at) > Date.parse(table.now)) row.changed_at = table.now; return row; };
  table.client = { from(name) {
    assert.equal(name, "programme_records");
    return {
      async select() {
        table.calls.push("pull");
        const bad = guard();
        if (bad) return bad;
        const data = [...table.rows.values()].map(r => ({ ...r }));
        if (table.onPull) { const run = table.onPull; table.onPull = null; run(); }
        return { data, error: null };
      },
      insert: rows => ({ select: async () => {
        table.calls.push("insert " + rows.length);
        if (guard()) return guard();
        if (rows.some(r => table.rows.has(r.program_id))) return { error: { code: "23505", message: "duplicate" } };
        rows.forEach(r => {
          assert.ok(!("owner_id" in r), "the account fills in the owner");
          table.rows.set(r.program_id, clamp({ ...r }));
        });
        return { data: rows.map(r => ({ ...table.rows.get(r.program_id) })), error: null };
      } }),
      update(change) {
        const filters = {};
        const query = {
          eq(column, value) { filters[column] = value; return query; },
          lte(column, value) {
            assert.equal(column, "changed_at");
            table.calls.push("update");
            const row = table.rows.get(filters.program_id);
            const hit = row && Date.parse(row.changed_at) <= Date.parse(value);
            if (hit) clamp(Object.assign(row, change));
            return { select: async () => guard() || { data: hit ? [{ ...row }] : [], error: null } };
          }
        };
        return query;
      }
    };
  } };
  return table;
}
function phone(table, programmes) {
  const cells = new Map(), auth = { status: "authenticated" };
  const storage = { getItem: k => cells.has(k) ? cells.get(k) : null, setItem: (k, v) => {
    if (storage.full) throw new Error("QuotaExceededError"); cells.set(k, String(v)); } };
  const store = createRecordStore({ storage, auth: { getState: () => auth, _client: table.client } });
  const made = { store, cells, auth, storage, merged: 0 };
  store.init({ programmes: () => programmes, onMerged: () => { made.merged++; } });
  return made;
}
const settled = () => new Promise(resolve => setTimeout(resolve, 0));
const LIBRARY = [{ id: "id-a", key: "a" }, { id: "id-b", key: "b" }];
const rec = (key, startDate, endDate, at) => ({ key, record: { startDate, endDate, stopReason: "", at } });

(async () => {
  {
    const table = account(), one = phone(table, LIBRARY), two = phone(table, LIBRARY);
    one.store.keep([rec("a", "2026-09-07", "2026-10-04", SORTED.trainedHere)]);
    await one.store.sync();
    assert.equal(table.rows.size, 0, "nothing is sent until the whole account has been sorted");
    one.store.keep([rec("b", "2026-10-05", "", SORTED.trainedHere)], true);
    assert.equal(JSON.parse(one.cells.get(LOCAL_KEY)).records.b.startDate, "2026-10-05", "it is on the phone at once");
    await one.store.sync();
    assert.equal(table.rows.get("id-a").ended_on, "2026-10-04");
    assert.ok(table.calls.includes("insert 2"), "and the sort reaches the account in one piece");

    await two.store.sync();
    assert.deepEqual(two.store.read(), one.store.read(), "a second phone agrees, and takes the account as sorted");
    assert.equal(two.merged, 1, "and is told once");

    two.store.put("b", { startDate: "2026-10-12" });
    await two.store.sync();
    await one.store.sync();
    assert.equal(one.store.read().records.b.startDate, "2026-10-12", "a changed start reaches the first phone");

    /* Changed on both, the later one offline. */
    one.auth.status = "offline-owner";
    one.store.put("b", { endDate: "2026-11-01", stopReason: "Travel" }, "2099-01-02T00:00:00Z");
    await settled();
    two.store.put("b", { endDate: "2026-10-30" }, "2099-01-01T00:00:00Z");
    await two.store.sync();
    one.auth.status = "authenticated";
    await one.store.sync(); await two.store.sync();
    assert.deepEqual([one, two].map(p => p.store.read().records.b.stopReason), ["Travel", "Travel"],
      "two changes end as the later one on both phones");
    const quiet = table.calls.length;
    await one.store.sync();
    assert.deepEqual(table.calls.slice(quiet), ["pull"], "and with nothing new, nothing is written");
  }
  for (const next of ["", "user-two"]) {
    /* The account is deleted from the phone while it is being read. */
    const table = account(), one = phone(table, LIBRARY);
    one.auth.owner = { userId: "user-one" };
    one.store.keep([rec("a", "2026-10-05", "", SORTED.onPhone)], true); await one.store.sync();
    const late = one.store.sync();
    one.cells.clear(); one.auth.owner = next ? { userId: next } : null; one.auth.status = next ? "authenticated" : "guest";
    table.rows.clear();
    await late;
    assert.deepEqual([one.store.read().records, one.merged, table.rows.size], [{}, 0, 0], "one person's dates are not written back, shown or sent for the next");
  }
  {
    const table = account({ missing: true }), one = phone(table, LIBRARY);
    one.store.keep([rec("a", "2026-10-05", "", SORTED.onPhone)], true);
    await one.store.sync();
    assert.deepEqual([one.store.getState().status, one.store.getState().error], ["unavailable", null],
      "an account without the table is not an error");
    one.store.put("a", { startDate: "2026-10-12" });
    await settled();
    assert.equal(one.store.read().records.a.startDate, "2026-10-12", "and the phone carries on");
    table.missing = false;
    await one.store.sync();
    assert.equal(table.rows.get("id-a").started_on, "2026-10-12", "once the table is there, everything is sent");
  }
  {
    const table = account(), one = phone(table, LIBRARY); one.auth.status = "conflict";
    one.store.keep([rec("a", "2026-10-05", "", SORTED.onPhone)], true); one.store.put("a", { endDate: "2026-10-06" }); await one.store.sync();
    assert.deepEqual(table.calls, [], "another person's sign-in on this phone asks for and sends nothing");
  }
  {
    const table = account({ offline: true }), one = phone(table, LIBRARY);
    one.store.keep([], true);
    one.store.put("a", { startDate: "2026-10-05" });
    await one.store.sync();
    assert.deepEqual([one.store.getState().status, one.store.getState().pending], ["offline", true]);
    table.offline = false;
    /* A tap while the account is being read. */
    table.onPull = () => one.store.put("b", { startDate: "2026-10-12" });
    await one.store.sync(); await settled();
    assert.equal(table.rows.get("id-a").started_on, "2026-10-05", "what was changed offline is sent later");
    assert.equal(table.rows.get("id-b").started_on, "2026-10-12", "and a tap during a sync is not lost");
    one.auth.status = "guest";
    const calls = table.calls.length;
    one.store.put("a", { endDate: "2026-10-30" });
    await one.store.sync();
    assert.equal(table.calls.length, calls, "signed out, nothing reaches the network");
    one.storage.full = true;
    assert.equal(one.store.put("a", { endDate: "" }), false, "a full phone is reported, not thrown");
  }
  {
    const table = account({ now: "2026-10-14T10:00:00.000Z" }), fast = phone(table, LIBRARY), other = phone(table, LIBRARY);
    fast.store.keep([], true); other.store.keep([], true);
    fast.store.put("a", { startDate: "2026-10-05" }, "2026-10-14T15:00:00Z");
    await fast.store.sync();
    fast.store.put("a", { startDate: "2026-10-12" }, "2026-10-14T15:01:00Z");
    await fast.store.sync(); await other.store.sync();
    table.now = "2026-10-14T11:00:00.000Z";
    other.store.put("a", { endDate: "2026-10-13" }, table.now);
    await other.store.sync(); await fast.store.sync();
    assert.deepEqual([fast, other].map(p => p.store.read().records.a.endDate), ["2026-10-13", "2026-10-13"],
      "a phone whose clock runs ahead does not undo what another does next");
  }
  {
    /* A start and the end it caused, from a clock that runs ahead. */
    const table = account({ now: "2026-10-14T10:00:00.000Z" }), one = phone(table, LIBRARY), ahead = "2026-10-14T15:00:00.000Z";
    one.store.keep([rec("a", "2026-09-07", "", SORTED.trainedHere)], true); await one.store.sync();
    one.store.put("b", { startDate: "2026-10-12" }, ahead); one.store.keep([rec("a", "2026-09-07", "2026-10-11", ahead)]);
    await one.store.sync(); await settled();
    assert.equal(Date.parse(table.rows.get("id-a").changed_at), Date.parse(table.rows.get("id-b").changed_at),
      "still share one stamp after the server holds it back");
  }
  {
    /* The same file imported twice is one programme with two rows, and one never in the account. */
    const table = account(), one = phone(table, [{ id: "id-new", key: "a" }, { id: "id-old", key: "a" }]);
    table.rows.set("id-old", { program_id: "id-old", started_on: "2026-10-05", ended_on: null, stop_reason: "", changed_at: "2026-10-05T08:00:00+00:00" });
    one.store.put("only-here", { startDate: "2026-01-05" });
    await one.store.sync();
    assert.equal(one.store.read().records.a.startDate, "2026-10-05");
    assert.deepEqual([...table.rows.keys()].sort(), ["id-new", "id-old"], "and only programmes in the account are sent");
  }
  console.log("Programme record tests passed.");
})().catch(error => { console.error(error); process.exit(1); });
