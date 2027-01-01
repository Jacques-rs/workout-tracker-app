#!/usr/bin/env node
"use strict";

const profileModule = require("../js/profile-ui.js");
const { spoken, problems } = require("./spoken.js");

let failures = 0;
function ok(condition, message) {
  if (condition) console.log("  ok   " + message);
  else { console.error("  FAIL " + message); failures++; }
}
function same(actual, expected, message) {
  ok(JSON.stringify(actual) === JSON.stringify(expected), message);
}

class ClassList {
  constructor(value = "") { this.values = new Set(String(value).split(/\s+/).filter(Boolean)); }
  contains(value) { return this.values.has(value); }
}
class Element {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase(); this.children = []; this.nodeType = 1;
    this.classList = new ClassList(); this._text = ""; this.disabled = false; this.attributes = {};
  }
  set className(value) { this._className = value; this.classList = new ClassList(value); }
  get className() { return this._className || ""; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this.children.length ? this.children.map(child => child.textContent).join("") : this._text; }
  set innerHTML(value) { if (!value) { this.children = []; this._text = ""; } }
  append(...children) { children.forEach(child => this.children.push(child.nodeType ? child : textNode(child))); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  findAll(predicate, output = []) {
    if (predicate(this)) output.push(this);
    this.children.forEach(child => { if (child.nodeType === 1) child.findAll(predicate, output); });
    return output;
  }
}
function textNode(value) { return { nodeType: 3, textContent: String(value) }; }

const profileBody = new Element("main");
const document = {
  createElement: tag => new Element(tag),
  createTextNode: textNode,
  querySelector: selector => selector === "#profileBody" ? profileBody : null
};

let state = { status: "loading", user: null, owner: null, error: null };
let listener = null;
let signedOut = 0;
const auth = {
  getState: () => state,
  subscribe(next) { listener = next; next(state); return () => { listener = null; }; },
  canAccessCached() {
    return state.status === "authenticated" || state.status === "offline-owner" ||
      (state.status === "unavailable" && state.owner && !state.owner.signedOut);
  },
  canImport() { return state.status === "authenticated" || state.status === "offline-owner"; },
  async signOutLocal() { signedOut++; }
};
const opened = [];
const authUI = { open(mode) { opened.push(mode); } };
let programState = { status: "ready", error: null, activeId: "program-one", pending: false, items: [
  { id: "program-one", title: "Private strength block", athlete: "Sample Athlete", weeks: 6,
    programVersion: 3, revision: 1, active: true, current: true }
] };
const programs = {
  getState: () => programState,
  subscribe(next) { next(programState); return () => {}; }
};
const historyPayload = {
  schema: "tp-session-3", block: "Private strength block", athlete: "Sample Athlete",
  week: 2, date: "2026-08-14", day: "Day 1 - Strength", session: { readiness: "Green" },
  entries: [{ exercise: "Squat", done: true, load: "80", reps: "5", rpe: "7",
    painDuring: "", notes: "Moved well", sets: [{ set: 1, load: "80", reps: "5", rpe: "7", painDuring: "", note: "" }] }]
};
let sessionState = { status: "ready", error: null, syncing: false, pending: 0,
  conflicts: 0, localOnly: 0, hasMore: false, items: [{
    id: "session-one", programId: "program-one", conflictOf: null,
    block: "Private strength block", date: "2026-08-14", day: "Day 1 - Strength", week: 2,
    completedExercises: 1, totalExercises: 1, complete: true, syncState: "synced", detailAvailable: true
  }] };
