#!/usr/bin/env node
/*
 * programmeuitest.js — the Now, Next and Past screen, drawn from a plain view model.
 *
 *   node samples/programmeuitest.js
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { createProgrammeUI } = require("../js/programme-ui.js");
const { spoken, problems } = require("./spoken.js");

let failures = 0;
function ok(condition, message) {
  if (condition) console.log("  ok   " + message);
  else { console.error("  FAIL " + message); failures++; }
}
function same(actual, expected, message) {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  ok(a === b, message + (a === b ? "" : `\n         got  ${a}\n         want ${b}`));
}

/* ---------- a stub DOM ---------- */
let focused = null;
class Element {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.nodeType = 1; this.children = []; this.attributes = {}; this.className = ""; }
  get textContent() { return this.children.map(child => child.textContent).join(""); }
  set innerHTML(value) { if (value) throw new Error("innerHTML is only for clearing"); this.children = []; }
  append(...children) { children.forEach(child => this.children.push(child.nodeType ? child : document.createTextNode(child))); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  focus() { focused = this; }
  findAll(test, out = []) {
    if (test(this)) out.push(this);
    this.children.forEach(child => { if (child.nodeType === 1) child.findAll(test, out); });
    return out;
  }
}
const document = {
  createElement: tag => new Element(tag),
  createTextNode: value => ({ nodeType: 3, textContent: String(value) })
};
const has = name => n => n.className.split(" ").includes(name);

/* ---------- programmes ---------- */
const iso = (from, days) => new Date(Date.parse(from + "T00:00:00Z") + days * 864e5).toISOString().slice(0, 10);
const TITLES = ["Lower strength", "Upper strength", "Conditioning", "Full body"];
function weeks(start, count, { current = 0, states = {}, offsets = [0, 1, 3, 5] } = {}) {
  return Array.from({ length: count }, (_, w) => ({
    week: w + 1, label: `Week ${w + 1}`, current: w + 1 === current,
    days: offsets.map((offset, d) => ({ day: `Day ${d + 1}`, title: TITLES[d % 4],
      date: start ? iso(start, w * 7 + offset) : "", state: states[`${w + 1}-${d + 1}`] || "open" }))
  }));
}
function programme(key, title, extra) {
  return { key, programId: "", title, weeks: 9, inOrder: false, startDate: "", endDate: "", plannedEnd: "",
    stopReason: "", status: "running", done: 0, planned: 36, stoppedWeek: 0, update: null, grid: [], ...extra };
}
const TODAY = "2026-11-12";
const now = programme("now", "Barbell Foundations", {
  startDate: "2026-10-12", plannedEnd: "2026-12-13", done: 14,
  grid: weeks("2026-10-12", 9, { current: 5, states: { "1-1": "done", "2-4": "part" } })
});
const strong = programme("strong", "Strong Start", { status: "waiting", startDate: "2027-01-04", grid: weeks("2027-01-04", 9) });
const later = programme("later", "Later Block", { status: "waiting", weeks: 1, planned: 4, grid: weeks("", 1) });
const engine = programme("engine", "Engine and Strength", { status: "ended", weeks: 8, startDate: "2026-08-03",
  endDate: "2026-09-27", plannedEnd: "2026-09-27", done: 31, planned: 36,
  grid: weeks("2026-08-03", 8, { current: 8, states: { "1-1": "done", "7-1": "part" } }) });
const unused = programme("unused", "Spare Block", { status: "never-started", weeks: 6 });
const base = programme("base", "CrossFit Base", { status: "stopped", weeks: 5, startDate: "2026-06-15",
  endDate: "2026-07-12", plannedEnd: "2026-07-19", done: 14, planned: 16, stoppedWeek: 4,
  stopReason: "New programme needed", grid: weeks("2026-06-15", 5) });
const full = { now, next: [strong], past: [engine, unused, base] };

