#!/usr/bin/env node
/*
 * programmecountstest.js — what counts in a programme: done, missed, not reached and extras.
 *
 *   node samples/programmecountstest.js
 *
 * The cases are in programme-counts.cases.json, so another reader of the same logs can be held to
 * them. Only what a case cannot say is checked here.
 */
"use strict";
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { count } = require("../js/programme-counts.js");
const { plans, cases } = require("./programme-counts.cases.json");

const row = ([week, day, date, state]) => ({ week, day, date, ...(state ? { state } : {}) });
const flat = x => [x.week, x.day, x.date, x.state];
const freeze = x => { Object.values(x).forEach(v => { if (v && typeof v === "object") freeze(v); }); return Object.freeze(x); };
const inputOf = c => ({ status: c.status, inOrder: !!c.inOrder, today: c.today || "", startDate: c.startDate || "",
  endDate: c.endDate || "", days: plans[c.plan].map(row), sessions: c.sessions.map(row) });

cases.forEach(c => {
  const want = c.expect, input = freeze(inputOf(c)), got = count(input);
  /* `states` is short for the planned days as they were given. */
  const days = want.days || plans[c.plan].map((d, i) => [...d, want.states[i]]);
  if (want.states) assert.equal(want.states.length, plans[c.plan].length, c.name + ": a state for every day");
  assert.deepEqual({ ...got, days: got.days.map(flat), extras: got.extras.map(flat) },
    { done: want.done, planned: want.planned, days, extras: want.extras, missedWeeks: want.missedWeeks }, c.name);

  assert.deepEqual(count({ ...input, sessions: [...input.sessions].reverse() }), got, c.name + ": in any order");
  assert.ok(got.done <= got.planned, c.name + ": never more done than planned");
  const extra = input.sessions.find(s => s.state === "done" && s.week <= Math.max(...input.days.map(d => d.week)));
  if (extra) {
    const more = count({ ...input, sessions: [...input.sessions, { ...extra, date: "2027-06-01" }] });
    assert.deepEqual([more.done, more.planned, more.days, more.extras.length],
      [got.done, got.planned, got.days, got.extras.length + 1], c.name + ": one more repeat changes only the extras");
  }
  console.log("  ok   " + c.name);
});

/* Whatever the clocks do, a week ends on its Sunday. */
["2026-03-23", "2026-10-19", "2026-12-28"].forEach(monday => {
  const on = n => new Date(Date.parse(monday + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
  for (let day = 0; day < 7; day++) {
    const state = today => count({ status: "running", today, days: [{ week: 1, day: "A", date: on(day) }], sessions: [] }).days[0].state;
    assert.deepEqual([state(on(6)), state(on(7))], ["open", "missed"], `${on(day)} is missed from ${on(7)}`);
  }
});
assert.deepEqual(count({ status: "running", today: "2026-10-12", days: [], sessions: [] }),
  { done: 0, planned: 0, days: [], extras: [], missedWeeks: [] }, "nothing planned is nothing counted");
const source = fs.readFileSync(path.join(__dirname, "../js/programme-counts.js"), "utf8");
assert.ok(!/localStorage|fetch\(|document|Date\.now|new Date\(\)/.test(source), "no storage, network, DOM or clock");

console.log("\nall passed\n");