const sessions = {
  getState: () => sessionState,
  getPayload: id => id === "session-one" ? historyPayload : null,
  subscribe(next) { next(sessionState); return () => {}; },
  async loadMore() {}, async retry() {}
};
let cachedReads = 0, sampleOpens = 0, imports = 0, signedOutCallbacks = 0;
let activations = 0, backups = 0, removals = 0;
let historyDownloads = 0, historyCopies = 0;
let accountExports = 0, accountDeletes = 0;
const personal = { meta: { block: "Private strength block", athlete: "Sample Athlete", weeks: 6, version: 3 }, exercises: [] };
const ui = profileModule.createProfileUI(document, auth, authUI, programs, sessions);
ui.init({
  getCachedProgram() { cachedReads++; return personal; },
  onOpenSample() { sampleOpens++; },
  onImport() { imports++; },
  onActivateProgram() { activations++; },
  onBackUpCached() { backups++; },
  onRemoveProgram() { removals++; },
  onDownloadHistory() { historyDownloads++; },
  onCopyHistory() { historyCopies++; },
  onExportAccount() { accountExports++; },
  onDeleteAccount() { accountDeletes++; },
  onSignedOut() { signedOutCallbacks++; },
  infoButton(title, copy) {
    const item = document.createElement("button");
    item.className = "infobtn"; item.setAttribute("data-info", copy);
    item.setAttribute("aria-label", "About " + title);
    return item;
  }
});

/* What a client must never read: the store's own vocabulary. */
const JARGON = /conflict|local[- ]only|cloud|sync|queued|json|elsewhere/i;
const unnamed = new Set();
const names = host => { problems(host).forEach(problem => unnamed.add(problem)); return host; };
function render(next) { state = next; ui.render(); return names(profileBody).textContent; }
function button(label, host = profileBody) {
  return host.findAll(item => item.tagName === "BUTTON").find(item => item.textContent === label);
}

console.log("\nprofile loading and signed-out entry");
ok(/Checking your account/.test(profileBody.textContent), "loading is explicit");
ok(!/Private strength block/.test(profileBody.textContent), "loading never exposes cached programme metadata");
same(cachedReads, 0, "loading does not read the personal cache for rendering");

let copy = render({ status: "guest", user: null, owner: null, error: null });
ok(!/administrator invitation/.test(copy), "the invitation note is not on screen");
ok(profileBody.findAll(item => item.tagName === "BUTTON")
  .some(item => /administrator invitation/.test(item.attributes["data-info"] || "")),
  "a new visitor can still read the private-beta sign-in context behind an info button");
button("Sign in").onclick(); button("Forgot password?").onclick(); button("View sample programme").onclick();
same(opened, ["sign-in", "recovery"], "profile actions open the existing auth flows");
same(sampleOpens, 1, "the signed-out profile opens the sample deliberately");
same(cachedReads, 0, "a guest cannot reveal the cached programme");

console.log("\nauthenticated and offline-owner profile");
copy = render({ status: "authenticated", user: { email: "one@example.invalid", verified: true },
  owner: { email: "one@example.invalid", signedOut: false }, error: null });
ok(/Private strength block/.test(copy), "the authenticated owner sees the cached active programme");
ok(/v3 · 6 weeks/.test(copy), "named with its version and length");
ok(!/On this device|Update available|Sample Athlete/.test(copy),
  "and nothing else while it is backed up and current — a row shows values, not states it is in");
ok(/All training saved to your account/.test(copy), "sync state is one explicit line, not a browser");
ok(!/2026-08-14/.test(copy), "a copy not on this device is not on the menu itself");
ok(ui.offDeviceCount() === 1, "but it is counted, so the menu can say it is there");
const dataHost = new Element("div");
ui.renderAccountData(dataHost);
names(dataHost);
same(["Save a copy", "Copy"].map(label => spoken(button(label, dataHost))),
  ["Save a copy: Day 1 - Strength, 2026-08-14", "Copy: Day 1 - Strength, 2026-08-14"],
  "a saved session's buttons say which session they copy");
ok(/2026-08-14/.test(dataHost.textContent) && /Squat/.test(dataHost.textContent) &&
  /Moved well/.test(dataHost.textContent), "and stays readable under Your data");
button("Save a copy", dataHost).onclick(); button("Copy", dataHost).onclick();
button("Save a copy of everything", dataHost).onclick(); button("Delete account…", dataHost).onclick();
ok(!button("Start workout"), "Programme has no Start workout — the hub does that");
ok(button("Import from a file").classList.contains("quietaction"), "import is a quiet link, not a primary");
button("Import from a file").onclick(); button("Remove this programme").onclick();
same(imports, 1, "import requests a library import");
same([historyDownloads, historyCopies], [1, 1], "history export actions stay behind profile callbacks");
same([accountExports, accountDeletes], [1, 1], "account portability controls stay behind profile callbacks");