/* ---------- a screen to look at ---------- */
function screen(view, options = {}, today = TODAY) {
  const host = new Element("main"), calls = [], ui = createProgrammeUI(document);
  const log = name => (...args) => { calls.push([name, ...args]); };
  const every = Object.fromEntries(["onDay", "onUseUpdate", "onStartDate", "onRunInOrder", "onRemove", "onAdd", "onPlace"]
    .map(name => [name, log(name)]));
  ui.init({ ...every, ...options });
  ui.render(host, view, today);
  const s = {
    host, ui, calls, text: () => host.textContent,
    draw: (next, day = today) => ui.render(host, next, day),
    all: name => host.findAll(has(name)),
    controls: () => host.findAll(n => n.tagName === "BUTTON"),
    find: words => s.controls().find(n => spoken(n).startsWith(words)),
    tap(words) {
      const control = s.find(words);
      if (!control) throw new Error(`nothing called "${words}" in: ${s.controls().map(spoken).join(" | ")}`);
      control.onclick();
      return s;
    },
    pressed: () => s.controls().filter(n => n.attributes["aria-pressed"] === "true").map(spoken)
  };
  return s;
}

console.log("\nthree tabs");
{
  const s = screen(full);
  same(s.all("pt-tabs")[0].children.map(spoken), ["Now", "Next · 1", "Past · 3"], "Now, Next and Past, with how many wait and how many are past");
  same(s.pressed(), ["Now"], "it opens on Now");
  ok(s.text().includes("Barbell Foundations") && !s.text().includes("Strong Start"), "and shows only the programme in Now");
  s.tap("Next");
  same(s.pressed(), ["Next · 1"], "a tap moves to Next");
  ok(focused === s.find("Next") && s.host.findAll(n => n === focused).length === 1, "and focus stays on the tab, not on a button that has gone");
  same(s.calls, [["onPlace", { tab: "next", key: "" }]], "the app is told where the athlete went");
  s.draw(full);
  same(s.pressed(), ["Next · 1"], "a redraw keeps the tab");
  s.ui.show("now");
  s.draw(full);
  same([s.pressed(), s.calls.length], [["Now"], 1], "the app can set the tab, without being told about it");
}

console.log("\nNow: the programme and its grid");
{
  const s = screen(full), days = s.all("pt-day");
  ok(s.text().includes("Week 5 of 9 · ends Sun 13 Dec"), "the week it is in and when it ends");
  ok(s.text().includes("14 of 36 sessions"), "one count");
  same([days.length, s.all("pt-weekno").map(n => n.textContent).join(" ")], [36, "W1 W2 W3 W4 W5 W6 W7 W8 W9"], "every week and every day");
  same(s.all("pt-head").map(n => n.textContent), ["Mon", "Tue", "Thu", "Sat"], "the columns are named by weekday");
  same(s.all("pt-weekno").filter(n => n.attributes["data-now"] === "true").map(n => n.textContent), ["W5"], "the current week is marked");
  same(days.filter(n => n.attributes["data-today"]).map(spoken), ["Week 5, Conditioning, Thu 12 Nov, today: Planned"], "and so is today");
  same([spoken(days[0]), days[0].textContent], ["Week 1, Lower strength, Mon 12 Oct: Done", "✓"], "a finished day says so");
  same([spoken(days[7]), days[7].textContent], ["Week 2, Full body, Sat 24 Oct: Part done", "◐"], "and a part-done one");
  same(s.all("pt-legend").map(n => n.children.map(c => c.textContent)), [["✓ Done", "◐ Part done"]], "the marks are explained");
  days[7].onclick();
  same(s.calls, [["onDay", "now", 2, "Day 4"]], "a tap on a day calls back with the programme, week and day");
}

console.log("\nmissed, not reached and extra");
{
  const grid = weeks("2026-06-15", 3, { states: { "1-1": "done", "1-2": "missed", "1-3": "part", "1-4": "done", "2-1": "done",
    "2-2": "missed", "2-3": "not-reached", "2-4": "not-reached", "3-1": "not-reached", "3-2": "not-reached", "3-3": "not-reached", "3-4": "not-reached" } });
  const extras = [{ week: 1, day: "Day 1", title: "Lower strength", date: "2026-06-20", state: "done" },
    { week: 2, day: "Day 1", title: "Lower strength", date: "2026-06-24", state: "part" }];
  const stopped = { ...base, weeks: 3, endDate: "2026-06-24", stoppedWeek: 2, done: 3, planned: 6, grid, extras };
  const s = screen({ now: null, next: [], past: [stopped] }).tap("Past");
  ok(spoken(s.find("CrossFit Base")).endsWith("3 of 6 sessions · 2 extra"), "the list counts extras apart from the planned ones");
  s.tap("CrossFit Base");
  const days = s.all("pt-day");
  same([1, 6].map(i => [spoken(days[i]), days[i].textContent, days[i].attributes["data-state"]]), [
    ["Week 1, Upper strength, Tue 16 Jun: Missed", "–", "missed"],
    ["Week 2, Conditioning, Thu 25 Jun: Not reached", "", "not-reached"]
  ], "each says what it is, and a missed one has its own mark");
  same(s.all("pt-legend")[0].children.map(n => n.textContent), ["✓ Done", "◐ Part done", "– Missed", "Faded: not reached"], "the legend explains both");
  same([days.length, s.all("pt-weekno").length], [12, 3], "extras add no day and no week");
  const box = s.all("pt-extras")[0];
  same(box.findAll(has("mrow")).map(spoken), [
    "Lower strength Extra · repeat of Week 1, Day 1 · Sat 20 Jun",
    "Lower strength Extra · repeat of Week 2, Day 1 · Wed 24 Jun · Part done"
  ], "each extra says what it repeats and when, and whether it was only part done");
  const order = s.all("pt-page")[0].children;
  ok(order.indexOf(box) > order.findIndex(has("pt-grid")) && !s.all("pt-grid")[0].findAll(n => n === box).length, "under the grid, not in it");
  same(problems(s.host), [], "and every control still has a full spoken name");

  const named = (label, day) => { const g = weeks("2026-10-12", 3); g[2].days[1].day = label;
    return screen({ now: { ...now, weeks: 3, grid: g, extras: [{ week: 3, day, title: "Press", date: "2026-11-11", state: "done" }] }, next: [], past: [] })
      .all("pt-extras")[0].findAll(has("pt-small"))[0].textContent; };
  same([named("Tue", "Tue"), named("Day 5 (Tue) - Press", "Day 5 (Tue) - Press"), named("Tue", "Old name")],
    ["Extra · repeat of Week 3, Day 2 · Wed 11 Nov", "Extra · repeat of Week 3, Day 5 · Wed 11 Nov", "Extra · repeat of Week 3, Old name · Wed 11 Nov"],
    "the day goes by the number in its label, then its place in that week, then its name");

  const going = screen({ now: { ...now, extras: [] }, next: [], past: [] });
  ok(!going.all("pt-extras").length && going.text().includes("14 of 36 sessions") && !/extra/i.test(going.text()), "no extras, nothing about them");
  ok(!screen(full).all("pt-extras").length, "nor for a view that has no such field");
}

console.log("\nthe grid keeps its columns");
{
  const grid = weeks("2026-10-12", 2);
  grid[0].days.splice(1, 1);
  const s = screen({ now: { ...now, weeks: 2, grid }, next: [], past: [] }), row = s.all("pt-days")[1];
  same(s.all("pt-head").map(n => n.textContent), ["Mon", "Tue", "Thu", "Sat"], "a day missing from week 1 still has its column, in weekday order");
  same(row.children.map(n => n.tagName), ["BUTTON", "SPAN", "BUTTON", "BUTTON"], "and leaves a hole, not a shifted week");
  grid[1].days.push({ day: "Old name", title: "Old name", date: "", state: "done" });
  s.draw({ now: { ...now, weeks: 2, grid }, next: [], past: [] });
  same(s.all("pt-head").map(n => n.textContent), ["Mon", "Tue", "Thu", "Sat", ""], "one logged under a name the programme no longer has comes last, and the rest keep theirs");
  grid[1].days = [];
  s.draw({ now: { ...now, weeks: 2, grid }, next: [], past: [] });
  ok(s.text().includes("No sessions this week"), "an empty week says so");

  const order = screen({ now: { ...now, inOrder: true, plannedEnd: "" }, next: [], past: [] });
  same(order.all("pt-head").length, 0, "a programme that runs in order names no weekdays");
  ok(order.text().includes("Week 5 of 9") && !order.text().includes("ends"), "and no end date");
  same(order.all("pt-day").filter(n => n.attributes["data-today"]).length, 0, "and no day is today's");
  same(spoken(order.all("pt-day")[0]), "Week 1, Lower strength: Done", "nor is a date spoken");

  const many = screen({ now: { ...now, grid: weeks("", 2, { offsets: [0, 1, 2, 3, 4, 5, 6, 7, 8] }) }, next: [], past: [] });
  same(many.all("pt-days").map(n => [n.attributes.style, n.children.length]), [["--pt-cols:7", 9], ["--pt-cols:7", 9]], "more than seven days wrap inside their week");
}