programState = { ...programState, items: [...programState.items,
  { id: "program-two", title: "Cloud conditioning block", athlete: "Sample Athlete", weeks: 4,
    programVersion: 1, revision: 1, active: false, startDate: "2026-02-02" }] };
ui.render();
ok(/Cloud conditioning block/.test(profileBody.textContent), "the profile lists another private cloud programme");
ok(/suggested start Mon 2 Feb/.test(profileBody.textContent),
  "a coach-published block shows the start it suggests before it is activated");
same(names(profileBody).findAll(item => ["Use on this device", "Remove"].includes(item.textContent)).map(spoken),
  ["Use on this device: Cloud conditioning block", "Remove: Cloud conditioning block"],
  "a listed programme's buttons say which programme they act on");
button("Use on this device").onclick();

copy = render({ status: "offline-owner", user: null,
  owner: { email: "one@example.invalid", signedOut: false }, error: null });
ok(/^one@example\.invalid/.test(copy), "a known owner offline still sees whose account it is");
ok(/Private strength block/.test(copy), "offline ownership retains cached programme access");

sessionState = { ...sessionState, status: "offline", pending: 1, conflicts: 1,
  items: [{ ...sessionState.items[0], syncState: "conflict", conflictOf: "canonical-one" }] };
copy = render({ status: "offline-owner", user: null,
  owner: { email: "one@example.invalid", signedOut: false }, error: null });
ok(/Offline\. What you log is saved on this device · 1 workout will save to your account when you are back online/.test(copy),
  "offline says where the training is and that it saves itself later");
ok(!/All training saved/.test(copy), "and never claims the account has everything");
const offlineData = new Element("div");
names((ui.renderAccountData(offlineData), offlineData));
ok(/Extra version · 1\/1 exercises/.test(offlineData.textContent), "recoverable conflicts are clearly labelled");
ok(!JARGON.test(copy.replace("Cloud conditioning block", "") + offlineData.textContent),
  "neither screen uses sync jargon, the athlete's own programme title aside");
ok(!button("Save a copy of everything", offlineData), "the account copy waits for a connection");

programState = { ...programState, activeId: "program-one", items: [
  { ...programState.items[0], active: true, current: false, programVersion: 4,
    changeNote: "W5 D1: low-bar squat replaces front squat" }
] };
copy = render({ status: "authenticated", user: { email: "one@example.invalid", verified: true },
  owner: { email: "one@example.invalid", signedOut: false }, error: null });
ok(/Update available/.test(copy), "a newer cloud revision never silently replaces the device prescription");
ok(button("Update device").classList.contains("primary"), "and taking it is the screen's one primary action");
ok(/v4: W5 D1: low-bar squat replaces front squat/.test(copy),
  "the revision's change note is shown where the athlete decides to take it");
button("Update device").onclick();

console.log("\nlegacy device-only programme can join the library");
programState = { status: "ready", error: null, activeId: "", pending: false, items: [] };
copy = render({ status: "authenticated", user: { email: "one@example.invalid", verified: true },
  owner: { email: "one@example.invalid", signedOut: false }, error: null });
ok(/On this device/.test(copy), "an unlinked cached programme is labelled honestly");
button("Back up to library").onclick();

console.log("\nexplicit sign-out and account conflicts");
copy = render({ status: "guest", user: null,
  owner: { email: "one@example.invalid", signedOut: true }, error: null });
ok(/Personal data is still on this device/.test(copy), "sign-out explains preservation without exposing data");
ok(!/Private strength block/.test(copy), "explicit sign-out hides cached programme metadata");

copy = render({ status: "conflict", user: null,
  owner: { email: "one@example.invalid", signedOut: true }, error: { message: "conflict" } });
ok(/Account mismatch/.test(copy), "account conflicts have a dedicated state");
ok(!/Private strength block/.test(copy), "a conflicting account cannot inspect the bound cache");