console.log("\nafter the last week");
{
  const s = screen(full, {}, "2026-12-14");
  ok(s.text().includes("All weeks done · 12 Oct to 13 Dec"), "it stays in Now and says so");
  same(s.all("pt-weekno").filter(n => n.attributes["data-now"] === "true").length, 0, "with no current week");
  ok(!screen(full, {}, "2026-12-13").text().includes("All weeks done"), "but not on its last day");
  const order = { ...now, inOrder: true, plannedEnd: "" };
  ok(!screen({ now: order, next: [], past: [] }).text().includes("All weeks done") &&
    screen({ now: { ...order, over: true }, next: [], past: [] }).text().includes("All weeks done"), "in order, when the app says nothing is left");
  ok(screen({ now: { ...now, endDate: "2026-11-15" }, next: [], past: [] }).text().includes("ends Sun 15 Nov"), "an end picked sooner is the one it gives");
  ok(screen({ now: { ...now, done: 36 }, next: [], past: [] }).text().includes("All weeks done"), "or as soon as every session is done");
}

console.log("\nNext");
{
  const one = screen(full).tap("Next");
  ok(one.text().includes("Planned for Mon 4 Jan · 9 weeks"), "one waiting programme shows its planned date");
  same([one.all("pt-day").length, one.all("pt-count").length], [36, 0], "with its grid, and no count yet");
  one.all("pt-day")[0].onclick();
  same(one.calls.pop(), ["onDay", "strong", 1, "Day 1"], "and a day opens");

  const picked = screen({ now, next: [{ ...strong, picked: true }], past: [] }).tap("Next").text();
  ok(picked.includes("Starts Mon 4 Jan · 9 weeks") && !picked.includes("Planned for"), "one whose date was picked says it starts then");

  const s = screen({ now, next: [strong, later], past: [] }).tap("Next");
  same(s.all("mrow").map(spoken), ["Strong Start Planned for Mon 4 Jan · 9 weeks", "Later Block No start date yet · 1 week"],
    "several are a list, in the order of the view model: by planned date, undated last");
  same(s.all("pt-day").length, 0, "with no grid until one is opened");
  s.tap("Later Block");
  ok(s.all("pt-page").length === 1 && s.text().includes("Later Block") && !s.text().includes("Strong Start"), "a tap opens one");
  s.tap("‹ All waiting");
  same(s.all("mrow").length, 2, "and back returns to the list");
}

console.log("\nPast");
{
  const s = screen(full).tap("Past");
  same(s.all("mrows")[0].children.map(n => n.tagName === "P" ? n.textContent : spoken(n)), [
    "Engine and Strength 3 Aug to 27 Sep 31 of 36 sessions",
    "Spare Block Never started · 6 weeks",
    "3 weeks between",
    "CrossFit Base 15 Jun to 12 Jul · stopped early in week 4 14 of 16 sessions"
  ], "newest first: dates, one count, stopped early, never started, and the gap");
  ok(!s.find("Add a programme"), "nothing is added from Past");
  s.tap("Engine");
  same([s.all("pt-day").length, s.ui.place()], [32, { tab: "past", key: "engine" }], "a tap opens its grid");
  ok(focused === s.find("‹ All past"), "with focus on the way back");
  same(s.all("pt-weekno").filter(n => n.attributes["data-now"] === "true").length, 0, "no week of it is current");
  same(spoken(s.all("pt-day")[1]), "Week 1, Upper strength, Tue 4 Aug: Not done", "a day left open is not still planned");
  ok(!s.find("Run in order") && !s.text().includes("Start date"), "and it has no settings");
  s.draw(full);
  same(s.ui.place().key, "engine", "a redraw keeps it open");
  same([s.ui.back(), s.ui.place(), s.ui.back()], [true, { tab: "past", key: "" }, false], "the back button closes it, once");
  ok(focused === s.find("Engine"), "and focus returns to its row");
  s.tap("CrossFit Base");
  ok(s.text().includes("Reason: New programme needed"), "a stopped one shows why");
  s.draw({ now, next: [], past: [engine] });
  same([s.ui.place().key, s.all("mrow").length], ["", 1], "one that is removed while open falls back to the list");

  const gap = (end, start) => screen({ now: null, next: [], past: [{ ...engine, startDate: start }, { ...base, endDate: end }] })
    .tap("Past").all("pt-gap").map(n => n.textContent);
  same(gap("2026-08-02", "2026-08-03"), [], "back to back is not a gap");
  same(gap("2026-07-26", "2026-08-03"), ["1 week between"], "one empty week is");

  const dates = (startDate, endDate) => screen({ now: null, next: [], past: [{ ...engine, startDate, endDate }] }, {}, "2027-01-02")
    .tap("Past").all("prog-meta")[0].textContent;
  same([dates("2026-08-03", "2026-09-27"), dates("2026-12-07", "2027-01-01"), dates("2027-01-01", "2027-01-02")],
    ["3 Aug to 27 Sep 2026", "7 Dec 2026 to 1 Jan 2027", "1 Jan to 2 Jan"], "the year is said when it is not this one");
}

console.log("\na coach's update");
{
  const update = { reason: "Lighter squats from week 6." };
  const s = screen({ now: { ...now, update }, next: [], past: [] }), box = s.all("pt-update")[0];
  same(box.children.map(n => n.textContent), ["Your coach updated this", "Lighter squats from week 6.", "Use the update"], "the reason and one button");
  s.tap("Use the update");
  same(s.calls, [["onUseUpdate", "now"]], "which takes it");
  ok(!/\bv\d|version/i.test(s.text()), "and no version number");
  const bare = screen({ now: { ...now, update: { reason: "" } }, next: [], past: [] });
  same(bare.all("pt-update")[0].children.length, 2, "one with no reason still shows");
  const waiting = screen({ now, next: [{ ...strong, update }], past: [] }).tap("Next");
  same(waiting.all("pt-update").length, 1, "a waiting programme shows its own");
  ok(screen({ now, next: [{ ...strong, update }, later], past: [] }).tap("Next").text().includes("Your coach updated this"), "and is pointed out in a list");
  same(screen({ now: null, next: [], past: [{ ...engine, update }] }).tap("Past").tap("Engine").all("pt-update").length, 0, "a past one never does");
}

console.log("\nthe bottom of a programme's page");
{
  const s = screen(full);
  s.tap("Start date, Mon 12 Oct").tap("Run in order").tap("Remove programme");
  same(s.calls, [["onStartDate", "now"], ["onRunInOrder", "now", true], ["onRemove", "now"]], "Start date, Run in order and Remove call back");
  same(s.find("Run in order").attributes["aria-checked"], "false", "the switch says off");
  const on = screen({ now: { ...now, inOrder: true }, next: [], past: [] });
  on.tap("Run in order");
  same([on.find("Run in order").attributes["aria-checked"], on.calls[0]], ["true", ["onRunInOrder", "now", false]], "and on, and turns off");
  ok(!screen(full, { canRunInOrder: () => false }).find("Run in order"), "a programme with named weekdays has no such choice");
  const shown = screen(full, { canStartDate: key => key === "now", canRemove: () => false });
  ok(shown.find("Start date") && !shown.find("Remove"), "each programme has only what the app says it can change");
  shown.tap("Next");
  ok(shown.text().includes("Start dateMon 4 Jan") && !shown.find("Start date"), "a date that cannot be changed is only shown");
  s.ui.show("past", "engine"); s.draw(full);
  s.tap("Remove from list");
  same(s.calls.pop(), ["onRemove", "engine"], "a past one can be removed from the list");
}