console.log("\nknown owner with unavailable account services");
copy = render({ status: "unavailable", user: null,
  owner: { email: "one@example.invalid", signedOut: false }, error: { message: "Unavailable" } });
ok(/Account services unavailable/.test(copy), "known ownership retains cached access during service failure");
ok(/Private strength block/.test(copy), "the cached programme remains usable during service failure");

ui.signOut();
setTimeout(() => {
  same([signedOut, signedOutCallbacks], [1, 1], "profile sign-out uses the local auth boundary and returns home");
  same([activations, backups, removals], [2, 1, 1], "library actions are routed through callbacks");
  same(profileModule.programSummary(personal), {
    title: "Private strength block", athlete: "Sample Athlete", weeks: 6, version: 3
  }, "programme metadata is reduced to the profile's display-only summary");
  same(profileModule.programSummary({}), null, "invalid cached programmes produce no profile summary");

  console.log("\nthe hub's two screens render on their own");
  state = { status: "authenticated", user: { email: "one@example.invalid", verified: true },
    owner: { email: "one@example.invalid", signedOut: false }, error: null };
  /* Own preconditions: earlier blocks deliberately left the sync state offline and
     conflicted. */
  sessionState = { status: "ready", error: null, syncing: false, pending: 0, conflicts: 0,
    localOnly: 0, hasMore: false, items: [{ id: "session-one", programId: "program-one",
      conflictOf: null, block: "Private strength block", date: "2026-08-14",
      day: "Day 1 - Strength", week: 2, completedExercises: 1, totalExercises: 1,
      complete: true, syncState: "synced", detailAvailable: true }] };
  const accountHost = new Element("div"), programmeHost = new Element("div");
  ui.renderAccount(accountHost);
  ui.renderProgramme(programmeHost);
  same(accountHost.children.length, 1, "Account's head is one block: the menu rows are the app's");
  ok(/^one@example\.invalid/.test(accountHost.textContent), "the email first");
  ok(/All training saved to your account/.test(accountHost.textContent), "carrying sync state as one line");
  ok(!/Private strength block/.test(accountHost.textContent), "…without the programme library");
  ok(/Private strength block/.test(programmeHost.textContent), "Programme renders the library alone");
  ok(!/one@example/.test(programmeHost.textContent), "…without the account controls");
  let blockStarts = 0;
  ui.init({ blockStart() { blockStarts++; const row = new Element("div"); row.textContent = "Block start row"; return row; },
    runOrder() { const row = new Element("div"); row.textContent = "Run in order row"; return row; } });
  const ordered = new Element("div");
  blockStarts = 0;
  ui.renderProgramme(ordered);
  same(blockStarts, 1, "the app's block-start row is asked for once");
  ok(/Private strength block[\s\S]*Block start row[\s\S]*Run in order row[\s\S]*Import from a file/.test(ordered.textContent),
    "and sits under the active programme with the run-in-order switch, before the library");

  /* The plan shows a waiting update itself, so noticing one never needs Manage. */
  const update = () => { const host = new Element("div"); ui.renderProgrammeUpdate(host); return host; };
  same(update().children.length, 0, "with nothing waiting the plan has no update box");
  const library = programState;
  programState = { ...library, activeId: "program-one", items: [{ id: "program-one", title: "Private strength block",
    weeks: 6, programVersion: 4, revision: 2, active: true, current: false, changeNote: "Lighter week 4" }] };
  const before = activations;
  ok(/Update available[\s\S]*v4: Lighter week 4/.test(update().textContent), "a waiting one is named, with the coach's note");
  same(activations, before, "showing it activates nothing");
  button("Update device", update()).onclick();
  same(activations, before + 1, "only the tap does");

  /* No programme on this device: importing one is the first thing, not a link under a library. */
  programState = { ...library, activeId: "", items: [] };
  ui.init({ getCachedProgram: () => null });
  const bare = new Element("div"); ui.renderProgramme(bare);
  ok(button("Import from a file", bare).classList.contains("primary"), "with no programme, import is the main button");
  same(bare.findAll(item => item.tagName === "BUTTON")[0].textContent, "Import from a file", "and the first one");
  ui.init({ getCachedProgram: () => personal });
  programState = library;

  /* The workout browser is gone: a session that IS on this device is a date on the
     calendar, which is a better index than a flat list ever was. Only what the calendar
     cannot show stays reachable in Account. */
  ui.init({ hasLocalSession: (date, day) => date === "2026-08-14" && day === "Day 1 - Strength" });
  const filtered = new Element("div");
  ui.renderAccountData(filtered);
  ok(!/2026-08-14/.test(filtered.textContent),
    "a cloud session already on this device is not listed a second time");
  sessionState = { ...sessionState, conflicts: 1,
    items: [{ ...sessionState.items[0], syncState: "conflict", conflictOf: "canonical-one" }] };
  const conflicted = new Element("div");
  ui.renderAccountData(conflicted);
  ok(/Extra version/.test(conflicted.textContent),
    "but a conflict copy is always listed, however local the date looks");
  const head = new Element("div");
  ui.renderAccount(head);
  ok(/1 extra version kept in Your data/.test(head.textContent), "and counted in the sync line");

  console.log("\nwhere the training is saved, in plain words");
  const line = next => {
    sessionState = { status: "ready", error: null, syncing: false, pending: 0, conflicts: 0,
      localOnly: 0, hasMore: false, items: [], ...next };
    const host = new Element("div");
    ui.renderAccount(host);
    const words = host.textContent.replace("one@example.invalid", "");
    ok(!JARGON.test(words), `no sync jargon: ${words}`);
    return words;
  };
  same(line({}), "All training saved to your account", "everything saved is said once");
  same(line({ pending: 2 }), "2 workouts still to save to your account",
    "a waiting workout is not hidden behind 'all saved'");
  same(line({ removing: 1 }), "1 workout still to remove from your account",
    "nor is one waiting to be removed");
  same(line({ localOnly: 1 }), "1 workout saved on this device only",
    "nor is one the account cannot hold");
  same(line({ conflicts: 2 }), "All training saved to your account · 2 extra versions kept in Your data",
    "extra versions say where to find them");
  same(line({ syncing: true, pending: 1 }), "Saving to your account… · 1 workout still to save to your account",
    "saving is said while it happens");
  same(line({ status: "loading" }), "Checking your account…", "loading makes no claim yet");
  same(line({ status: "idle" }), "What you log is saved on this device",
    "a store that has not checked never claims the account has it");
  ok(/^Could not reach your account\. What you log is saved on this device/.test(line({ status: "error" })),
    "a failure still says the training is safe");

  /* Every label a listed copy can carry, and the day it was done rather than planned. */
  const listed = (syncState, id) => {
    sessionState = { ...sessionState, items: [{ id: id || "session-one", date: "2026-08-12",
      day: "Monday - Lower", completedExercises: 1, totalExercises: 2, syncState }] };
    const host = new Element("div");
    ui.renderAccountData(host);
    const info = host.findAll(item => item.className === "infobtn").map(item => item.attributes["data-info"]).join(" ");
    ok(!JARGON.test(host.textContent + info), `no sync jargon on a ${syncState} copy`);
    return host.textContent;
  };
  ok(/Saved to your account · 1\/2/.test(listed("synced")), "one logged on another device is in the account");
  ok(/Still to save to your account · 1\/2/.test(listed("queued")), "one waiting says so");
  ok(/On this device only · 1\/2/.test(listed("local-only")), "one only here says so");
  ok(/saved on this device\. Its programme is missing/.test(listed("local-only", "no-payload")),
    "a workout that cannot be shown says it is still safe");
  ui.init({ dayLabel: (day, date) => `${day} on ${date}` });
  ok(/Monday - Lower on 2026-08-12/.test(listed("synced")),
    "a copy's day is named by the app, which knows the date it was done");

  same([...unnamed], [], "every control on the profile screens above has a spoken name that covers its words");

  console.log(failures ? `\n${failures} FAILED\n` : "\nall passed\n");
  process.exit(failures ? 1 : 0);
}, 0);