console.log("\na place for Start, Stop here and Finish programme");
{
  const made = name => v => { const n = document.createElement("button"); n.append(`${name} ${v.key}`); return n; };
  const s = screen(full, { mainAction: made("Main"), endActions: v => v.status === "running" ? made("End")(v) : null });
  const order = s.all("pt-page")[0].children.map(n => n.className || n.tagName);
  ok(order.indexOf("pt-action") > 0 && order.indexOf("pt-action") < order.indexOf("pt-grid"), "the main action sits above the grid");
  const names = s.controls().map(spoken);
  ok(names.includes("Main now") && names.indexOf("End now") === names.length - 2, "the quiet ones sit above Remove");
  s.tap("Next");
  ok(s.find("Main strong") && !s.find("End"), "each programme gets its own, or none");
  const asked = [], rows = screen(full, { rowAction: v => { asked.push(v.key); return v.key === "engine" ? made("Undo")(v) : null; } });
  ok(!asked.length, "nothing under a row outside Past");
  rows.tap("Past");
  const listed = rows.all("mrows")[0].children.map(n => n.className);
  same(listed.slice(0, 2), ["mrow", "pt-quiet"], "in Past, one sits under its own row");
  ok(rows.controls().map(spoken).includes("Undo engine"), "where it can be tapped without opening the programme");
  ok(!screen(full, { mainAction: () => [null, null] }).all("pt-action").length, "a list of nothing draws nothing");
  const plain = screen(full).controls().map(spoken);
  ok(!plain.some(n => /^(Start|Stop here|Finish)\b(?! date)/.test(n)), "and nothing is drawn until they are passed in");
}

console.log("\nnothing to show");
{
  const s = screen({ now: null, next: [], past: [] });
  ok(s.text().includes("Nothing running."), "Now says so");
  s.tap("Add a programme");
  same(s.calls, [["onAdd"]], "and offers Add a programme");
  ok(s.tap("Next").text().includes("Nothing waiting.") && s.find("Add a programme").className === "quietaction", "so does Next, as a small link");
  ok(s.tap("Past").text().includes("Finished programmes will appear here."), "Past says what will be there");
  const waiting = screen({ now: null, next: [strong], past: [] });
  waiting.tap("See what’s next");
  same(waiting.ui.place().tab, "next", "with one waiting, Now leads to it");
  ok(!screen({ now: null, next: [], past: [] }, { onAdd: null }).find("Add"), "no Add link where adding is not possible");
  const none = screen(null);
  ok(none.text().includes("Nothing running."), "and no view model at all is an empty screen, not an error");
}

console.log("\nthe app's own note, and the scroll");
{
  const note = () => { const n = document.createElement("p"); n.append("Offline."); return n; };
  const s = screen(full, { nowNote: note, onLeave: () => s.calls.push(["onLeave", s.ui.place().tab]) });
  ok(s.text().endsWith("Offline."), "the note is the last thing on Now");
  ok(screen({ now: null, next: [], past: [] }, { nowNote: note }).text().endsWith("Offline."), "with nothing running too");
  s.tap("Past");
  ok(!s.text().includes("Offline."), "and on no other tab");
  same(s.calls.map(c => c[0]), ["onLeave", "onPlace"], "the app hears before the redraw and after it");
  same(s.calls[0][1], "now", "the first while the old place still stands");
}

console.log("\nspoken names and words");
{
  const bad = [], words = [];
  [["now"], ["next"], ["past"], ["past", "base"]].forEach(([tab, key]) =>
    [full, { now: null, next: [strong, later], past: [] }, { now: null, next: [], past: [] }].forEach(view => {
      const s = screen(view);
      s.ui.show(tab, key); s.draw(view);
      bad.push(...problems(s.host));
      words.push(s.text(), ...s.controls().map(spoken));
    }));
  same([...new Set(bad)], [], "every control has one that covers what it shows");
  ok(!/\bprograms?\b|\bblock start|undefined|null|NaN/i.test(words.join(" ")), "it says programme, and never prints a missing value");
  const source = fs.readFileSync(path.join(__dirname, "../js/programme-ui.js"), "utf8");
  ok(!/localStorage|fetch\(|\bTP(Auth|Programs|Sessions)\b|\b(STATE|PROGRAM|APP)\b/.test(source), "it reads no storage, network or app global");
}

console.log(failures ? `\n${failures} FAILED\n` : "\nall passed\n");
process.exit(failures ? 1 : 0);
