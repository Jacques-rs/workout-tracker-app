/*
 * apptest.js — headless smoke test for the app logic in index.html.
 *
 *   node samples/apptest.js
 *
 * There is no test suite and no npm in this repo (see CLAUDE.md), so this is a
 * single dependency-free file that stubs just enough DOM to load the inline
 * script and drive it. It is NOT a rendering test — it checks the things that
 * are easy to break silently and expensive to notice in a gym basement:
 *
 *   - a tp-program-2 programme filters by day AND week
 *   - a tp-program-1 programme still filters by day only, and keeps its banner
 *   - a session is logged one set at a time: commit, edit, delete, finish, un-finish
 *   - a legacy (pre-set-at-a-time) session migrates without inventing phantom sets
 *   - the flat summary auto-fills from sets[] and stops once the athlete overrides it
 *   - `draft` and other app-local keys never reach an export
 *   - athleteId survives, including the v1 fallback
 *   - the programme revision is displayed and stamped on the export
 *   - the check-in renders at the top of the date view, and never gates Start
 *   - Overview is read-only (no inputs); Log shows one exercise and pages without
 *     losing data; tapping an Overview card opens that exercise in Log and returning
 *     restores the Overview's position
 *   - moving between sets never focuses a field or summons the keyboard
 *   - an input's oninput never replaces the input node it fires from (the old
 *     focus-loss bug)
 *   - health fields show only with consent in force, the prompt asks once and never
 *     over the date view, and readiness is always tracked
 *
 * Run it after any change to filtering, logging or export. Rendering, layout and
 * offline behaviour still need a real phone.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");

/* ---------- minimal DOM ---------- */
class ClassList {
  constructor(){ this.s = new Set(); }
  add(...c){ c.forEach(x => this.s.add(x)); }
  remove(...c){ c.forEach(x => this.s.delete(x)); }
  contains(c){ return this.s.has(c); }
  toggle(c, on){ (on === undefined ? !this.s.has(c) : on) ? this.s.add(c) : this.s.delete(c); }
}
class El {
  constructor(tag){
    this.tagName = (tag || "div").toUpperCase();
    this.children = []; this.attributes = {}; this.dataset = {};
    this.classList = new ClassList(); this.nodeType = 1;
    this.style = { setProperty(){}, removeProperty(){} };
    this._text = ""; this.value = ""; this.disabled = false;
    this._focused = false;
  }
  set className(v){ this.classList = new ClassList(); String(v).split(/\s+/).filter(Boolean).forEach(c => this.classList.add(c)); this._cn = v; }
  get className(){ return this._cn || ""; }
  set textContent(v){ this._text = String(v); this.children = []; }
  get textContent(){ return this.children.length ? this.children.map(c => c.textContent).join("") : this._text; }
  set innerHTML(v){ if(!v) this.children = []; }
  get innerHTML(){ return ""; }
  get firstChild(){ return this.children[0]; }
  append(...kids){ kids.forEach(k => { if(k == null) return; this.children.push(k.nodeType ? k : textNode(String(k))); }); }
  setAttribute(k, v){ this.attributes[k] = String(v); }
  getAttribute(k){ return this.attributes[k]; }
  focus(){ this._focused = true; ACTIVE_ELEMENT = this; }
  /* Real DOM methods the export path calls on the anchor it builds. Without them
     exportSession() throws into its own catch and looks like a failed export. */
  click(){ if(this.onclick) this.onclick(); }
  remove(){ const p = this.parentNode; if(p) p.children = p.children.filter(c => c !== this); }
  /* Only selectors the app actually uses on an element: "details", "input", ".chips". */
  querySelectorAll(sel){
    const out = [];
    const want = sel.startsWith(".") ? n => n.classList.contains(sel.slice(1))
                                     : n => n.tagName === sel.toUpperCase();
    (function walk(n){ n.children.forEach(c => { if(c.nodeType === 1){ if(want(c)) out.push(c); walk(c); } }); })(this);
    return out;
  }
  querySelector(sel){ return this.querySelectorAll(sel)[0] || null; }
  /* Test helpers, not DOM API. */
  find(pred){ let hit = pred(this) ? this : null;
    for(const c of this.children){ if(hit) break; if(c.nodeType === 1) hit = c.find(pred); } return hit; }
  findAll(pred, out = []){ if(pred(this)) out.push(this);
    this.children.forEach(c => { if(c.nodeType === 1) c.findAll(pred, out); }); return out; }
  get text(){ return this.textContent; }
}
function textNode(t){ return { nodeType: 3, textContent: t, children: [], find(){ return null; }, findAll(_, o = []){ return o; } }; }

let ACTIVE_ELEMENT = null;
const STUBS = {};
function stubFor(sel){ return STUBS[sel] || (STUBS[sel] = new El("div")); }
/* Page-level listeners, recorded so a test can fire the phone locking (pagehide /
   visibilitychange) at whatever the app registered. */
const LISTENERS = [];
function listen(type, fn){ LISTENERS.push([type, fn]); }

const store = new Map();
/* A phone with no room left: every write throws until a test turns it off. */
let PHONE_FULL = false;
const tab = new Map();
const sandbox = {
  console,
  document: {
    createElement: t => new El(t),
    createTextNode: t => textNode(String(t)),
    querySelector: stubFor,
    documentElement: { dataset: {} },
    body: new El("body"),
    execCommand(){},
    get activeElement(){ return ACTIVE_ELEMENT; },
    visibilityState: "visible",
    addEventListener: listen
  },
  /* `length` and `key(i)` are part of the real Storage API and the app uses them: the
     session index scans sibling tp_sess_v1::* keys. Without them the index would come
     back empty here and every date-first assertion below would pass for the wrong
     reason. */
  localStorage: {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      if(PHONE_FULL) throw new Error("QuotaExceededError");
      store.set(k, String(v));
    },
    removeItem: k => store.delete(k),
    clear: () => store.clear(),
    get length(){ return store.size; },
    key: i => [...store.keys()][i] ?? null
  },
  sessionStorage: {
    getItem: k => (tab.has(k) ? tab.get(k) : null),
    setItem: (k, v) => { tab.set(k, String(v)); },
    removeItem: k => tab.delete(k)
  },
  matchMedia: () => ({ matches: false, addEventListener(){}, addListener(){} }),
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  navigator: { onLine: true, clipboard: { writeText: async () => {} } },
  TPAuth: {
    init(){}, subscribe(){ return () => {}; }, canImport(){ return true; }, canAccessCached(){ return true; },
    getState(){ return { status: "authenticated", user: { email: "test@example.invalid", verified: true } }; }
  },
  TPAuthUI: {
    init(){}, open(){}, renderAccount(host){ host.append(textNode("Test account")); },
    handleKeydown(){ return false; }
  },
  /* Only what decides where the programmes are drawn; samples/profiletest.js has the rest. */
  TPProfileUI: { init(options){ this.options = options; }, render(){},
    renderProgramme(host){ this.options.programmes(host); }, libraryNote(){ return null; } },
  /* Consent is given unless a test says otherwise, so the logging tests below see the
     health fields an athlete who consented sees. */
  TPConsent: {
    decision: { action: "given", version: 1, decidedAt: "2026-10-01T06:00:00.000Z" },
    status: "ready", decided: [],
    init(){}, subscribe(){ return () => {}; },
    current(){ return this.decision; },
    getState(){ return { status: this.status, pending: false, error: null }; },
    decide(action, version){
      this.decided.push(action);
      this.decision = { action, version, decidedAt: "2026-10-28T07:00:00.000Z" };
      return this.decision;
    }
  },
  TPPush: {
    state: { support: "off", on: false, busy: false, error: null }, tapped: [],
    init(options){ this.options = options; }, subscribe(fn){ this.listener = fn; return () => {}; },
    getState(){ return this.state; },
    turnOn(){ this.tapped.push("on"); return Promise.resolve({ ok: true }); },
    turnOff(){ this.tapped.push("off"); return Promise.resolve({ ok: true }); }
  },
  window: {
    scrollY: 0, pageYOffset: 0,
    addEventListener: listen,
    scrollTo(x, y){
      this.scrollY = Number(y) || 0; this.pageYOffset = this.scrollY;
    }
  },
  URL: { createObjectURL: () => "blob:x", revokeObjectURL(){} },
  Blob: function(){},
  setTimeout, clearTimeout,
  /* The rest clock arms one repaint interval. Stubbed rather than real: a live interval
     would keep this process alive after the assertions finish, and what is worth testing
     is the arithmetic and the repaint, not the timer. */
  setInterval: () => "rest-tick", clearInterval: () => {},
  fetch: async () => { throw new Error("offline in test"); }
};
/* The real one: every programme action in this file also has to keep the record straight. */
const RECORDS = require("../js/programme-records.js");
const REASONS = require("../js/missed-reasons.js");
sandbox.TPProgrammeRecords = RECORDS.createRecordStore({ auth: sandbox.TPAuth, storage: sandbox.localStorage });
sandbox.TPProgrammeRecords.arrange = RECORDS.arrange;
sandbox.TPProgrammeCounts = require("../js/programme-counts.js");
/* So is the Programme screen: what it is given to draw is the app's half of it. */
sandbox.TPProgrammeUI = require("../js/programme-ui.js").createProgrammeUI(sandbox.document);
sandbox.window = Object.assign(sandbox.window, sandbox);
vm.createContext(sandbox);

/* Load the last inline <script> block. External browser dependencies are tested
   separately and must not make this harness execute a vendored bundle. */
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const blocks = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)]
  .filter(m => !/\bsrc\s*=/.test(m[1]))
  .map(m => m[2]);
if(blocks.length < 2){ console.error("expected two <script> blocks in index.html, found " + blocks.length); process.exit(1); }
/* `function` declarations land on the sandbox global by themselves, but the module
   state is `let`/`const`, which does not. Bind it explicitly rather than loosening
   the app's declarations for the sake of a test. */
const EPILOGUE = `
Object.defineProperties(globalThis, {
  STATE:        {get:()=>STATE,        set:v=>{STATE=v}},
  PROGRAM:      {get:()=>PROGRAM,      set:v=>{PROGRAM=v}},
  SETTINGS:     {get:()=>SETTINGS,     set:v=>{SETTINGS=v}},
  SET_DEFAULTS: {get:()=>SET_DEFAULTS},
  FIELD_DEFS:   {get:()=>FIELD_DEFS},
  NAV_AT:       {get:()=>NAV_AT},
  OVERVIEW_SCROLL: {get:()=>OVERVIEW_SCROLL, set:v=>{OVERVIEW_SCROLL=v}}
  ,APP:          {get:()=>APP}
  ,LS:           {get:()=>LS}
  ,SAMPLE_PROGRAM:{get:()=>SAMPLE_PROGRAM,set:v=>{SAMPLE_PROGRAM=v}}
  ,SCHEDULE:      {get:()=>SCHEDULE,      set:v=>{SCHEDULE=v}}
  ,ACCOUNT_SETTINGS:{get:()=>ACCOUNT_SETTINGS,set:v=>{ACCOUNT_SETTINGS=v}}
  ,ACCOUNT_KEYS:  {get:()=>ACCOUNT_KEYS}
  ,DEVICE_KEYS:   {get:()=>DEVICE_KEYS}
  ,CONSENT_ASKED: {get:()=>CONSENT_ASKED, set:v=>{CONSENT_ASKED=v}}
  ,ACCENTS:       {get:()=>ACCENTS}
  ,SESSION_INDEX: {get:()=>SESSION_INDEX}
  ,LOAD_OPEN:     {set:v=>{LOAD_OPEN=v}}
  ,VIEW:          {get:()=>VIEW,          set:v=>{VIEW=v}}
  ,BACK:          {get:()=>BACK}
  ,HELD:          {get:()=>HELD,          set:v=>{HELD=v}}
});`;
vm.runInContext(blocks[blocks.length - 1] + EPILOGUE, sandbox, { filename: "index.html<script>" });

/* ---------- harness ---------- */
let failures = 0;
function fail(msg){ console.error("  FAIL " + msg); failures++; }
function ok(msg){ console.log("  ok   " + msg); }
function is(actual, expected, msg){
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  a === b ? ok(msg) : fail(`${msg}\n         expected ${b}\n         got      ${a}`);
}
function assert(cond, msg){ cond ? ok(msg) : fail(msg); }

const app = sandbox;
function loadFixture(name){
  store.clear();
  ACTIVE_ELEMENT = null;
  sandbox.window.scrollY = 0; sandbox.window.pageYOffset = 0;
  app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  const prog = JSON.parse(fs.readFileSync(path.join(ROOT, "samples", name), "utf8"));
  app.loadProgram(prog);
  /* Date-first: a programme lands on TODAY, and today may well be a rest day for it —
     these fixtures train Mon/Tue. Claim week 1 day 1, which is exactly what the athlete
     does from the date view's "Doing a different day?", so the tests below have a
     session to log against. The date-resolution path itself is tested on its own. */
  /* Its second exercise is band work, which asks for no load. The logging tests type one, as
     an athlete who tapped "+ load" does. */
  app.LOAD_OPEN = prog.exercises[1].id;
  app.applyClaim(1, prog.meta.days[0]);
  return prog;
}
function loadSynthetic(exercises){
  store.clear();ACTIVE_ELEMENT=null;app.SETTINGS={...app.SET_DEFAULTS};app.VIEW="focus";
  sandbox.window.scrollY=0;sandbox.window.pageYOffset=0;
  const day="Day 1 (Mon) - Circuit test";
  const rows=exercises.map((e,i)=>({id:`w1d1e${i+1}`,week:1,day,name:e.name||`Circuit ${i+1}`,
    sets:e.sets,reps:e.reps,load:e.load||"",rpe:e.rpe||"RPE 7",tempo:"",rest:e.rest||"",
    logHint:e.logHint||"",focus:"",progression:""}));
  app.loadProgram({meta:{schema:"tp-program-2",block:"Circuit fixture",athlete:"Sample",
    athleteId:"sample",weeks:1,version:1,days:[day]},exercises:rows});
  app.applyClaim(1,day);
  return rows;
}
/* Render the current view without asserting anything about layout. */
function cards(){ const m = stubFor("#main"); m.children = []; app.renderMain(); return m.children.filter(n => n.nodeType === 1); }
/* Only the exercise cards — banners are element children of #main too. */
function exCards(){ return cards().filter(c => c.classList.contains("card")); }
/* The check-in lives at the top of the date view. renderCheckin() clears its own host,
   and only fills it when a day is claimed — a rest day holds notes, not a workout. */
function checkinCard(){ stubFor("#checkinHost").children = []; app.renderCheckin();
  return stubFor("#checkinHost").children.find(c => c.nodeType === 1); }
function labelsIn(node){ return node ? node.findAll(n => n.classList.contains("lbl")).map(n => n.text) : []; }
function pips(){ return stubFor("#pips").children.filter(n => n.nodeType === 1); }
/* Log view helpers: the set editor's chips / grid inputs / action buttons live inside
   whichever card is on screen (there is exactly one in focus view). */
function logCardNode(){ app.setView("focus"); return exCards()[0]; }
function setInputs(c){ return c.findAll(n => n.classList.contains("setgrid")).flatMap(g => g.findAll(n => n.tagName === "INPUT")); }
/* One per set: a row for strength work, a chip for rounds. */
function chipsOf(c){ return c.findAll(n => n.classList.contains("setrow")); }
/* Both action rows carry the .setactions class, so this keeps finding every button one
   level deep even though the primary and the quieter actions are now separate rows. */
function actionBtn(c, re){ return c.findAll(n => n.classList.contains("setactions")).flatMap(a => a.children).find(b => re.test(b.text)); }
function buttonOf(c, re){ return c.findAll(n => n.tagName === "BUTTON").find(b => re.test(b.text)); }
function sheetButton(re){ return stubFor("#sheetBody").findAll(n => n.tagName === "BUTTON").find(b => re.test(b.text)); }
/* The question asked after a set ("" when there is none), and answering it. */
function questionIn(c){ const q = c.findAll(n => n.classList.contains("setask"))[0]; return q ? q.getAttribute("aria-label") : ""; }
function answer(c, value){ const q = c.findAll(n => n.classList.contains("setask"))[0];
  q.findAll(n => n.tagName === "BUTTON").find(b => b.text === String(value)).onclick(); }
function chooseRpe(c, value){
  const picker = c.findAll(n => n.classList.contains("pickerbtn"))[0];
  assert(!!picker, "RPE is a picker button, not a keyboard field");
  picker.onclick();
  const choice = sheetButton(new RegExp("^" + String(value).replace(".", "\\.") + "$"));
  assert(!!choice, `RPE picker offers ${value}`);
  choice.onclick();
}
function endExercise(c){
  const open=buttonOf(c,/End after|Skip exercise/);assert(!!open,"an explicit end/skip action is available");
  open.onclick();const confirm=sheetButton(/End after|Skip exercise/);assert(!!confirm,"ending early requires clear confirmation");
  confirm.onclick();
}
function setLabel(c){ const n = c.findAll(x => x.classList.contains("setlabel") && /^Set /.test(x.text))[0]; return n && n.text; }
/* The pain input under `node`, and the text of its range warning ("" while hidden). */
function painInputIn(node){ return node.findAll(n => n.tagName === "INPUT" && n.type === "number" && String(n.getAttribute("max")) === "10")[0]; }
function painWarning(node){ const w = node.findAll(n => n.classList.contains("painwhy"))[0]; return w && !w.hidden ? w.text : ""; }
/* Type into a field WITHOUT re-finding the node afterwards — this is what would catch
   the old bug where oninput rebuilt the container and destroyed the input mid-keystroke. */
function type(inp, v){ inp.value = v; inp.oninput(); }

/* The first date within the next fortnight that this programme does NOT train, so the
   rest-day assertions do not depend on what weekday the suite happens to run on. */
function nonTrainingDate(app, days){
  const trained = new Set(days.map(d => app.parseWeekday(d)));
  let iso = app.todayISO();
  for(let i = 0; i < 14; i++){ if(!trained.has(app.weekdayOf(iso))) return iso;
    iso = app.addDays(iso, 1); }
  return iso;
}

/* ---------- tests ---------- */
console.log("\naccount-first entry and isolated sample storage");
{
  is(app.APP.surface, "profile", "a cold boot lands on the account/profile home");
  assert(stubFor("#workoutView").hidden, "the personal workout is hidden during account entry");

  const personal = loadFixture("program.v2.sample.json");
  const personalJson = store.get("tp_program_v1");
  app.APP.surface = "profile";
  app.SAMPLE_PROGRAM = personal;
  app.openSampleWorkout();
  is(app.APP.source, "sample", "the deliberate sample action opens demo mode");
  assert(!stubFor("#demoBanner").hidden, "sample mode is labelled persistently in the workout header");
  /* The sample trains Mon/Tue, so today is very likely a rest day for it and there is
     no session key until a day is claimed. That is the model, not a gap. */
  app.applyClaim(1, personal.meta.days[0]);
  assert(/^tp_demo_sess_v1::/.test(app.sessionKey()), "sample sessions use their own storage namespace");
  assert(store.has("tp_demo_schedule_v1"), "the sample's block anchor is stored separately too");
  assert(!store.has("tp_schedule_v1") || JSON.parse(store.get("tp_demo_schedule_v1")).anchorMonday,
    "…so opening the sample cannot move a personal block's anchor");
  is(store.get("tp_program_v1"), personalJson, "opening the sample never replaces the cached personal programme");

  app.openProfile();
  is(app.APP.surface, "profile", "the workout can return to profile home");
  app.openCachedWorkout();
  is(app.APP.source, "personal", "the known owner can reopen cached personal training");
  app.applyClaim(1, personal.meta.days[0]);
  assert(/^tp_sess_v1::/.test(app.sessionKey()), "personal sessions retain their existing keys");
  assert(!/^tp_demo_/.test(app.sessionKey()), "personal and sample session keys cannot collide");

  app.openProfile();
  app.acceptProgramImport(personal,true);
  is(app.APP.surface, "profile", "an import started from the profile stays on the profile");
}

console.log("\nauthenticated programme import boundary");
{
  const auth = sandbox.TPAuth;
  assert(app.authCanImport(), "an authenticated account may import a personal programme");
  sandbox.TPAuth = undefined; sandbox.window.TPAuth = undefined;
  assert(!app.authCanImport(), "a missing auth client fails closed instead of bypassing the account gate");
  sandbox.TPAuth = { canImport(){ return false; } }; sandbox.window.TPAuth = sandbox.TPAuth;
  assert(!app.authCanImport(), "a signed-out account may not import a personal programme");
  sandbox.TPAuth = auth; sandbox.window.TPAuth = auth;
}

console.log("\ndevice-first session synchronization boundary");
{
  loadFixture("program.v2.sample.json");
  app.APP.source = "personal";
  const staged = [];
  const programStore = { getActiveIdentity(){ return { id: "program-cloud-id", revision: 1, pending: false }; } };
  const sessionStore = { stage(key, programId, payload){
    staged.push({ key, programId, payload, localAlreadySaved: store.has(key) });
  }};
  sandbox.TPPrograms = programStore; sandbox.window.TPPrograms = programStore;
  sandbox.TPSessions = sessionStore; sandbox.window.TPSessions = sessionStore;
  app.startSession();
  staged.length = 0;
  const session = app.getSession();
  session.session.overall = "Saved locally before cloud staging";
  app.saveSession(session);
  is(staged.length, 1, "a personal autosave stages one cloud snapshot");
  assert(staged[0].localAlreadySaved, "the local session write completes before cloud staging begins");
  is(staged[0].programId, "program-cloud-id", "the snapshot uses the stable programme identity");
  is(staged[0].payload.schema, "tp-session-3", "the cloud payload is the existing export contract");
  is(staged[0].payload.session.overall, "Saved locally before cloud staging",
    "the queued snapshot contains the just-saved keystroke");

  /* Finish, an edit afterwards, and a reopen each reach the account through that snapshot. */
  const sent = () => staged[staged.length - 1].payload.finishedAt;
  is(sent(), "", "a session being logged syncs as not finished");
  app.finishSession();
  const finished = app.getSession().sealedAt;
  assert(!!finished && sent() === finished, "tapping Finish syncs the time it was tapped");
  const edited = app.getSession();
  edited.session.overall = "Typo fixed afterwards";
  app.saveSession(edited);
  is([staged[staged.length - 1].payload.session.overall, sent()], ["Typo fixed afterwards", finished],
    "editing a finished session syncs the edit and keeps the finish time");
  app.confirmReopen();
  sheetButton(/^Reopen day/).onclick();
  is(sent(), "", "reopening the day syncs it as not finished again");
  staged.length = 1;

  app.APP.source = "sample";
  app.saveSession(app.getSession());
  is(staged.length, 1, "sample sessions never cross the personal sync boundary");
  sandbox.TPPrograms = undefined; sandbox.window.TPPrograms = undefined;
  sandbox.TPSessions = undefined; sandbox.window.TPSessions = undefined;
}

console.log("\ntp-program-2 — week-aware filtering");
{
  const prog = loadFixture("program.v2.sample.json");
  assert(app.isV2(), "isV2() true for tp-program-2");
  const perWeek = w => { app.STATE.week = w; return app.dayExercises(); };
  const w1 = perWeek(1), w2 = perWeek(2);
  assert(w1.length > 0, `week 1 has exercises (${w1.length})`);
  is(w1.length, w2.length, "week 1 and week 2 have the same number of exercises");
  assert(w1.every(e => e.week === 1), "week 1 filter returns only week-1 rows");
  assert(w2.every(e => e.week === 2), "week 2 filter returns only week-2 rows");
  const loads = w => perWeek(w).map(e => e.load).join("|");
  assert(loads(1) !== loads(2), "week 2 shows different prescriptions from week 1");
  const total = prog.exercises.filter(e => e.day === app.STATE.day).length;
  assert(w1.length < total, `day-only would have shown ${total}, week filter shows ${w1.length}`);

  /* Discriminating test: select a week beyond the authored rows. On v2 that must show
     "no exercises", never the v1 "apply the progression rule" banner. Running the SAME
     data as v1 must show the progression banner — otherwise this assertion would pass
     with isV2() hard-wired to either value. */
  app.setView("list");
  app.PROGRAM.meta.weeks = 6;                       // selector can reach past the rows
  app.STATE.week = 6;
  const v2banners = cards().filter(c => c.classList.contains("banner")).map(b => b.text);
  assert(!v2banners.some(t => /Week-1 numbers/.test(t)), "no progression banner on a v2 programme");
  assert(v2banners.some(t => /No exercises for week 6/.test(t)), "v2 says the week is empty instead");

  app.PROGRAM.meta.schema = "tp-program-1";         // same rows, v1 semantics
  const v1banners = cards().filter(c => c.classList.contains("banner")).map(b => b.text);
  assert(v1banners.some(t => /Week-1 numbers/.test(t)),
         "the same data read as v1 DOES show the progression banner — the test can fail");
  app.PROGRAM.meta.schema = "tp-program-2";

  /* A row with an unusable week must be reported, not silently dropped. */
  app.STATE.week = 1;
  const victim = app.dayExercises()[0];
  const before = app.dayExercises().length;
  delete victim.week;
  is(app.dayExercises().length, before - 1, "a row with no week drops out of the list");
  const warn = cards().filter(c => c.classList.contains("banner"))
                      .find(b => /no week set/.test(b.text));
  assert(!!warn && warn.text.includes(victim.name), "and the athlete is told which exercise vanished");
  victim.week = 1;
}

console.log("\ntp-program-1 — unchanged day-only behaviour");
{
  loadFixture("program.sample.json");
  app.setView("list");
  assert(!app.isV2(), "isV2() false for tp-program-1");
  const byDay = app.PROGRAM.exercises.filter(e => e.day === app.STATE.day);
  app.STATE.week = 1;
  is(app.dayExercises().length, byDay.length, "week 1 shows every row for the day");
  app.STATE.week = 4;
  is(app.dayExercises().length, byDay.length, "week 4 still shows them — week is ignored in v1");
  const banner = cards().find(c => c.classList.contains("banner"));
  assert(!!banner && /Week-1 numbers/.test(banner.text), "progression banner shown past the authored week");
}

console.log("\nprescribedSets — plain integers, ranges, and prose");
{
  is(app.prescribedSets({ sets: "4" }), 4, "a plain integer is used as-is");
  is(app.prescribedSets({ sets: "99" }), 12, "absurd counts are capped at 12");
  is(app.prescribedSets({ sets: "3-4" }), 3, "a numeric range uses its lower bound");
  is(app.prescribedSets({ sets: "3–4" }), 3, "an en dash range parses the same way");
  is(app.prescribedSets({ sets: "0-4" }), 1, "a lower bound of 0 clamps up to 1");
  is(app.prescribedSets({ sets: "8-10 min" }), 1, "a decorated range is prose, not a range — one set");
  /* "4 rounds" IS four sets, and used to collapse to one. The rule is deliberately tight:
     an integer, whitespace, then a word — which "8-10 min" and "1 + 3" are not. */
  is(app.prescribedSets({ sets: "4 rounds" }), 4, "an integer followed by a word is that many sets");
  is(app.prescribedSets({ sets: "2 rounds" }), 2, "…so a 2-round couplet shows two set slots");
  is(app.prescribedSets({ sets: "1 + 3" }), 1, "arithmetic prose falls back to one set");
  is(app.prescribedSets({ sets: "AMRAP" }), 1, "AMRAP falls back to one set");
  is(app.prescribedSets({ sets: "8 x 2" }), 8, "…but a leading count still wins when there is one");
  is(app.prescribedSets({}), 1, "missing sets falls back to one set");
}

console.log("\nwhat kind of circuit it is");
{
  const fixed={sets:"4 rounds",reps:"200 m row + 15 KB swing + 10 pull-ups"};
  const forTime={sets:"3 rounds for time",reps:"300 m row + 12 KB swing"};
  const amrap={sets:"AMRAP 12",reps:"250 m row + 10 KB swing"};
  const emom={sets:"EMOM 12",reps:"Min 1 row; min 2 KB swing; repeat"};
  const ladder={sets:"21-15-9",reps:"KB swing + burpee"};
  is(app.circuitOf(fixed),{kind:"rounds",target:4,defaultMode:"quick",label:"Rounds"},
    "fixed rounds are tapped off");
  is(app.circuitOf(forTime).target,3,"rounds-for-time keeps its prescribed round count");
  is(app.circuitOf(forTime).defaultMode,"quick","…and is tapped off too");
  is(app.circuitOf(amrap).defaultMode,"final","an AMRAP is one result");
  is(app.circuitOf(emom).minutes,12,"EMOM duration is understood");
  is(app.circuitOf({sets:"12 min AMRAP"}).minutes,12,"duration-first AMRAP wording is understood");
  is(app.circuitOf(ladder).kind,"ladder","descending ladders use the circuit logger");
  is(app.circuitParts(fixed),["200 m row","15 KB swing","10 pull-ups"],
    "composite work is split into a readable movement list");
  is(app.circuitParts({reps:"200 m row, 15 kg KB swing, 10 pull-ups"}),
    ["200 m row","15 kg KB swing","10 pull-ups"],"comma-separated rounds read just as clearly");
  const legacyCircuit=app.blankEntry();legacyCircuit.reps="Time 10:22";legacyCircuit.load="16";
  app.circuitState(legacyCircuit,forTime);app.saveWhole(forTime,legacyCircuit);
  is(legacyCircuit.reps,"Time 10:22","opening the new result editor preserves a legacy circuit headline");

}

console.log("\none conditioning screen");
{
  const entry = ex => app.getSession().entries[ex.id];
  const out = i => app.buildSessionExport().entries[i || 0];
  const press = re => { const b = buttonOf(logCardNode(), re); assert(!!b, `there is a ${re} button`); if(b) b.onclick(); };
  const has = re => !!buttonOf(logCardNode(), re);
  const box = n => logCardNode().findAll(x => x.classList.contains("circuitresult"))[0].findAll(x => x.tagName === "INPUT")[n];
  const fields = () => logCardNode().findAll(x => x.classList.contains("circuitresult")).flatMap(labelsIn);
  const states = () => chipsOf(logCardNode()).filter(x => x.getAttribute("data-state") !== "whole").map(x => x.getAttribute("data-state"));
  const row = re => logCardNode().findAll(x => x.classList.contains("setrow") && x.tagName === "BUTTON").find(x => re.test(x.text));
  const main = () => logCardNode().findAll(x => x.classList.contains("stick"))[0].text;
  const setup = (...rows) => { const made = loadSynthetic(rows); app.sheetClose(); app.STATE.focus = 0; app.STATE.setEdit = null; return made; };
  const round = (set, over) => ({ set, load: "", reps: "As prescribed", rpe: "", painDuring: "", note: "", ...over });
  const said = () => stubFor("#toast").text;

  /* Rounds, one tap each. */
  let [ex] = setup({ sets: "3 rounds", reps: "5 cleans + 15 cal bike", logHint: "Knee pain" }, { sets: "3", reps: "5", name: "Row" });
  assert(!/Logging mode|Quick rounds|Round details|Final result/.test(logCardNode().text), "there is no mode to choose");
  is(states(), ["current", "todo", "todo"], "every planned round has a row");
  assert(!row(/Total time/), "no total time before there is a round");
  is(main(), "Round 1 of 3 done", "the main button says what the tap means");
  press(/^Round 1 of 3 done$/);
  is([entry(ex).sets, out().reps], [[round(1)], "1 round"], "one tap logs one round as prescribed");
  assert(/^\d{4}/.test(app.getSession().lastSetAt), "and starts the rest clock");
  is(questionIn(logCardNode()), "", "nothing is asked between rounds");
  app.goFocus(0);
  is(states(), ["done", "current", "todo"], "a reload mid-circuit comes back to the next round");

  /* A finished round opens its details, and only Save writes them. */
  row(/Round done/).onclick();
  is(fields(), ["Time or split", "Load, if changed", "RPE", "Knee pain", "Note"], "a round opens time, load, effort, pain and note");
  is(box(0).value, "", "'As prescribed' is not shown as if it were a time");
  type(box(0), "1:42"); type(box(1), "62,5"); type(box(3), "felt fine");
  is(entry(ex).sets[0], { ...round(1), edit: entry(ex).sets[0].edit }, "typing does not touch the logged round");
  assert(/changed, not saved/.test(app.statusLine(ex, entry(ex))), "and the list says it is not saved");
  press(/^Cancel$/);
  is(entry(ex).sets, [round(1)], "Cancel really cancels");
  row(/Round done/).onclick();
  type(box(0), "1:42"); type(box(1), "62,5"); chooseRpe(logCardNode(), 8);
  const C = logCardNode(); type(painInputIn(C), "55");
  assert(/0 to 10/.test(painWarning(C)), "an impossible pain score is refused");
  type(painInputIn(C), "3"); press(/^Save round 1$/);
  is(entry(ex).sets, [round(1, { reps: "1:42", load: "62,5", rpe: "8", painDuring: "3" })], "Save keeps them all");
  assert(/1:42 · 62,5 kg · RPE 8 · pain 3/.test(row(/Round done/).text), "and the row says them");
  row(/Round done/).onclick(); type(box(0), ""); press(/^Save round 1$/);
  is(entry(ex).sets[0].reps, "As prescribed", "a cleared time is a round as prescribed again");

  /* The whole circuit: last round, time, effort, pain. */
  press(/^Round 2 of 3 done$/);
  row(/Total time/).onclick(); type(box(0), "9:99");
  is([entry(ex).circuit.time, out().reps], ["", "2 rounds"], "a typed total time is not in the file until it is saved");
  is(app.typedDrafts(app.getSession()).length, 1, "but Finish session asks about it");
  press(/^Cancel$/);
  press(/^Round 3 of 3 done$/);
  is([entry(ex).done, app.STATE.focus, out().reps], [true, 0, "3 rounds"], "the last planned round finishes it, and the screen stays");
  is(main(), "Next: Row", "the next tap moves on");
  assert(/whole circuit/.test(questionIn(logCardNode())), "effort is asked once, for the whole circuit");
  answer(logCardNode(), 7);
  assert(/Knee pain/.test(questionIn(logCardNode())), "then pain, because this exercise tracks it");
  answer(logCardNode(), 2);
  is([questionIn(logCardNode()), out().rpe, out().painDuring], ["", "7", "3"],
    "the answer is the headline effort over a harder round; pain is the highest given");
  is(out().sets[0].rpe, "8", "and the round keeps its own");
  row(/Total time/).onclick(); type(box(0), "11:40"); press(/^Save$/);
  is([out().reps, entry(ex).done], ["3 rounds · 11:40", true], "total time joins the headline and the circuit stays finished");
  row(/Effort/).onclick(); chooseRpe(logCardNode(), 9); press(/^Save$/);
  is(out().rpe, "9", "the whole-circuit effort can be changed later");
  is(JSON.stringify(out()).includes("circuit"), false, "none of the bookkeeping is exported");

  /* Add a round and Reopen are different things. */
  assert(has(/^Add a round$/) && !has(/Reopen/), "with every round done there is only Add a round");
  press(/^Add a round$/);
  is([main(), states()], ["Round 4 of 4 done", ["done", "done", "done", "current"]], "which adds one");
  press(/^Remove$/);
  is([entry(ex).done, states().length], [true, 3], "taking it back leaves the circuit finished");
  press(/^Add a round$/); press(/^Round 4 of 4 done$/);
  is([entry(ex).done, out().reps], [true, "4 rounds · 11:40"], "an extra round can be done");
  logCardNode().findAll(x => x.classList.contains("setrow") && /Round done/.test(x.text))[3].onclick();
  const del = buttonOf(logCardNode(), /^Remove round$/); del.onclick();
  is(entry(ex).sets.length, 4, "removing a finished round takes a second tap"); del.onclick();
  is([entry(ex).sets.length, app.targetSets(ex, entry(ex)), entry(ex).done, out().reps, states().length],
    [3, 3, true, "3 rounds · 11:40", 3], "an extra round comes off whole, and all planned rounds are still finished");

  [ex] = setup({ sets: "4 rounds", reps: "10 swings" }, { sets: "3", reps: "5", name: "Row" });
  press(/^Round 1 of 4 done$/); press(/^Round 2 of 4 done$/);
  press(/^End after 2 of 4$/); sheetButton(/^End after 2 rounds$/).onclick();
  is([entry(ex).done, app.STATE.focus, states()], [true, 0, ["done", "done"]], "ended early, it keeps what was done");
  assert(/whole circuit/.test(questionIn(logCardNode())), "and still asks about it");
  assert(has(/^Reopen circuit$/) && !has(/^Add a round$/), "with rounds left there is only Reopen");
  press(/^Reopen circuit$/);
  is([states(), app.targetSets(ex, entry(ex)), entry(ex).done], [["done", "done", "current", "todo"], 4, true],
    "which brings back the planned rounds and changes nothing");
  press(/^Add a round$/);
  is([states().length, entry(ex).done], [5, false], "an opened circuit takes an extra round straight away");
  press(/^Remove$/);
  is([states().length, entry(ex).done], [2, true], "and taking it off leaves the circuit finished as it was");
  press(/^Reopen circuit$/);
  press(/^Round 3 of 4 done$/);
  is([entry(ex).done, entry(ex).sets.length], [false, 3], "the next round makes it unfinished");
  row(/Round done/).onclick();
  let gone = buttonOf(logCardNode(), /^Remove round$/); gone.onclick(); gone.onclick();
  is([entry(ex).sets.map(r => r.set), entry(ex).done], [[1, 2], true], "a planned round can be removed too, and back at what was finished it is finished");

  [ex] = setup({ sets: "4 rounds", reps: "10 swings" }, { sets: "3", reps: "5", name: "Row" });
  press(/^Skip exercise$/); sheetButton(/^Skip exercise$/).onclick();
  is([entry(ex).done, entry(ex).sets.length, app.STATE.focus], [true, 0, 1], "a skipped circuit logs nothing and moves on");
  app.goFocus(0); press(/^Reopen circuit$/);
  is([states()[0], questionIn(logCardNode())], ["current", ""], "and can be opened again");

  [ex] = setup({ sets: "20 rounds", reps: "5 burpees" });
  is([states().length, app.prescribedSets(ex)], [20, 20], "a long circuit keeps every round it was given");

  /* Rounds for time: rounds, then the time. */
  [ex] = setup({ sets: "2 rounds for time", reps: "300 m row" });
  press(/^Round 1 of 2 done$/); press(/^Round 2 of 2 done$/);
  row(/Total time/).onclick(); type(box(0), "12:34"); press(/^Save$/);
  is([out().reps, out().sets.length], ["2 rounds · 12:34", 2], "rounds for time are tapped off, with the time in the headline");

  /* One result box. */
  const result = (sets, typed, says) => {
    [ex] = setup({ sets, reps: "10 burpees" }, { sets: "3", reps: "5", name: "Row" });
    is(logCardNode().findAll(x => x.classList.contains("circuitresult")).length, 1, `${sets}: one result box`);
    Object.entries(typed).forEach(([i, v]) => type(box(i), v));
    is([out().reps, entry(ex).done], ["", false], `${sets}: nothing is logged by typing`);
    is(app.statusLine(ex, entry(ex)), "Result typed, not logged", `${sets}: and the list says so`);
    is(main(), "Save result · " + says, `${sets}: the button says what it will log`);
    app.goFocus(0);
    is(box(0).value, Object.values(typed)[0], `${sets}: a reload keeps what was typed`);
    press(/^Save result/);
    is([out().reps, out().sets, entry(ex).done, app.STATE.focus], [says, [], true, 0], `${sets}: one tap saves it, with no made-up rounds`);
    assert(/whole circuit/.test(questionIn(logCardNode())), `${sets}: then asks the effort`);
    answer(logCardNode(), 9);
    is(out().rpe, "9", `${sets}: which is the headline effort`);
  };
  result("AMRAP 12", { 0: "4", 1: "12" }, "4 rounds + 12 reps");
  result("10 min EMOM", { 0: "9", 1: "missed last" }, "9 min completed · missed last");
  result("21-15-9", { 0: "8:42", 1: "as prescribed" }, "Time 8:42 · as prescribed");
  result("For time", { 0: "8:42" }, "Time 8:42");
  [ex] = setup({ sets: "AMRAP 12", reps: "10 burpees" });
  type(box(1), "30");
  is(main(), "Save result · 30 reps", "reps short of one full round are not dropped");
  type(box(1), ""); press(/^Save result/);
  is([entry(ex).done, said()], [false, "Add a result or use Skip exercise"], "an empty box saves nothing");

  [ex] = setup({ sets: "AMRAP 12", reps: "10 burpees" }, { sets: "3", reps: "5", name: "Row" });
  press(/load or note/); type(box(3), "shoulder sore"); press(/^Skip exercise$/); sheetButton(/^Skip exercise$/).onclick();
  app.goFocus(0);
  is([entry(ex).done, out().reps, out().notes, has(/^Reopen circuit$/)], [true, "", "shoulder sore", true], "a note survives a skip, without becoming a result");

  /* Changing, and removing, a saved result. */
  result("AMRAP 12", { 0: "4", 1: "12" }, "4 rounds + 12 reps");
  const saved = () => row(/4 rounds \+ 12 reps/);
  saved().onclick();
  is(fields(), ["Rounds", "Extra reps", "RPE", "Knee pain", "Load, if changed", "Note"], "a saved result opens everything about it");
  type(box(0), "5");
  is([out().reps, entry(ex).done], ["4 rounds + 12 reps", true], "a typed change is not the log");
  press(/^Cancel$/); saved().onclick();
  is(box(0).value, "4", "Cancel drops it");
  type(box(0), "5"); type(box(4), "grip went"); PHONE_FULL = true; press(/^Save result/);
  is([out().reps, box(0).value, said()], ["4 rounds + 12 reps", "5", "Result not saved"], "a change the phone could not store stays in the box");
  PHONE_FULL = false; press(/^Save result/);
  is([out().reps, out().notes, out().rpe, entry(ex).done], ["5 rounds + 12 reps", "grip went", "9", true], "Save keeps the rest and stays finished");
  row(/5 rounds/).onclick();
  const rm = buttonOf(logCardNode(), /^Remove result$/); rm.onclick(); rm.onclick();
  is([out().reps, out().rpe, out().notes, entry(ex).done, app.entryState(entry(ex))], ["", "", "grip went", false, "todo"],
    "a result can be removed; the note stays");

  /* Finish session asks about a result typed and not saved. */
  [ex] = setup({ sets: "AMRAP 12", reps: "10 burpees" });
  type(box(0), "6"); app.startSession(); app.VIEW = "focus";
  let went = 0; app.confirmTypedDrafts(() => { went++; }, "after");
  assert(/6 rounds/.test(stubFor("#sheetBody").text), "the prompt names the typed result");
  sheetButton(/^Log it$/).onclick();
  is([went, out().reps, entry(ex).done], [1, "6 rounds", true], "and Log it saves it");
  [ex] = setup({ sets: "3 rounds", reps: "10 swings" });
  press(/^Round 1 of 3 done$/); row(/Round done/).onclick(); type(box(0), "3:40");
  app.confirmTypedDrafts(() => {}, "after");
  assert(/round 1 · Time – → 3:40/.test(stubFor("#sheetBody").text), "a round with no time is not said to have one");
  app.sheetClose();

  /* The Summary fields and the screen cannot overwrite each other. */
  [ex] = setup({ sets: "2 rounds", reps: "10 swings" });
  press(/^Round 1 of 2 done$/);
  const panel = logCardNode().findAll(x => x.classList.contains("tight"))[0].findAll(x => x.tagName === "INPUT");
  type(panel[0], "24"); press(/^Round 2 of 2 done$/);
  is([out().load, out().reps], ["24", "2 rounds"], "a load typed in Summary survives the next round");

  /* The interval timer. */
  [ex] = setup({ sets: "5 rounds", reps: "3 snatches", rest: "EMOM / 60 sec" });
  const timer = () => logCardNode().findAll(x => x.classList.contains("itimer"))[0];
  assert(/EMOM 5 × 1:00/.test(timer().text), "a circuit on a clock has its timer");
  timer().onclick(); const started = entry(ex).timer.startedAt;
  press(/^Round 1 of 5 done$/); press(/^Add a round$/);
  is([entry(ex).timer.startedAt, app.intervalSpec(ex, entry(ex)).rounds], [started, 6], "which runs on through a logged round and follows an added one");

  /* Last time, in the circuit's own words. */
  [ex] = setup({ sets: "AMRAP 12", reps: "10 burpees" });
  const was = app.getSession(), past = app.addDays(app.todayISO(), -7);
  store.set(`tp_sess_v1::${past}::${ex.day}`, JSON.stringify({ ...was, date: past, status: "sealed",
    entries: { [ex.id]: { ...app.blankEntry(), name: ex.name, done: true, reps: "4 rounds + 2 reps", circuit: { mode: "final", rounds: "4", extra: "2" } } } }));
  app.invalidateSessionIndex();
  const last = logCardNode().findAll(x => x.classList.contains("lasttime"))[0];
  assert(!!last && /4 rounds \+ 2 reps/.test(last.text), "last time shows the result, not a blank");
  if(last) last.onclick();
  assert(/4 rounds \+ 2 reps/.test(stubFor("#sheetBody").text), "and so does its popup"); app.sheetClose();

  /* Circuits stored by the three modes, as they are on a phone today. */
  const old = { extra: "", time: "", result: "", minutes: "", load: "", note: "", rounds: "", touched: true };
  const store40 = (ex, e) => { const s = app.getSession();
    s.entries[ex.id] = { done: true, name: ex.name, load: "", reps: "", rpe: "", painDuring: "", notes: "", sets: [],
      draft: app.blankDraft(), summaryAuto: true, setTarget: null, ...e };
    store.set(app.sessionKey(), JSON.stringify(s)); app.invalidateSessionIndex(); app.renderMain(); };
  const same = (what, sets, e, expect) => {
    [ex] = setup({ sets, reps: "10 burpees" }); store40(ex, e);
    const x = out();
    is([x.done, x.load, x.reps, x.rpe, x.painDuring, x.notes, x.sets], [e.done !== false, e.load || "", e.reps, e.rpe || "", e.painDuring || "", e.notes || "", e.sets || []],
      `${what}: exports exactly as it did`);
    expect();
    const y = out();
    is([y.reps, y.rpe, y.painDuring, y.notes, y.sets], [x.reps, x.rpe, x.painDuring, x.notes, x.sets], `${what}: and looking at it changes nothing`);
  };
  same("old quick rounds", "3 rounds", { reps: "3 rounds · 9:58", rpe: "8", painDuring: "2", notes: "ok",
    sets: [round(1), round(2), round(3)], circuit: { ...old, mode: "quick", rounds: 3, time: "9:58", note: "ok" } }, () => {
    is(states(), ["done", "done", "done"], "old quick rounds open as rows");
    assert(/9:58/.test(row(/Total time/).text) && /RPE 8 · pain 2/.test(row(/Effort/).text), "with their time, effort and pain");
    press(/^Add a round$/); press(/^Remove$/); });
  same("old round details", "2 rounds", { load: "16", reps: "2 rounds", rpe: "9", sets: [round(1, { reps: "1:40", load: "16" }), round(2, { reps: "1:50", rpe: "9" })],
    circuit: { ...old, mode: "details", rounds: 2 } }, () => { assert(/1:50 · RPE 9/.test(row(/1:50/).text), "old round details open as rows"); });
  row(/1:40/).onclick(); type(box(0), "1:41"); press(/^Save round 1$/);
  is([out().sets[0].reps, out().load, out().rpe, out().reps], ["1:41", "16", "9", "2 rounds"], "and can still be corrected");
  same("old final result on rounds for time", "3 rounds for time", { load: "50", reps: "3 rounds · 12:34", rpe: "8", notes: "hard",
    circuit: { ...old, mode: "final", rounds: "3", time: "12:34", load: "50", note: "hard" } }, () => {
    assert(!!row(/3 rounds · 12:34/), "an old final result opens as a result, not as empty rounds"); });
  row(/12:34/).onclick(); type(box(1), "12:30"); press(/^Save result/);
  is([out().reps, out().rpe, out().load, out().notes, out().sets], ["3 rounds · 12:30", "8", "50", "hard", []], "and can still be corrected");
  same("old quick rounds of an AMRAP", "AMRAP 12", { reps: "2 rounds", sets: [round(1), round(2)], circuit: { ...old, mode: "quick", rounds: 2 } }, () => {
    is(states(), ["done", "done"], "an AMRAP that was tapped off still shows its rounds"); });
  press(/^Add a round$/);
  is([main(), entry(ex).done, entry(ex).setTarget], ["Round 3 done", true, null], "with no round count, Add a round only opens the next one");
  press(/^Round 3 done$/);
  is([out().reps, entry(ex).done], ["3 rounds", false], "and a tap logs it");
  press(/^End after 3 rounds$/); sheetButton(/^End after 3 rounds$/).onclick();
  is(entry(ex).done, true, "and it can be finished");

  /* Mid-session when the app updates: nothing typed is lost. */
  [ex] = setup({ sets: "3 rounds", reps: "10 burpees" });
  store40(ex, { done: false, reps: "1 round", sets: [round(1)], draft: { ...app.blankDraft(), reps: "1:55", rpe: "8", dirty: true },
    circuit: { ...old, mode: "details", rounds: 1 } });
  is(main(), "Round 2 of 3 done · 1:55 · RPE 8", "a round typed in the old details form is named on the button");
  press(/^Round 2 of 3 done/);
  is(entry(ex).sets[1], round(2, { reps: "1:55", rpe: "8" }), "and logged as typed");
  [ex] = setup({ sets: "AMRAP 12", reps: "10 burpees" });
  store40(ex, { done: false, reps: "4 rounds", rpe: "8", circuit: { ...old, mode: "final", rounds: "4" } });
  is([box(0).value, main()], ["4", "Save result · 4 rounds · RPE 8"], "a result half typed in the old form is still in the box");
  press(/^Save result/);
  is([out().reps, out().rpe], ["4 rounds", "8"], "and saves");
  [ex] = setup({ sets: "AMRAP 12", reps: "10 burpees" });
  store40(ex, { reps: "Time 10:22", load: "16" });
  assert(!!row(/Time 10:22/), "a circuit logged before circuits had a screen keeps its headline");
  row(/Time 10:22/).onclick(); press(/^Save result/);
  is([out().reps, out().load], ["Time 10:22", "16"], "through an edit as well");

  /* An old record says what it said, corrected in Summary or not, opened and saved. */
  const flat = x => [x.done, x.load, x.reps, x.rpe, x.painDuring, x.notes, x.sets];
  const look = re => { const b = row(re); if(b){ b.onclick(); press(/^Cancel$/); } };
  const three = [round(1, { rpe: "9", painDuring: "3", load: "16" }), round(2, { load: "16" }), round(3, { load: "16" })];
  const plain = [round(1), round(2), round(3)];
  const corrected = { load: "24", reps: "3 rounds, scaled to rings", rpe: "7", painDuring: "1", notes: "redone", summaryAuto: false };
  const cleared = { load: "", reps: "", rpe: "", painDuring: "", notes: "", summaryAuto: false };
  [["quick", "3 rounds", plain, { reps: "3 rounds · 9:58", rpe: "8", painDuring: "2", notes: "ok" }, { rounds: 3, time: "9:58", note: "ok" }],
   ["quick", "AMRAP 12", plain, { reps: "3 rounds + 4 reps · 9:58" }, { rounds: 3, extra: "4", time: "9:58" }],
   ["details", "3 rounds", three, { load: "16", reps: "3 rounds", rpe: "9", painDuring: "3" }, { rounds: 3 }],
   ["final", "AMRAP 12", [], { load: "20", reps: "4 rounds + 2 reps", rpe: "8", painDuring: "2", notes: "n" }, { rounds: "4", extra: "2", load: "20", note: "n" }],
   ["final", "3 rounds for time", [], { reps: "3 rounds · 12:34" }, { rounds: "3", time: "12:34" }]
  ].forEach(([mode, sets, rows, e, circuit]) => [["as logged", {}], ["corrected", corrected], ["cleared", cleared]].forEach(([how, over]) => {
    [ex] = setup({ sets, reps: "10 burpees", logHint: "Knee pain" });
    const stored = { done: true, load: "", reps: "", rpe: "", painDuring: "", notes: "", sets: rows, ...e, ...over };
    store40(ex, { ...stored, sets: rows.map(r => ({ ...r })), circuit: { mode, ...old, ...circuit } });
    look(/Total time/); look(/^✓|Round done/); app.saveSession(app.getSession()); app.renderMain();
    is(flat(out()), flat({ ...stored, sets: rows.map(r => round(r.set, r)) }), `an old ${sets} in ${mode} mode, ${how}, still says that once opened and saved`);
  }));
  store40(ex = setup({ sets: "3 rounds", reps: "10 burpees", logHint: "Knee pain" })[0], { load: "16", reps: "3 rounds", rpe: "9", painDuring: "1",
    summaryAuto: false, sets: three.map(r => ({ ...r })), circuit: { ...old, mode: "details", rounds: 3 } });
  assert(/pain 1/.test(row(/Effort/).text), "a corrected pain is the one shown");
  row(/Effort/).onclick(); type(box(0), "9:58"); press(/^Save$/);
  is([out().reps, out().painDuring], ["3 rounds · 9:58", "1"], "and a new total time leaves it alone");
  row(/Round done|16 kg/).onclick(); type(painInputIn(logCardNode()), "5"); press(/^Save round 1$/);
  is(out().painDuring, "5", "until a pain score is given again: then the worst is the headline");

  /* Typed in Summary, it stays until the same thing is answered again. */
  const summary = c => c.findAll(x => x.classList.contains("tight"))[0].findAll(x => x.tagName === "INPUT");
  const noteBox = c => c.findAll(x => x.tagName === "TEXTAREA")[0];
  const inBox = c => c.findAll(x => x.classList.contains("circuitresult"))[0].findAll(x => x.tagName === "INPUT");
  const tap = (c, re) => buttonOf(c, re).onclick();
  const more = c => { const b = buttonOf(c, /load or note/); if(b) b.onclick(); return c; };
  const open = (c, re, n) => c.findAll(x => x.classList.contains("setrow") && x.tagName === "BUTTON").filter(x => re.test(x.text))[n || 0].onclick();
  const removeRound = (c, n) => { open(c, /Round done/, n); const b = buttonOf(c, /^Remove round$/); b.onclick(); b.onclick(); };
  let c;
  [ex] = setup({ sets: "2 rounds", reps: "10 swings", logHint: "Knee pain" });
  press(/^Round 1 of 2 done$/); press(/^Round 2 of 2 done$/);
  c = logCardNode(); type(summary(c)[1], "2 rounds, scaled"); answer(c, 8);
  is([out().reps, out().rpe], ["2 rounds, scaled", "8"], "a typed Result survives the effort answer");
  type(summary(c)[0], "24"); type(summary(c)[2], "2");
  is([out().reps, out().load, out().painDuring], ["2 rounds, scaled", "24", "2"], "and a load and pain typed beside it");
  open(c, /Total time/); type(inBox(c)[0], "9:00"); tap(c, /^Save$/);
  is(out().reps, "2 rounds, scaled · 9:00", "a total time is added to it");
  open(c, /Total time/); type(inBox(c)[0], "9:30"); tap(c, /^Save$/);
  is(out().reps, "2 rounds, scaled · 9:30", "and changed in it");
  [ex] = setup({ sets: "AMRAP 12", reps: "10 swings" });
  c = logCardNode(); type(inBox(c)[0], "4"); tap(c, /^Save result/); type(summary(c)[1], "4 rounds + 3, scaled"); answer(c, 8);
  is([out().reps, out().rpe], ["4 rounds + 3, scaled", "8"], "the same on a result");

  /* The result box and Summary on one card. */
  [ex] = setup({ sets: "AMRAP 12", reps: "10 swings" });
  c = more(logCardNode()); type(inBox(c)[0], "4"); type(inBox(c)[3], "grip went"); tap(c, /^Save result/);
  is(noteBox(c).value, "grip went", "a note saved in the box is in Summary too");
  type(noteBox(c), noteBox(c).value + ", hot");
  is(out().notes, "grip went, hot", "so typing there adds to it");
  [ex] = setup({ sets: "AMRAP 12", reps: "10 swings" });
  c = more(logCardNode()); type(inBox(c)[0], "4"); type(inBox(c)[3], "grip went");
  type(noteBox(c), "hot"); type(summary(c)[0], "24");
  is([inBox(c)[3].value, entry(ex).circuit.edit.note, out().notes], ["grip went", "grip went", "hot"], "Summary does not replace what is typed in the box");
  is([inBox(c)[2].value, main()], ["24", "Save result · 4 rounds · 24 kg · note"], "and shows in a field of the box not typed in");
  tap(c, /^Save result/);
  is([out().notes, out().load], ["hot · grip went", "24"], "Save keeps both notes, and the load");
  is(noteBox(c).value, "hot · grip went", "and Summary shows them");
  open(c, /4 rounds/); type(inBox(c)[4], "hot · grip went again"); tap(c, /^Save result/);
  is(out().notes, "hot · grip went again", "a note changed in one place only is simply changed");
  open(c, /4 rounds/); type(inBox(c)[4], "x"); type(noteBox(c), "y"); app.confirmTypedDrafts(() => {}, "after");
  assert(/Note y → y · x/.test(stubFor("#sheetBody").text), "Finish says what both will become"); app.sheetClose();

  /* The button logs what it says, whatever the headline was. */
  [ex] = setup({ sets: "AMRAP 12", reps: "10 swings" });
  store40(ex, { done: false, circuit: { ...old, mode: "final", extra: "30" } });
  is(main(), "Save result · 30 reps", "an older build's extra reps on their own are in the box");
  press(/^Save result/);
  is([out().reps, out().done], ["30 reps", true], "and Save logs them as they stand");
  type(summary(c = logCardNode())[1], ""); answer(c, 8); app.renderMain();
  row(/RPE 8/).onclick();
  is(main(), "Save result · 30 reps · RPE 8", "a headline cleared in Summary is offered again");
  press(/^Save result/); is(out().reps, "30 reps", "and logged again");
  type(summary(logCardNode())[1], "30 reps, scaled"); app.renderMain(); row(/scaled/).onclick();
  is(main(), "Save result · 30 reps, scaled · RPE 8", "a typed one is named on the button");
  press(/^Save result/); is(out().reps, "30 reps, scaled", "and stays");
  row(/scaled/).onclick(); type(box(1), "31");
  is(main(), "Save result · 31 reps · RPE 8", "until the result itself is changed");
  press(/^Save result/); is(out().reps, "31 reps", "which replaces it");
  [ex] = setup({ sets: "AMRAP 12", reps: "10 swings" });
  c = logCardNode(); type(summary(c)[1], "5 rounds, scaled");
  const save = buttonOf(c, /^Save result/);
  is(save.text, "Save result · 5 rounds, scaled", "a Result typed in Summary first is named too");
  save.onclick(); is([out().reps, out().done], ["5 rounds, scaled", true], "and Save logs it");

  /* A total time in a typed headline is a value of its own, wherever it stands. */
  const timed = (head, ...steps) => {
    [ex] = setup({ sets: "2 rounds", reps: "10 swings" }); press(/^Round 1 of 2 done$/); press(/^Round 2 of 2 done$/);
    const set = v => { row(/Total time/).onclick(); type(box(0), v); press(/^Save$/); };
    if(head.first) set(head.first);
    type(summary(logCardNode())[1], head.says || head);
    steps.forEach(([v, says]) => { set(v); is(out().reps, says, `"${head.says || head}", total time ${v || "cleared"}`); });
  };
  timed("2 rounds, 15 cal each", ["15", "2 rounds, 15 cal each · 15"], ["16", "2 rounds, 15 cal each · 16"], ["", "2 rounds, 15 cal each"]);
  timed("2 rounds @ 12 kg", ["2", "2 rounds @ 12 kg · 2"]);
  timed("2 rounds, 15:00 cap", ["5:00", "2 rounds, 15:00 cap · 5:00"]);
  timed("2 rounds in 5:00", ["5:00", "2 rounds in 5:00"], ["5:30", "2 rounds in 5:30"]);
  timed({ first: "5:00", says: "2 rounds · 5:00, scaled" }, ["5:30", "2 rounds · 5:30, scaled"], ["", "2 rounds, scaled"], ["6:00", "2 rounds, scaled · 6:00"]);
  timed({ first: "5:00", says: "2 rounds (5:00), scaled" }, ["5:30", "2 rounds (5:30), scaled"], ["", "2 rounds, scaled"]);
  timed({ first: "5:00", says: "2 rounds (5:00, rx)" }, ["", "2 rounds (rx)"]);
  timed({ first: "5", says: "5 · 1,5 kg, 5,5 m" }, ["6", "6 · 1,5 kg, 5,5 m"], ["", "1,5 kg, 5,5 m"]);

  /* A finished lift the programme has since made a circuit. */
  [ex] = setup({ sets: "3 rounds", reps: "300 m row" });
  store40(ex, { load: "60", reps: "8", sets: [round(1, { load: "60", reps: "8", edit: { load: "62", reps: "8", rpe: "", painDuring: "", note: "" } })], circuit: null });
  went = 0; app.confirmTypedDrafts(() => { went++; }, "after"); sheetButton(/^Save it$/).onclick();
  is([went, out().sets[0].load, out().load, out().reps], [1, "62", "62", "8"], "its unsaved change is saved when the session is finished");

  /* Looking at the whole circuit, then removing a round, is not a change to it. */
  [ex] = setup({ sets: "3 rounds", reps: "10 swings" }, { sets: "3", reps: "5", name: "Row" });
  press(/^Round 1 of 3 done$/); press(/^Round 2 of 3 done$/);
  c = logCardNode(); open(c, /Total time/); removeRound(c, 1);
  assert(!/changed, not saved/.test(c.text), "no false 'changed, not saved'");
  is([app.typedDrafts(app.getSession()).length, main(), out().reps], [0, "Round 2 of 3 done", "1 round"], "nothing for Finish to ask, and the next round is next");

  /* With no round left there is nothing for a time or an effort to be about. */
  [ex] = setup({ sets: "1 round", reps: "10 swings" }, { sets: "3", reps: "5", name: "Row" });
  press(/^Round 1 of 1 done$/); answer(logCardNode(), 9); row(/Total time/).onclick(); type(box(0), "11:40"); press(/^Save$/);
  removeRound(logCardNode(), 0);
  is([flat(out()), app.entryState(entry(ex))], [[false, "", "", "", "", "", []], "todo"], "removing the only round takes its total time and effort with it");
  assert(/time and effort/.test(said()), "and says so");
  press(/^Skip exercise$/); sheetButton(/^Skip exercise$/).onclick();
  is(flat(out()), [true, "", "", "", "", "", []], "a skip after that exports a skip");

  /* A lift is not compared with a circuit of the same name. */
  [ex] = setup({ sets: "3", reps: "8", name: "Sled push" });
  const now = app.getSession(), before = (days, day, e) => { const date = app.addDays(app.todayISO(), -days);
    store.set(`tp_sess_v1::${date}::${day}`, JSON.stringify({ ...now, day, date, week: 1, status: "sealed",
      entries: { zz: { ...app.blankEntry(), name: "Sled push", done: true, ...e } } })); };
  before(14, "Other A", { reps: "3x8", load: "60", sets: [round(1, { load: "60", reps: "8" })] });
  before(3, "Other B", { reps: "Time 8:42", circuit: { ...old, mode: "final", time: "8:42" } });
  app.invalidateSessionIndex();
  is([/60 × 8/.test((logCardNode().findAll(x => x.classList.contains("lasttime"))[0] || {}).text), setInputs(logCardNode())[0].value], [true, "60"],
    "a newer circuit result does not hide a lift's last time, or its load");

  /* An AMRAP of twelve minutes is not a plan of twelve rounds. */
  [ex] = setup({ sets: "12 min AMRAP", reps: "10 burpees" });
  store40(ex, { reps: "2 rounds", sets: [round(1), round(2)], circuit: { ...old, mode: "quick", rounds: 2 } });
  assert(has(/^Add a round$/) && !buttonOf(logCardNode(), /^Add a round$/).hidden, "an old one tapped off in rounds can still take another");
  press(/^Add a round$/); press(/^Round 3 done$/);
  is(out().reps, "3 rounds", "and logs it");

  /* A note is not a result. */
  [ex] = setup({ sets: "AMRAP 12", reps: "10 swings" });
  more(logCardNode()); type(box(3), "shoulder"); app.confirmTypedDrafts(() => {}, "after");
  assert(/Note – → shoulder/.test(stubFor("#sheetBody").text), "Finish names a note on its own as a note");
  sheetButton(/^Save it$/).onclick();
  is([out().done, out().notes], [false, "shoulder"], "and saves it without calling the circuit done");

  /* Finished in an older build, which knows only the flat effort, then opened here again. */
  [ex] = setup({ sets: "3 rounds", reps: "10 swings" });
  press(/^Round 1 of 3 done$/); row(/Total time/).onclick(); type(box(0), "5:00"); press(/^Save$/);
  { const s = app.getSession(); Object.assign(s.entries[ex.id], { rpe: "8", done: true });
    store.set(app.sessionKey(), JSON.stringify(s)); app.invalidateSessionIndex(); app.renderMain(); }
  assert(/RPE 8/.test(row(/Effort/).text), "its effort is shown");
  row(/Total time/).onclick(); type(box(0), "5:10"); press(/^Save$/);
  is([out().reps, out().rpe], ["1 round · 5:10", "8"], "and a new total time keeps it");
}

console.log("\nmetricOf — the reps field is whatever the exercise measures");
{
  /* The reported bug: the field was inputmode="numeric", a digits-only keypad on iOS, so
     a 45-second hold could not be typed at all. Two prescriptions in five in the real
     programme are a duration, a distance or prose. */
  const m = reps => app.metricOf({ reps });
  const shape = reps => { const x = m(reps); return [x.label, x.unit, x.inputmode]; };
  is(shape("45 sec"), ["Hold", "s", "decimal"], "seconds become a Hold in s");
  is(shape("45s"), ["Hold", "s", "decimal"], "…with or without the space");
  is(shape("8-10 min"), ["Time", "min", "decimal"], "minutes become Time in min, not metres");
  is(shape("20 m"), ["Dist", "m", "decimal"], "a bare m is metres");
  is(shape("15/12 cal"), ["Work", "cal", "decimal"], "calories are their own metric");
  is(shape("4"), ["Reps", "", "numeric"], "a plain count keeps the fast numeric keypad");
  is(shape("4-6"), ["Reps", "", "numeric"], "…and so does a range");
  is(shape("6/side"), ["Reps", "", "numeric"], "per-side work is still a rep count");
  is(shape("20-30 sec/side"), ["Hold", "s", "decimal"], "…and a per-side hold is still a hold");
  /* The unit lives in the label, not as an overlay inside the field: "min" plus "8-10"
     does not fit a 68px column, and it clipped the value. */
  is(m("8-10 min").fieldLabel, "Time (min)", "the field label carries the unit");
  is(m("4").fieldLabel, "Reps", "…and says nothing extra when there is no unit");
  assert(m("15/12 cal").fieldLabel.length <= 10,
     `every field label stays short enough not to wrap a 68px column (got ${JSON.stringify(m("15/12 cal").fieldLabel)})`);
  /* Composite prose is tested FIRST, or this reads as a 45-second hold. */
  is(shape("45 sec hard / 75 sec easy"), ["Result", "", "text"],
     "an interval prescription is prose, and gets the full keyboard");
  is(shape("5 TnG power cleans + 15/12 cal bike"), ["Result", "", "text"],
     "…as does anything with arithmetic in it");
  is(shape(""), ["Reps", "", "text"],
     "no prescription at all never gets a digits-only keypad — that is the whole bug");
  is(m("45 sec").placeholder, "45", "the placeholder is the prescription, minus the unit");
  is(m("8-10 min").placeholder, "8-10", "…range and all");
  is(m("5 TnG power cleans + 15/12 cal bike").placeholder, "result",
     "…but prose gets a generic word, not a prescription clipped mid-syllable");
  is(m("45 sec hard / 75 sec easy").autocap, "sentences", "free text keeps capitalisation");
  is(m("4").autocap, "off", "…and a number never does");

  /* The value carries its unit into the derived summary, so "3x45" can't be read as
     45 reps. Still a plain string, still exactly what was typed plus a suffix. */
  const rows = n => Array.from({ length: n }, () => ({ load: "", reps: "45", rpe: "", painDuring: "", note: "" }));
  is(app.deriveReps(rows(3), "s"), "3x45s", "three 45-second holds derive as 3x45s");
  is(app.deriveReps(rows(3)), "3x45", "…and with no unit, exactly as before");
  is(app.deriveReps(rows(1), "s"), "45s", "a single hold is never prefixed 1x");
}

console.log("\nderiving the flat summary from sets[]");
{
  const rows = (...loads) => loads.map(load => ({ load, reps: "", rpe: "", painDuring: "", note: "" }));
  is(app.deriveSummary(rows("100", "80", "80")).load, "80", "the more common load wins");
  is(app.deriveSummary(rows("100", "80")).load, "100", "a tie prefers the heavier value, not the later one");
  is(app.deriveSummary(rows("100", "", "")).load, "100", "blank rows are ignored, not counted as ties");
  is(app.deriveSummary([]).load, "", "no sets logged — empty, not fabricated");
  is(app.deriveSummary([]).rpe, "", "…and never a fabricated RPE of 0");

  const repsRows = reps => reps.map(r => ({ load: "", reps: r, rpe: "", painDuring: "", note: "" }));
  is(app.deriveReps(repsRows(["4", "4", "4"])), "3x4", "uniform reps collapse to N x reps");
  is(app.deriveReps(repsRows(["4"])), "4", "a single set is never prefixed 1x");
  is(app.deriveReps(repsRows(["4", "4", "3"])), "4/4/3", "differing reps are joined, not collapsed");
  is(app.deriveReps(repsRows(["4", "4", ""])), "4/4/-", "a hole is shown as a dash, never dropped silently");
  is(app.deriveReps(repsRows(["", "", ""])), "", "nothing logged — empty");

  const rpeRows = vals => vals.map(rpe => ({ load: "", reps: "", rpe, painDuring: "", note: "" }));
  is(app.deriveSummary(rpeRows(["7", "7.5"])).rpe, "7.5", "the higher RPE wins, and a half point survives");
  is(app.deriveSummary(rpeRows(["7-8"])).rpe, "7-8", "prose RPE that fails to parse is kept as-is, never NaN");

  const painRows = vals => vals.map(painDuring => ({ load: "", reps: "", rpe: "", painDuring, note: "" }));
  is(app.deriveSummary(painRows(["1", "3", "2"])).painDuring, "3", "the highest pain score wins");
  is(app.deriveSummary(painRows(["", "", ""])).painDuring, "", "no pain logged — empty, not zero");
}

console.log("\ndecimal commas are read as decimals, and other commas are not");
{
  [["62,5", 62.5], ["62.5", 62.5], [" 62,5 kg", 62.5], ["62,25", 62.25], ["7,5", 7.5], ["0,125", 0.125],
   [",5", 0.5], ["-12,5", -12.5], ["62,", 62], ["7,5-8", 7.5],
   ["1,000", 1000], ["1,250 kg", 1250], ["1,000.5", 1000.5],
   ["60, 65, 70", 60], ["60,65,70", 60], ["5,3,1", 5], ["80,100", 80], ["100,110", 100], ["62,5, 65, 67,5", 62.5],
   ["100", 100], ["", null], ["BW+20", null], ["heavy", null], [null, null]
  ].forEach(([typed, n]) => is(app.parseNum(typed), n, `${JSON.stringify(typed)} is read as ${n}`));

  const col = (k, vals) => vals.map(v => ({ load: "", reps: "", rpe: "", painDuring: "", note: "", [k]: v }));
  is(app.deriveSummary(col("load", ["62", "62,5"])).load, "62,5", "a comma load wins a tie by its real weight, shown as typed");
  is(app.deriveSummary(col("load", ["62,5", "70", "70", "62.5", "62,5"])).load, "62,5",
     "62,5 and 62.5 count as the same load");
  is(app.deriveSummary(col("rpe", ["7", "7,5"])).rpe, "7,5", "and a comma RPE is compared by its half point");
  is(app.heaviestSet(col("load", ["62", "62,5"])).load, "62,5", "the top set last time sees the half kilo");
  is(app.summaryText({ load: "62,5", sets: col("load", ["62,5", "62.5"]) }), "62,5",
     "the same load typed two ways is not shown as a change");
  is(app.summaryText({ sets: col("painDuring", ["4", "10", "2"]) }), "knee pain 10/10",
     "with no headline pain, the worst set is shown, by number and not by spelling");

  loadFixture("program.v2.sample.json");
  app.STATE.week = 1; app.STATE.focus = 1; app.STATE.setEdit = null;
  const ex = app.dayExercises()[1];
  type(setInputs(logCardNode())[0], "62,5");
  actionBtn(logCardNode(), /Log set 1/).onclick();
  const out = app.buildSessionExport().entries.find(x => x.exercise === ex.name);
  is([app.getSession().entries[ex.id].sets[0].load, out.sets[0].load, out.load], ["62,5", "62,5", "62,5"],
     "what was typed is saved and exported unchanged");
}

console.log("\nlogging one set at a time — the commit flow");
{
  loadFixture("program.v2.sample.json");
  app.STATE.week = 1;
  const ex = app.dayExercises().slice().sort((a, b) => app.prescribedSets(b) - app.prescribedSets(a))[0];
  const n = app.prescribedSets(ex);
  assert(n >= 3, `chose "${ex.name}" with ${n} prescribed sets`);
  app.STATE.focus = app.dayExercises().indexOf(ex);
  app.STATE.setEdit = null;

  const card = () => logCardNode();
  let C = card();
  is(chipsOf(C).length, n, `${n} set chips shown before anything is logged`);
  assert(/^Log set 1 · /.test(actionBtn(C, /Log set/).text), "the primary button names the set");

  /* Rendering a never-touched exercise creates its entry in memory only (exactly like
     the old exerciseCard did) — nothing is persisted until a save happens, so read
     tolerantly here rather than assuming the key already exists in storage. */
  const stored = () => { const e = app.getSession().entries[ex.id]; return e || app.blankEntry(); };
  is(stored().sets.length, 0, "nothing committed yet");

  /* Type into set 1's fields and hold the same node — this is exactly the old bug: a
     keystroke that rebuilds its own container destroys the input being typed into. */
  let inputs = setInputs(C);
  const loadInp = inputs[0];
  type(loadInp, "100");
  assert(setInputs(C)[0] === loadInp, "typing a character does not replace the input node");
  type(inputs[1], "4");
  is(actionBtn(C, /Log set/).text, "Log set 1 · 100 kg × 4", "…and says exactly what it will log, as it is typed");
  actionBtn(C, /Log set 1/).onclick();
  answer(card(), "9");

  is(stored().sets.length, 1, "committing appends one row");
  is(stored().sets[0], { set: 1, load: "100", reps: "4", rpe: "9", painDuring: "", note: "" },
     "the committed row carries what was typed");
  C = card();
  is(stored().draft.load, "100", "the next draft seeds from the set just committed");
  is(actionBtn(C, /Log set/).text, "Log set 2 · 100 kg × 4", "the button now reads Log set 2");
  assert(!!buttonOf(C, /End after 1 of/), "partial work has an explicit End-after action");

  /* Commit the rest without changing anything — a confirmed set that matches the one
     before it is still a set that was performed, and must still be exported. */
  while(stored().sets.length < n-1)actionBtn(card(), /Log set/).onclick();
  const originalIndex=app.STATE.focus;
  actionBtn(card(), /^Log set/).onclick();
  is(stored().sets.length, n, `all ${n} prescribed sets committed`);
  is(stored().sets[n - 1].load, "100", "an unedited commit keeps following the seed — it is still a real set");
  is(stored().done, true, "the final planned set completes the exercise");
  is(app.STATE.focus, originalIndex, "the final planned set leaves the screen where it is");
  const nextEx=app.dayExercises()[originalIndex+1];
  is(actionBtn(card(), /^Next/).text, "Next: " + nextEx.name, "…and the main button names the next exercise");
  assert(/Exercise complete/.test(stubFor("#toast").text), "completion says so");
  is(stubFor("#toast").findAll(n => n.tagName === "BUTTON").length, 0, "…with nothing to tap on the message");
  actionBtn(card(), /^Next/).onclick();
  is(app.STATE.focus, originalIndex+1, "…which moves on when it is tapped");
  const nextCard=card();
  type(setInputs(nextCard)[0],"keep me");
  app.goFocus(originalIndex);
  actionBtn(card(),/^Add a set$/).onclick();
  is(app.getSession().entries[nextEx.id].draft.load,"keep me","Add a set, on the exercise itself, leaves the next one's typing alone");

  /* Every new draft seeds forward from the set just committed — that is the whole
     point, so logging another set past the prescribed count costs one tap, not four. */
  const before2 = stored().sets.length;
  app.goFocus(originalIndex);
  const c2=card();
  is(setInputs(c2).map(i => i.value).some(Boolean), true, "the extra-set draft is seeded from the last commit, not blank");
  actionBtn(c2, /^Log set/).onclick();
  is(stored().sets.length, before2 + 1, "logging another set after the prescribed count still works");

  /* Every planned set logged but not finished — reachable by reopening, or by a session
     stored by an older build. The editor must offer Finish, never invent set N+1. */
  const s3 = app.getSession();
  s3.entries[ex.id].done = false;
  app.saveSession(s3);
  app.goFocus(originalIndex);
  const logged = stored().sets.length;
  let C3 = card();
  is(setInputs(C3).length, 0, "planned sets reached: no draft fields");
  assert(!/Set \d+ of/.test(C3.text), "…and no 'Set N+1 of N+1' label");
  is(chipsOf(C3).length, logged, "…and no chip beyond the logged sets");
  assert(/All \d+ planned sets logged/.test(C3.text), "…it says the plan is complete instead");
  actionBtn(C3, /^Add a set$/).onclick();
  C3 = card();
  is(setInputs(C3).length > 0, true, "Add a set opens a draft");
  assert(/^Log set/.test(actionBtn(C3, /^Log set/).text), "…for exactly one set more than logged");

  /* Committing an entirely empty draft must be a no-op, not a phantom set. The only way
     to get an empty draft is if the athlete clears every field by hand — simulate that
     directly rather than through the UI, since a fresh draft is never blank on its own. */
  const s4 = app.getSession();
  s4.entries[ex.id].draft = { ...app.blankDraft(), edited: { load: true, reps: true } };
  app.saveSession(s4);
  app.goFocus(originalIndex);
  actionBtn(card(), /^Log set/).onclick();
  is(stored().sets.length, logged, "committing a wholly empty draft does nothing");

  /* Planned sets all logged but not finished: Next finishes it and moves on. */
  s4.entries[ex.id].setTarget = logged;
  app.saveSession(s4);
  app.goFocus(originalIndex);
  actionBtn(card(), /^Next/).onclick();
  is(stored().done, true, "Next marks the exercise done");
  is(stored().sets.length, logged, "…without adding a set");
  is(app.STATE.focus, originalIndex + 1, "…and advances to the next exercise");
}

console.log("\nediting and deleting a committed set");
{
  loadFixture("program.v2.sample.json");
  app.STATE.week = 1;
  const ex = app.dayExercises()[1];
  app.STATE.focus = 1;
  const s = app.getSession();
  const e = (s.entries[ex.id] = { done: false, load: "", reps: "", rpe: "", painDuring: "", notes: "",
    sets: [
      { set: 1, load: "100", reps: "4", rpe: "9", painDuring: "", note: "too heavy" },
      { set: 2, load: "80",  reps: "4", rpe: "7", painDuring: "", note: "" },
      { set: 3, load: "80",  reps: "4", rpe: "7", painDuring: "", note: "" }
    ],
    draft: { load: "80", reps: "4", rpe: "7", painDuring: "", note: "" }, summaryAuto: true, setTarget: 4 });
  app.applyDerivedSummary(e);
  app.saveSession(s);

  let C = logCardNode();
  is(chipsOf(C).map(c => c.getAttribute("data-state")), ["done", "done", "done", "current"],
     "three committed chips, the fourth (draft) is current");

  /* Tap chip 1 to edit it. */
  chipsOf(C)[0].onclick();
  C = logCardNode();
  is(app.STATE.setEdit, 0, "tapping a committed chip opens it for editing");
  chooseRpe(C, "8.5");
  C = logCardNode();
  is(app.getSession().entries[ex.id].sets[0].rpe, "9", "an unsaved edit leaves the committed row alone");
  is(app.getSession().entries[ex.id].draft.load, "80", "…and the draft is untouched while editing");

  actionBtn(C, /Save set 1/).onclick();
  is(app.STATE.setEdit, null, "saving returns to the draft");
  is(app.getSession().entries[ex.id].sets[0],
     { set: 1, load: "100", reps: "4", rpe: "8.5", painDuring: "", note: "too heavy" },
     "…and Save writes the edit into the row, with no bookkeeping left on it");
  is(app.getSession().entries[ex.id].load, "80", "the flat summary follows the edit (80 is now the mode of 80,80,80)");

  /* Re-open, then Cancel must leave the edit exactly where it was. */
  C = logCardNode();
  chipsOf(C)[0].onclick();
  C = logCardNode();
  actionBtn(C, /Cancel/).onclick();
  is(app.STATE.setEdit, null, "Cancel also returns to the draft");
  is(app.getSession().entries[ex.id].sets[0].rpe, "8.5", "…without discarding what was already saved");

  /* Delete requires two taps. */
  C = logCardNode();
  chipsOf(C)[1].onclick();
  C = logCardNode();
  const del = actionBtn(C, /Delete set/);
  del.onclick();
  is(app.getSession().entries[ex.id].sets.length, 3, "one tap on Delete destroys nothing");
  assert(/Tap again/.test(del.text), "it arms and says so");
  del.onclick();
  is(app.getSession().entries[ex.id].sets.length, 2, "the second tap deletes");
  is(app.getSession().entries[ex.id].sets.map(r => r.set), [1, 2], "the remaining sets renumber from 1");
  is(app.STATE.setEdit, null, "deleting returns to the draft rather than an edit for a row that moved");
}

console.log("\nCancel restores a logged set, and an unsaved edit is neither lost nor exported");
{
  const setup = () => {
    loadFixture("program.v2.sample.json");
    app.STATE.week = 1; app.STATE.focus = 1; app.STATE.setEdit = null;
    const ex = app.dayExercises()[1];
    type(setInputs(logCardNode())[0], "80"); type(setInputs(logCardNode())[1], "8");
    actionBtn(logCardNode(), /Log set 1/).onclick();
    actionBtn(logCardNode(), /Log set 2/).onclick();
    chipsOf(logCardNode())[0].onclick();
    return ex;
  };
  const entry = ex => app.getSession().entries[ex.id];
  const exported = ex => app.buildSessionExport().entries.find(x => x.exercise === ex.name);
  /* What a killed PWA comes back to: storage, and none of the runtime state. */
  const reload = () => { app.STATE.setEdit = null; app.invalidateSessionIndex(); };

  let ex = setup();
  const before = JSON.stringify(entry(ex).sets.map(r => r.load)), flat = entry(ex).load;
  let C = logCardNode();
  type(setInputs(C)[0], "999");
  is(JSON.stringify(entry(ex).sets.map(r => r.load)), before, "typing in an edit does not touch the logged set");
  is(entry(ex).load, flat, "…or the flat summary");
  is([exported(ex).load, exported(ex).sets.map(r => r.load)], [flat, ["80", "80"]], "…or the export");
  assert(!JSON.stringify(exported(ex)).includes("999"), "…anywhere in it");
  actionBtn(C, /Cancel/).onclick();
  is(entry(ex).sets[0], { set: 1, load: "80", reps: "8", rpe: "", painDuring: "", note: "" },
     "Cancel puts back exactly what was logged");
  is(app.STATE.setEdit, null, "…and returns to the draft");

  ex = setup();
  type(setInputs(logCardNode())[0], "999");
  reload();
  C = logCardNode();
  is(setInputs(C)[0].value, "999", "after a reload the half-typed edit is still on screen");
  assert(!!actionBtn(C, /Save set 1/), "…as an edit of that set, not as a new one");
  assert(C.findAll(n => n.classList.contains("copiedtag") && !n.hidden).some(n => /not saved/.test(n.text)),
    "…and says it is not saved");
  is(app.statusLine(ex, entry(ex)).includes("set 1 changed, not saved"), true, "Overview says so too");
  actionBtn(C, /Cancel/).onclick();
  is(entry(ex).sets[0].load, "80", "Cancel after a reload still restores the logged value");
  reload();
  assert(!actionBtn(logCardNode(), /Save set/), "…and the discarded edit does not come back");

  ex = setup();
  type(setInputs(logCardNode())[0], "85");
  app.stepFocus(1); app.stepFocus(-1);
  C = logCardNode();
  is(setInputs(C)[0].value, "85", "leaving the exercise mid-edit keeps the edit");
  is([chipsOf(C)[0].tagName, chipsOf(C)[0].onclick], ["DIV", undefined], "and the open set is not itself a button that could drop it");
  actionBtn(logCardNode(), /Save set 1/).onclick();
  is(entry(ex).sets.map(r => r.load), ["85", "80"], "Save commits it");

  /* Opening a set and typing nothing leaves nothing behind. */
  ex = setup();
  C = logCardNode();
  type(setInputs(C)[0], "81"); type(setInputs(C)[0], "80");
  reload();
  assert(!actionBtn(logCardNode(), /Save set/), "an edit typed back to the logged value is not an unsaved edit");

  /* Looking at a set is not editing the session. */
  const stamp = app.getSession().editedAt;
  chipsOf(logCardNode())[0].onclick();
  actionBtn(logCardNode(), /Cancel/).onclick();
  is(app.getSession().editedAt, stamp, "opening a set and cancelling does not mark the session edited");

  /* Finish and export ask about it, exactly as they do for a typed set. */
  ex = setup();
  type(setInputs(logCardNode())[0], "85");
  app.exportSession();
  is(stubFor("#sheetTitle").text, "1 change typed but not saved", "Export with an unsaved edit asks first");
  assert(stubFor("#sheetBody").text.includes(`${ex.name} · set 1 · Load 80 → 85`), "…naming the set and what changed");
  sheetButton(/^Discard$/).onclick();
  is(entry(ex).sets.map(r => r.load), ["80", "80"], "Discard keeps the logged values");
  is(app.typedDrafts(app.getSession()).length, 0, "…and drops the edit");
  ex = setup();
  type(setInputs(logCardNode())[0], "85");
  app.startSession();
  app.confirmFinish();
  sheetButton(/^Save it$/).onclick();
  is([entry(ex).sets.map(r => r.load), app.getSession().status], [["85", "80"], "sealed"],
     "Finish asks too, and Save it saves it first");
}

console.log("\ndeleted sets stay deleted, including the last one");
{
  const reread = ex => { app.STATE.setEdit = null; return app.getSession().entries[ex.id]; };
  const del = (n, re) => { chipsOf(logCardNode())[n].onclick();
    const b = actionBtn(logCardNode(), re || /Delete set/); b.onclick(); b.onclick(); };
  const summaryLoad = () => logCardNode().findAll(n => n.tagName === "DETAILS")
    .find(d => /Summary/.test(d.text)).findAll(n => n.tagName === "INPUT")[0];

  loadFixture("program.v2.sample.json");
  app.STATE.week = 1; app.STATE.focus = 1; app.STATE.setEdit = null;
  const ex = app.dayExercises()[1];
  type(setInputs(logCardNode())[0], "80");
  actionBtn(logCardNode(), /Log set 1/).onclick();
  type(setInputs(logCardNode())[0], "90");
  actionBtn(logCardNode(), /Log set 2/).onclick();
  type(summaryLoad(), "85");
  del(1);
  is(reread(ex).sets.map(r => r.load), ["80"], "a deleted set stays deleted after a reload");
  is(reread(ex).draft.load, "80", "…and the next set is copied from the one that is left, as its tag says");
  del(0);
  is(reread(ex).sets, [], "deleting the last set leaves none, even with a typed summary");
  is(reread(ex).sets, [], "…on every later read");
  is(reread(ex).load, "85", "…and the typed summary is still the athlete's");
  is(reread(ex).draft.load, "", "…with nothing copied from a set that is gone");

  /* Typing only in Summary, on an exercise with no sets. */
  loadFixture("program.v2.sample.json");
  app.STATE.week = 1; app.STATE.focus = 1; app.STATE.setEdit = null;
  const ex2 = app.dayExercises()[1];
  type(summaryLoad(), "70");
  is(reread(ex2).sets, [], "typing only in Summary never creates a set");
  is(reread(ex2).load, "70", "…and keeps what was typed");
  const out = app.buildSessionExport().entries.find(x => x.exercise === ex2.name);
  is([out.load, out.sets], ["70", []], "…in the export as well");
  is(app.statusLine(ex2, reread(ex2)), "Summary filled in, no sets logged", "Overview does not call it untouched");

  /* Rounds. */
  const rows = loadSynthetic([{ name: "Detailed", sets: "4 rounds", reps: "10 swings", logHint: "Round splits" }]);
  app.STATE.focus = 0; app.STATE.setEdit = null;
  const roundInputs = () => logCardNode().findAll(n => n.classList.contains("circuitresult"))[0]
    .findAll(n => n.tagName === "INPUT");
  type(summaryLoad(), "16");
  is([reread(rows[0]).sets, app.statusLine(rows[0], reread(rows[0]))], [[], "Summary filled in, no rounds logged"],
     "typing only in Summary never creates a round");
  type(summaryLoad(), "");
  const openRound = i => chipsOf(logCardNode())[i].onclick();
  const saveRound = () => actionBtn(logCardNode(), /Save round/).onclick();
  buttonOf(logCardNode(), /^Round 1 of 4 done/).onclick();
  openRound(0); type(roundInputs()[0], "1:40"); type(roundInputs()[1], "16"); saveRound();
  buttonOf(logCardNode(), /^Round 2 of 4 done/).onclick();
  openRound(1); type(roundInputs()[0], "1:50"); chooseRpe(logCardNode(), "9"); saveRound();

  chipsOf(logCardNode())[0].onclick();
  type(roundInputs()[0], "9:99");
  is(reread(rows[0]).sets[0].reps, "1:40", "typing in a round edit does not touch the logged round");
  assert(!JSON.stringify(app.buildSessionExport()).includes("9:99"), "…or the export");
  is(roundInputs()[0].value, "9:99", "…and survives a reload, unsaved");
  actionBtn(logCardNode(), /Cancel/).onclick();
  is(reread(rows[0]).sets[0].reps, "1:40", "Cancel puts the round back");
  chipsOf(logCardNode())[0].onclick();
  type(roundInputs()[0], "1:42");
  actionBtn(logCardNode(), /Save round 1/).onclick();
  is(reread(rows[0]).sets[0], { set: 1, load: "16", reps: "1:42", rpe: "", painDuring: "", note: "" }, "Save commits it");

  del(1, /Remove round/);
  is([reread(rows[0]).sets.length, reread(rows[0]).reps, reread(rows[0]).rpe], [1, "1 round", ""],
     "a deleted round takes its own RPE out of the summary");
  del(0, /Remove round/);
  const left = reread(rows[0]);
  is([left.sets, left.load, left.reps, left.rpe], [[], "", "", ""], "deleting the last round leaves no round and no headline");
  is(app.statusLine(rows[0], left), "Not started", "…and the circuit reads as untouched");
  is(app.buildSessionExport().entries[0].sets, [], "…in the export too");
}

console.log("\nset transitions do not summon the keyboard");
{
  loadFixture("program.v2.sample.json");
  app.STATE.week = 1;
  const ex = app.dayExercises().slice().sort((a, b) => app.prescribedSets(b) - app.prescribedSets(a))[0];
  app.STATE.focus = app.dayExercises().indexOf(ex);

  let C = logCardNode();
  const first = setInputs(C)[0];
  first.focus(); type(first, "70");
  const commit = actionBtn(C, /Log set 1/);
  commit.focus(); commit.onclick();
  C = logCardNode();
  assert(setInputs(C).every(i => !i._focused), "advancing to the next set leaves its fields unfocused");

  const chip = chipsOf(C)[0];
  chip.focus(); chip.onclick();
  assert(setInputs(C).every(i => !i._focused), "opening a committed set leaves its fields unfocused");
  const save = actionBtn(C, /Save set 1/);
  save.focus(); save.onclick();
  assert(setInputs(C).every(i => !i._focused), "returning from a committed set leaves the draft unfocused");

  const addNote = buttonOf(C, /^\+ note$/);
  addNote.focus(); addNote.onclick();
  const note = C.findAll(n => n.tagName === "INPUT" && /note$/i.test(n.getAttribute("aria-label") || ""))[0];
  assert(!!note && note._focused, "the explicit + note action still focuses its new note field");
}

console.log("\nupcoming chips are inert; set-count changes are secondary");
{
  loadFixture("program.v2.sample.json");
  app.STATE.week = 1;
  const ex = app.dayExercises().slice().sort((a, b) => app.prescribedSets(b) - app.prescribedSets(a))[0];
  const n = app.prescribedSets(ex);
  assert(n >= 4, `chose "${ex.name}" with ${n} prescribed sets`);
  app.STATE.focus = app.dayExercises().indexOf(ex);
  app.STATE.setEdit = null;

  let C = logCardNode();
  type(setInputs(C)[0], "60");
  actionBtn(C, /Log set 1/).onclick();
  C = logCardNode();
  type(setInputs(C)[0], "60");
  actionBtn(C, /Log set 2/).onclick();

  C = logCardNode();
  const before = chipsOf(C);
  is(before.length, n, `all ${n} chips show`);
  const todoChips = before.filter(c => c.getAttribute("data-state") === "todo");
  assert(todoChips.length === n - 3, "everything past the current slot (set 3) is todo");
  assert(todoChips.every(c => !c.onclick), "a todo chip has no handler at all — nothing to mis-tap");
  assert(todoChips.every(c => c.tagName === "SPAN"), "…and is not even a button, so it does not invite one");
  const doneChips = before.filter(c => c.getAttribute("data-state") === "done");
  assert(doneChips.every(c => typeof c.onclick === "function"),
     "a logged set is still tappable, because there is something there to edit");

  assert(!C.findAll(n=>n.classList.contains("cntbtn")).length,
    "set-count steppers do not compete with the main logging action");
  const adjust=buttonOf(C,/Adjust sets/);
  assert(!!adjust,"a quiet Adjust sets action remains available");
  adjust.onclick();
  const minus=stubFor("#sheetBody").findAll(n=>n.tagName==="BUTTON").find(b=>b.getAttribute("aria-label")==="Plan one set fewer");
  const plus=stubFor("#sheetBody").findAll(n=>n.tagName==="BUTTON").find(b=>b.getAttribute("aria-label")==="Plan one set more");
  assert(!!minus&&!!plus,"the add/remove controls live in the secondary sheet");
  minus.onclick();app.sheetClose();
  C = logCardNode();
  is(chipsOf(C).length, n - 1, "⊖ drops exactly one planned set");
  is(app.getSession().entries[ex.id].sets.length, 2, "…without touching anything already committed");
  is(app.getSession().entries[ex.id].setTarget, n - 1, "the reduced target is what's stored");

  buttonOf(C,/Adjust sets/).onclick();
  const plus2=stubFor("#sheetBody").findAll(n=>n.tagName==="BUTTON").find(b=>b.getAttribute("aria-label")==="Plan one set more");
  plus2.onclick();app.sheetClose();
  C = logCardNode();
  is(chipsOf(C).length,n,"⊕ restores the prescribed planned count");
  is(setLabel(C),`Set 3 of ${n}`,"the visible progress label follows the sheet choice");

  assert(!("setTarget" in app.buildSessionExport().entries.find(x => x.exercise === ex.name)),
     "setTarget is app-local bookkeeping and never reaches the export");

  /* Editing a committed set is not the moment to be re-planning the session. */
  chipsOf(C)[0].onclick();
  C = logCardNode();
  assert(!buttonOf(C,/Adjust sets/), "set planning is absent while editing a committed set");
  actionBtn(C, /Cancel/).onclick();
}

console.log("\na typed set is never lost, and never logged without a tap");
{
  /* The defect: on the last planned set, typing and locking the phone committed the set
     without completing the exercise, and the editor came back on an invented set N+1.
     A typed set now waits in the draft until a tap logs it — End, Log, or the prompt
     that Finish and Export raise. */
  const setup = () => {
    loadFixture("program.v2.sample.json");
    app.STATE.week = 1;
    const ex = app.dayExercises()[1];
    app.STATE.focus = 1;
    app.STATE.setEdit = null;
    return ex;
  };
  const entry = ex => app.getSession().entries[ex.id] || app.blankEntry();
  const hide = () => {
    sandbox.document.visibilityState = "hidden";
    LISTENERS.filter(([t]) => t === "pagehide" || t === "visibilitychange").forEach(([, fn]) => fn({}));
    sandbox.document.visibilityState = "visible";
  };

  let ex = setup();
  let C = logCardNode();
  type(setInputs(C)[0], "72.5");
  type(setInputs(C)[1], "5");
  is(entry(ex).sets.length, 0, "typing alone commits nothing — the draft is still a draft");
  assert(app.draftDirty(entry(ex)), "…but it is flagged as typed, not as a seeded copy");
  endExercise(C);
  is(entry(ex).sets.length, 1, "End commits the typed set — its sheet counts it");
  is(entry(ex).sets[0].load, "72.5", "…carrying exactly what was typed");
  is(entry(ex).done, true, "and the exercise is still marked done");

  /* The reported bug: the final planned set, typed, then the phone locks. */
  ex = setup();
  const target = app.targetSets(ex, entry(ex));
  for(let i = 0; i < target - 1; i++){ type(setInputs(logCardNode())[0], "60"); actionBtn(logCardNode(), /Log set/).onclick(); }
  C = logCardNode();
  type(setInputs(C)[0], "62.5");
  hide();
  is(entry(ex).sets.length, target - 1, "locking the phone on the final set logs nothing");
  is(entry(ex).draft.load, "62.5", "…the typed value is still in the draft");
  assert(app.draftDirty(entry(ex)), "…still flagged as typed");
  C = logCardNode();
  assert(new RegExp(`Set ${target} of ${target}`).test(C.text), "…and the editor comes back on the same set, not an invented one");
  is(setInputs(C)[0].value, "62.5", "…holding what was typed");

  /* Moving away is not a tap that says log. */
  const unmoved = (label, go) => {
    ex = setup();
    type(setInputs(logCardNode())[0], "80");
    go();
    is([entry(ex).sets.length, entry(ex).draft.load], [0, "80"], label);
  };
  unmoved("paging to the next exercise logs nothing and keeps the draft", () => app.stepFocus(1));
  unmoved("changing week and back does too", () => { app.selectWeek(2); app.selectWeek(1); });
  unmoved("leaving the editor for Overview does too", () => { app.setView("list"); app.setView("focus"); });
  ex = setup();
  app.openWorkout("personal");
  type(setInputs(logCardNode())[0], "80");
  app.openProfile();
  is([entry(ex).sets.length, entry(ex).draft.load], [0, "80"], "returning to profile home does too");

  /* Export and Finish ask. */
  ex = setup();
  type(setInputs(logCardNode())[0], "80");
  type(setInputs(logCardNode())[1], "6");
  app.exportSession();
  is(stubFor("#sheetTitle").text, "1 set typed but not logged", "Export with a typed set asks first");
  assert(stubFor("#sheetBody").text.includes(`${ex.name} · set 1 · 80×6`), "…naming the exercise, the set and what was typed");
  sheetButton(/^Log it$/).onclick();
  is(app.buildSessionExport().entries.find(x => x.exercise === ex.name).sets.length, 1, "Log it commits it before the file is built");

  ex = setup();
  type(setInputs(logCardNode())[0], "80");
  app.exportSession();
  sheetButton(/^Discard$/).onclick();
  is(entry(ex).sets.length, 0, "Discard logs nothing");
  assert(!app.draftDirty(entry(ex)), "…and clears the typed draft");

  ex = setup();
  type(setInputs(logCardNode())[0], "80");
  app.startSession();
  app.confirmFinish();
  is(stubFor("#sheetTitle").text, "1 set typed but not logged", "Finish with a typed set asks first");
  sheetButton(/^Log it$/).onclick();
  is([entry(ex).sets.length, app.getSession().status], [1, "sealed"], "…and Log it logs it, then finishes");

  /* A draft that is only a seeded copy of the last set is NOT a set that happened. */
  ex = setup();
  C = logCardNode();
  type(setInputs(C)[0], "60");
  actionBtn(C, /Log set 1/).onclick();
  is(entry(ex).sets.length, 1, "one set committed");
  assert(!app.draftDirty(entry(ex)), "the next draft is seeded, not dirty");
  app.STATE.focus = 1;
  stubFor("#sheetTitle").textContent = "";
  app.confirmFinish();
  is(stubFor("#sheetTitle").text, "Finish this session?", "an untouched copied draft never triggers the prompt");
  app.sheetClose();
  endExercise(logCardNode());
  is(entry(ex).sets.length, 1, "and End does not invent a second set from the seed");

  /* Neither is an empty draft, and the bookkeeping never reaches a log file. */
  ex = setup();
  const s = app.getSession();
  s.entries[ex.id] = { ...app.blankEntry(), draft: { ...app.blankDraft(), dirty: true } };
  app.saveSession(s);
  is(app.typedDrafts(app.getSession()).length, 0, "a dirty but empty draft is not a typed set");
  ex = setup();
  C = logCardNode();
  type(setInputs(C)[0], "90");
  actionBtn(C, /Log set 1/).onclick();
  const exported = app.buildSessionExport().entries.find(x => x.exercise === ex.name);
  assert(!("dirty" in exported.sets[0]), "the dirty flag never reaches an exported set row");
}

console.log("\nwhat was typed before starting is still on screen after leaving the date");
{
  const today = app.todayISO(), away = app.addDays(today, 1);
  const at = () => [app.STATE.week, app.STATE.day];
  const back = () => { app.openDate(away); app.openDate(today); app.STATE.focus = 0; };
  const box = () => setInputs(logCardNode())[0];
  loadFixture("program.v2.sample.json"); app.sheetClose(); app.openDate(today);
  const planned = at(), [d1, d2] = app.PROGRAM.meta.days;

  app.applyClaim(2, d1); app.STATE.focus = 0; type(box(), "77");
  const id = app.dayExercises()[0].id;
  back();
  is([at(), app.dayExercises()[0].id, box().value], [[2, d1], id, "77"], "a week picked by hand comes back with what was typed in it");
  is([app.sessionStored(), app.openState(), app.dateStateOf(today).week], [false, "start", 2], "…still not started, and Home names the same week");
  app.startSession(); back();
  is([at(), app.getSession().entries[id].draft.load], [[2, d1], "77"], "and Start keeps the week and the text together");
  app.removeSession();
  is(at(), planned, "with the session removed, the date is back on its own plan");

  app.applyClaim(1, d1); app.STATE.focus = 0; type(box(), "50");
  /* "Last" is a stamp in milliseconds, and two scripted taps can share one. */
  for (const t = Date.now(); Date.now() === t;);
  app.applyClaim(1, d2); app.STATE.focus = 0; type(box(), "60"); back();
  is([at(), box().value], [[1, d2], "60"], "typed under two days, the one touched last opens");
  PHONE_FULL = true; type(box(), "61"); back(); PHONE_FULL = false;
  is(box().value, "61", "…also when the phone could not save it");
  type(box(), "62"); type(box(), ""); back();
  is([at(), box().value], [[1, d1], "50"], "a cleared field no longer holds the date");
  type(box(), ""); back();
  is(at(), planned, "and with nothing typed, the plan decides again");
}

console.log("\na phone that cannot save says so, and never claims a set was logged");
{
  const warning = () => stubFor("#saveWarn").hidden === false;
  const said = () => stubFor("#toast").text;
  const full = on => { PHONE_FULL = on; stubFor("#toast").textContent = ""; };
  const entry = ex => app.getSession().entries[ex.id] || app.blankEntry();
  const onDisk = ex => ((JSON.parse(store.get(app.sessionKey()) || "{}").entries || {})[ex.id] || { sets: [] });
  const open = () => { loadFixture("program.v2.sample.json"); app.sheetClose(); app.STATE.focus = 1; return app.dayExercises()[1]; };
  assert(/<div[^>]*id="saveWarn"[^>]*role="alert"[^>]*hidden/.test(html), "the page carries a warning that starts hidden");

  /* A working save, for the baseline. */
  let ex = open(), C = logCardNode();
  type(setInputs(C)[0], "60"); type(setInputs(C)[1], "5");
  actionBtn(C, /^Log set 1/).onclick();
  assert(/^Set 1 logged/.test(said()), "a saved set is announced");
  assert(!warning(), "…with no warning up");

  /* Typing: quiet, no rebuild, but the warning shows. */
  C = logCardNode();
  full(true);
  const load = setInputs(C)[0], reps = setInputs(C)[1];
  type(load, "72.5"); type(reps, "4");
  assert(warning(), "typing on a full phone puts the warning up");
  is(said(), "", "…without a pop-up per keystroke");
  assert(setInputs(C)[0] === load, "…and without replacing the field being typed in");

  /* Log. */
  actionBtn(C, /^Log set 2/).onclick();
  is(said(), "Set 2 not logged", "a Log tap that could not save says so");
  assert(warning(), "…and the warning stays");
  is([setInputs(C)[0].value, setInputs(C)[1].value], ["72.5", "4"], "the typed values are still in the boxes");
  assert(/^Set 2 of/.test(setLabel(C)) && !C.findAll(n => n.getAttribute && n.getAttribute("data-state") === "done").some(n => /72\.5/.test(n.text)),
    "and the set is not shown as logged");
  is([entry(ex).sets.length, onDisk(ex).sets.length], [1, 1], "nor is it logged anywhere");
  type(setInputs(C)[1], "3");
  app.stepFocus(1); app.stepFocus(-1);
  is(setInputs(logCardNode()).slice(0, 2).map(i => i.value), ["72.5", "3"], "paging away and back keeps what was typed");
  app.setView("list");
  assert(/set 2 typed, not logged/.test(exCards()[1].text), "Overview calls it typed, not logged");
  app.openDate(app.addDays(app.todayISO(), 1)); app.openDate(app.todayISO());
  app.applyClaim(1, ex.day); app.STATE.focus = 1;
  is(entry(ex).draft.reps, "3", "and so does opening another date and coming back");
  C = logCardNode();
  actionBtn(C, /^Log set 2/).onclick(); actionBtn(C, /^Log set 2/).onclick();
  full(false);
  assert(warning(), "space alone does not clear the warning: a save has to work");
  actionBtn(C, /^Log set 2/).onclick();
  assert(/^Set 2 logged/.test(said()) && !warning(), "once there is space, Log works and the warning goes");
  is(onDisk(ex).sets.map(r => [r.load, r.reps]), [["60", "5"], ["72.5", "3"]], "the set is stored exactly once");

  /* The final planned set would also finish the exercise and move on. */
  ex = open();
  const target = app.targetSets(ex, entry(ex));
  for(let i = 1; i < target; i++){ type(setInputs(logCardNode())[0], "60"); actionBtn(logCardNode(), /^Log set/).onclick(); }
  C = logCardNode(); type(setInputs(C)[0], "65");
  full(true);
  actionBtn(C, /^Log set/).onclick();
  is([entry(ex).done, entry(ex).sets.length, app.STATE.focus, said()], [false, target - 1, 1, `Set ${target} not logged`],
    "a final set that did not save does not finish the exercise or move on");
  full(false);
  actionBtn(C, /^Log set/).onclick();
  is([onDisk(ex).done, onDisk(ex).sets.length, app.STATE.focus], [true, target, 1], "…and finishes it, still on screen, once it saves");

  /* Saving an edit, ending early, finishing a reopened exercise. */
  ex = open(); C = logCardNode();
  type(setInputs(C)[0], "60"); actionBtn(C, /^Log set 1/).onclick();
  chipsOf(C)[0].onclick(); type(setInputs(C)[0], "61");
  full(true);
  actionBtn(C, /^Save set 1/).onclick();
  is([entry(ex).sets[0].load, setInputs(C)[0].value, said()], ["60", "61", "Change to set 1 not saved"],
    "an edit that did not save leaves the set as it was and the change in the box");
  full(false);
  actionBtn(C, /^Save set 1/).onclick();
  is([onDisk(ex).sets.length, onDisk(ex).sets[0].load], [1, "61"], "…and saves on the next tap");
  type(setInputs(C)[0], "62"); full(true);
  endExercise(C);
  is([entry(ex).done, entry(ex).sets.length, setInputs(C)[0].value, said()], [false, 1, "62", "Exercise not ended"],
    "End that did not save neither ends the exercise nor logs the typed set");
  full(false);
  const s = app.getSession(); s.entries[ex.id].draft = app.seedDraft(s.entries[ex.id].sets[0]); s.entries[ex.id].setTarget = 1;
  app.saveSession(s);
  C = logCardNode(); full(true);
  actionBtn(C, /^Next/).onclick();
  is([entry(ex).done, app.STATE.focus, said()], [false, 1, "Exercise not finished"], "Next says so too, and does not move on");
  full(false);

  /* Finish session: the typed-set prompt, then the seal. */
  ex = open(); type(setInputs(logCardNode())[0], "80");
  full(true);
  app.confirmFinish(); sheetButton(/^Log it$/).onclick();
  is([entry(ex).sets.length, entry(ex).draft.load, app.getSession().status, said()], [0, "80", "open", "Not logged"],
    "Log it that did not save keeps the set typed and does not finish the session");
  app.exportSession(); sheetButton(/^Discard$/).onclick();
  is([entry(ex).draft.load, said()], ["", "Saved a copy"], "Discard still lets a full phone save a copy");
  type(setInputs(logCardNode())[0], "80");
  full(false); app.confirmFinish(); sheetButton(/^Log it$/).onclick();
  is([onDisk(ex).sets.length, app.getSession().status], [1, "sealed"], "…and both happen on the next try");
  full(true); app.confirmReopen(); sheetButton(/^Reopen day/).onclick();
  is([app.getSession().status, said()], ["sealed", "Day not reopened"], "a reopen that did not save leaves the day finished");
  full(false); app.unsealSession();
  full(true); app.finishSession();
  is([app.getSession().status, app.getSession().sealedAt, said()], ["open", "", "Session not finished"],
    "a finish that did not save is not shown as finished");
  full(false);

  /* Conditioning: a round, a changed round, the whole circuit and a result. */
  const rows = loadSynthetic([{ sets: "3 rounds", reps: "10 burpees" }, { sets: "3 rounds", reps: "10 burpees" },
    { sets: "AMRAP 12", reps: "10 burpees" }, { sets: "3", reps: "5" }]);
  app.sheetClose(); app.STATE.focus = 0;
  C = logCardNode(); buttonOf(C, /^Round 1 of 3/).onclick();
  full(true); buttonOf(C, /^Round 2 of 3/).onclick();
  is([entry(rows[0]).sets.length, entry(rows[0]).circuit.rounds, said()], [1, 1, "Round 2 not logged"],
    "a round that did not save is not counted");
  full(false); buttonOf(C, /^Round 2 of 3/).onclick();
  is([onDisk(rows[0]).sets.length, onDisk(rows[0]).circuit.rounds], [2, 2], "…and counts once when it does");
  const box = () => C.findAll(n => n.classList.contains("circuitresult"))[0].querySelector("input");
  buttonOf(C, /Total time/).onclick(); type(box(), "9:58"); full(true); buttonOf(C, /^Save$/).onclick();
  is([entry(rows[0]).reps, box().value, said()], ["2 rounds", "9:58", "Change not saved"], "a total time that did not save stays in its box");
  full(false); buttonOf(C, /^Save$/).onclick();
  full(true); buttonOf(C, /^Round 3 of 3/).onclick();
  is([entry(rows[0]).done, entry(rows[0]).sets.length], [false, 2], "a last round that did not save does not finish the circuit");
  full(false); buttonOf(C, /^Round 3 of 3/).onclick();
  is([onDisk(rows[0]).done, onDisk(rows[0]).reps], [true, "3 rounds · 9:58"], "…and does on the next tap");

  app.goFocus(1); C = logCardNode(); buttonOf(C, /^Round 1 of 3/).onclick();
  chipsOf(C)[0].onclick(); type(box(), "1:40"); full(true); buttonOf(C, /^Save round 1/).onclick();
  is([entry(rows[1]).sets[0].reps, box().value, said()], ["As prescribed", "1:40", "Change to round 1 not saved"],
    "an edited round behaves like an edited set");
  full(false); buttonOf(C, /^Save round 1/).onclick();

  app.goFocus(2); C = logCardNode(); type(box(), "4"); full(true);
  buttonOf(C, /^Save result/).onclick();
  is([entry(rows[2]).done, app.STATE.focus, box().value, said()], [false, 2, "4", "Result not saved"],
    "a result that did not save stays in its boxes");
  full(false); buttonOf(C, /^Save result/).onclick();
  is([onDisk(rows[2]).done, onDisk(rows[2]).reps, app.STATE.focus], [true, "4 rounds", 2], "…and is saved on the next tap");

  /* Changing the week. */
  ex = open(); C = logCardNode(); type(setInputs(C)[0], "60"); actionBtn(C, /^Log set 1/).onclick();
  const key = app.sessionKey(), before = store.get(key), week1 = Object.keys(app.getSession().entries);
  full(true); app.applyClaim(2, ex.day);
  is([app.STATE.week, app.getSession().week, said()], [1, 1, "Week not changed. Still Week 1"],
    "a week change that did not save stays on the old week and says so");
  assert(warning(), "…with the warning up");
  is([store.get(key) === before, Object.keys(app.getSession().entries)], [true, week1], "and nothing logged has moved");
  full(false); app.applyClaim(2, ex.day);
  is([app.STATE.week, JSON.parse(store.get(key)).week, warning()], [2, 2, false], "once there is space it goes through");

  /* A session the phone never managed to store still belongs to its week. */
  ex = open(); full(true);
  type(setInputs(logCardNode())[0], "80");
  app.applyClaim(2, ex.day);
  is([app.STATE.week, entry(ex).draft.load], [1, "80"], "typed work with no stored copy does not lose its exercise to a week change");
  /* Two dates unsaved: the first save that works writes both. */
  const first = app.earlyKey();
  app.openDate(app.addDays(app.todayISO(), 7)); app.applyClaim(1, ex.day); app.STATE.focus = 0;
  type(setInputs(logCardNode())[0], "70");
  full(false); type(setInputs(logCardNode())[0], "70.5");
  is([JSON.parse(store.get(first) || "{}").entries?.[ex.id].draft.load, warning()], ["80", false],
    "a save that works also writes what an earlier date could not");
  /* A copy changed or removed on the phone since then is not brought back. */
  app.startSession();
  full(true); type(setInputs(logCardNode())[0], "71"); store.delete(app.sessionKey());
  is(Object.keys(app.getSession().entries).length, 0, "a session removed since the failed save stays removed");
  full(false); app.saveSession(app.getSession());

  /* A first save that fails must not start the session. */
  const today = app.todayISO(), held = () => app.sessionsOn(today).length;
  ex = open(); type(setInputs(logCardNode())[0], "80");
  const early = app.earlyKey();
  full(true); actionBtn(logCardNode(), /^Log set 1/).onclick();
  is([said(), app.sessionStored(), held(), app.openState()], ["Set 1 not logged", false, 0, "start"],
    "a first set that did not save leaves the date not started");
  is([setInputs(logCardNode())[0].value, warning()], ["80", true], "…with the load still in its box and the warning up");
  full(false); type(setInputs(logCardNode())[0], "81");
  is([store.has(app.sessionKey()), JSON.parse(store.get(early)).entries[ex.id].draft.load, warning()], [false, "81", false],
    "once there is space, typing is kept but still starts nothing");
  actionBtn(logCardNode(), /^Log set 1/).onclick();
  is([onDisk(ex).sets.map(r => r.load), store.has(early), held()], [["81"], false, 1], "and Log then starts it, with the set stored once");

  /* Typed, never stored, then started on a phone that is still full. */
  ex = open(); full(true); type(setInputs(logCardNode())[0], "90"); app.startSession();
  is([app.openState(), entry(ex).draft.load], ["resume", "90"], "Start on a full phone opens the session with what was typed");
  full(false); app.saveSession(app.getSession());
  is([onDisk(ex).draft.load, store.has(app.earlyKey()), warning()], ["90", false, false], "…and one record is stored once there is space");

  /* Removing a session whose last change was never stored. */
  full(true); type(setInputs(logCardNode())[0], "95"); app.removeSession();
  is([app.sessionStored(), held(), warning()], [false, 0, false], "a removed session does not come back from what could not be saved");
  full(false); app.openDate(today); app.saveSession(app.getSession());
  is([held(), warning()], [0, false], "…nor on the next save");
}

console.log("\ncopied values look copied, and pain is never copied");
{
  loadFixture("program.v2.sample.json");
  app.STATE.week = 1; app.STATE.focus = 1; app.STATE.setEdit = null;
  const ex = app.dayExercises()[1];
  const entry = () => app.getSession().entries[ex.id];
  const copiedOf = c => setInputs(c).map(i => i.classList.contains("copied"));
  const tagOf = c => c.find(n => n.classList.contains("copiedtag"));
  let C = logCardNode();
  type(setInputs(C)[0], "80"); type(setInputs(C)[1], "8");
  actionBtn(logCardNode(), /Log set 1/).onclick();
  answer(logCardNode(), "7"); answer(logCardNode(), "3");

  C = logCardNode();
  const inputs = setInputs(C);
  is([copiedOf(C), inputs.map(i => i.value)], [[true, true], ["80", "8"]], "load and reps are copied and look it");
  is([entry().draft.rpe, entry().draft.painDuring], ["", ""], "effort and pain are never copied forward");
  is(tagOf(C) && tagOf(C).text, "copied from set 1", "the set label carries a copied tag");
  assert(!app.draftDirty(entry()), "an untouched copy is not a typed set");

  type(inputs[1], "6");
  is(copiedOf(C).slice(0, 2), [true, false], "editing a field turns only that field full colour");
  is(tagOf(C).hidden, true, "…and removes the tag");
  assert(setInputs(C)[1] === inputs[1], "…without replacing the input");
  is(entry().draft.edited, { reps: true }, "the edit is recorded per field on the draft");

  C = logCardNode();
  is(copiedOf(C).slice(0, 2), [true, false], "per-field copied state survives a re-render from storage");
  is(tagOf(C), null, "…and the tag stays gone");
  actionBtn(C, /Log set 2/).onclick();
  is(entry().sets[1], { set: 2, load: "80", reps: "6", rpe: "", painDuring: "", note: "" },
     "Log takes the untouched copied values too — the tap is the approval");

  /* A typed draft stored before `edited` existed reads as typed in every field. */
  const s = app.getSession();
  s.entries[ex.id].draft = { load: "90", reps: "5", rpe: "", painDuring: "", note: "", dirty: true };
  store.set(app.sessionKey(), JSON.stringify(s));
  C = logCardNode();
  is(copiedOf(C), [false, false], "an older typed draft is not shown as copied");
  is(tagOf(C), null, "…and carries no tag");
  /* An RPE typed before logging, by a build that had the field here, is named and kept. */
  s.entries[ex.id].draft = { load: "90", reps: "5", rpe: "8", painDuring: "2", note: "x", dirty: true };
  store.set(app.sessionKey(), JSON.stringify(s));
  is(actionBtn(logCardNode(), /^Log set/).text, "Log set 3 · 90 kg × 5 s · RPE 8 · pain 2 · note", "the button names all of an older draft");
  /* …but one it had only copied is not a rating of this set. */
  s.entries[ex.id].draft = { load: "80", reps: "6", rpe: "7", painDuring: "", note: "", dirty: false, edited: {} };
  store.set(app.sessionKey(), JSON.stringify(s));
  actionBtn(logCardNode(), /^Log set/).onclick();
  is(entry().sets[2].rpe, "", "a rating an older build copied is not logged");
}

console.log("\nwhat a prescription is read as, and what is left alone");
{
  const load = l => { const p = app.readLoad({ load: l });
    return !p.asks ? "not asked" : p.first ? (p.lo === p.hi ? "" : "from ") + p.first : p.known ? "last time" : "blank"; };
  [["100 kg", "100"], ["~100 kg", "100"], ["62,5 kg", "62,5"], ["135 lb", "135 lb"], ["BW+20", "BW+20"],
   ["20 kg per side", "20 kg per side"], ["24 kg/hand", "24 kg/hand"], ["100 kg (Week 1: 95, 3x5)", "100"],
   ["Bodyweight + load by RPE; opening guide +5 kg", "+5 kg"], ["50 kg; hold, add 2.5 kg only when easy", "50"],
   ["60-65", "from 60"], ["52,5–57,5 kg", "from 52,5"], ["50-70 kg; technically crisp", "from 50"],
   ["Build to top; opening ~115-135 kg", "from 115"], ["Sled + ~40-80 kg", "from 40"], ["20-25 kg each", "from 20 kg each"],
   ["max 40", "last time"], ["Hard cap 40 kg", "last time"], ["Load by RPE", "last time"], ["Easy", "last time"], ["", "last time"],
   ["Bodyweight", "not asked"], ["Light band", "not asked"], ["Band/strap or rack-supported", "not asked"],
   ["Bodyweight + load by RPE", "last time"], ["Band PLUS 10 kg held at chest", "blank"],
   ["75%", "blank"], ["-8 to -10% of top set", "blank"], ["+2.5 kg only if clean", "blank"], ["As Week 3, held", "blank"],
   ["W3 load +2.5-5 kg; hard cap 60 kg", "blank"], ["20 kg below top set", "blank"], ["60/70/80 kg", "blank"],
   ["60, 65, 70", "blank"], ["80,100", "blank"], ["1,000 kg", "blank"], ["Level 5", "blank"], ["2 x 20 kg", "blank"],
   ["70-60 kg", "blank"], ["50-80 kg; hard cap 40 kg", "blank"]
  ].forEach(([l, want]) => is(load(l), want, `load ${JSON.stringify(l)}: ${want}`));
  is(["max 40", "Hard cap 40 kg", "Sled + 60 kg cap", "max 40%", "40 kg"].map(l => app.readLoad({ load: l }).capText),
     ["40", "40 kg", "60 kg", "", ""], "a cap is read as a cap, and a percentage is not one");

  const reps = r => app.readReps({ reps: r }).first;
  [["5", "5"], ["5 reps", "5"], ["4-6", "4"], ["6/side", "6/side"], ["8-10 each", "8 each"], ["45 sec", "45"],
   ["20-30 sec / direction", "20"], ["8-10 min", "8"], ["20 m", "20"], ["45 sec hard / 75 sec easy", "45 sec hard / 75 sec easy"],
   ["AMRAP", ""], ["max", ""], ["5+", ""], ["15/12 cal", ""], ["8, 6, 4", ""], ["1 min 30 sec", ""],
   ["20-30 sec hard / 60 sec easy", ""], ["As Week 3, held", ""], ["-", ""], ["", ""]
  ].forEach(([r, want]) => is(reps(r), want, `reps ${JSON.stringify(r)}: ${want || "blank"}`));
}

console.log("\nthe next set is filled in, and one tap logs exactly what the button says");
{
  const D = "Day 1 (Mon) - One tap";
  const main = () => logCardNode().findAll(n => n.classList.contains("mainrow"))[0].children[0];
  const notes = () => logCardNode().findAll(n => n.classList.contains("srcnote")).map(n => n.text);
  const values = () => setInputs(logCardNode()).map(i => i.value);
  const entry = () => app.getSession().entries.w1d1e1;
  /* One exercise, with `last` logged for it on an earlier date. */
  const open = (load, reps, last, more) => {
    loadSynthetic([{ name: "Lift", sets: "3", reps, load, ...more }, { name: "Row", sets: "2", reps: "8" }]);
    if(last){
      const s = { week: 1, day: "Day 1 (Mon) - Circuit test", status: "sealed", programKey: app.STATE.block, session: {},
        entries: { w1d1e1: { ...app.blankEntry(), name: "Lift", done: true, sets: [{ set: 1, load: last[0], reps: last[1], rpe: "9", painDuring: "4", note: "" }] } } };
      store.set(`tp_sess_v1::${app.addDays(app.todayISO(), -7)}::${s.day}`, JSON.stringify(s));
      app.invalidateSessionIndex();
    }
    app.STATE.focus = 0; app.STATE.setEdit = null; app.LOAD_OPEN = "";
    app.openDate(app.todayISO()); app.applyClaim(1, "Day 1 (Mon) - Circuit test"); app.STATE.focus = 0;
  };
  const row = (label, load, reps, last, says, src) => { open(load, reps, last);
    is([main().text, notes()], [("Log set 1" + (says && " · " + says)), src], label); };

  row("the plan's exact load wins over last time", "100 kg", "5", ["90", "5"], "100 kg × 5", ["from the plan", "from the plan"]);
  row("last time's load is used when it is in the range", "60-65 kg", "4-6", ["62,5", "5"], "62,5 kg × 5", ["from last time", "from last time"]);
  row("…else the bottom of the range", "60-65 kg", "4-6", ["70", "8"], "60 kg × 4", ["low end of the plan", "low end of the plan"]);
  row("…as it is with no last time", "60-65 kg", "8-10 min", null, "60 kg × 8 min", ["low end of the plan", "low end of the plan"]);
  row("last time in other words is not guessed at", "60-65 kg", "5", ["60/62/64", "5"], "60 kg × 5", ["low end of the plan", "from the plan"]);
  row("…nor pounds for kilos", "60-65 kg", "5", ["62 lb", "5"], "60 kg × 5", ["low end of the plan", "from the plan"]);
  row("under a cap, last time's load is used and the cap is shown", "Hard cap 40 kg", "5", ["35", "5"], "35 kg × 5", ["from last time · max 40 kg", "from the plan"]);
  row("a load over the cap is not, and the cap is never filled in", "Hard cap 40 kg", "5", ["45", "5"], "5 reps", ["max 40 kg", "from the plan"]);
  row("a load left to the athlete uses last time's", "Load by RPE", "5", ["80", "5"], "80 kg × 5", ["from last time", "from the plan"]);
  row("one that hangs on another set does not", "-10% of top set", "5", ["80", "5"], "5 reps", ["add now or later", "from the plan"]);
  row("bodyweight work asks for no load", "Bodyweight", "45 sec", ["10", "40"], "45 s", ["from the plan"]);
  /* Ids repeat across blocks, so the row at this id last time may have been another lift. */
  const other = (name, label) => {
    open("Load by RPE", "5", ["140", "5"]);
    const key = [...store.keys()].find(k => k.startsWith(`tp_sess_v1::${app.addDays(app.todayISO(), -7)}`));
    const s = JSON.parse(store.get(key)); s.programKey = "another-block"; s.entries.w1d1e1.name = name;
    store.set(key, JSON.stringify(s)); app.invalidateSessionIndex(); app.renderMain();
    is(main().text, label[0], label[1]);
  };
  other("Back squat", ["Log set 1 · 5 reps", "another lift's load is never filled in because the id matches"]);
  is(app.previousFor(app.dayExercises()[0], app.todayISO()), null, "…nor shown as last time");
  other("LIFT", ["Log set 1 · 140 kg × 5", "the same lift from another block still is"]);
  row("an open-ended result is left for the athlete", "60 kg", "AMRAP", ["60", "12"], "60 kg", ["from the plan", ""]);

  /* Untouched values are not typed ones. */
  open("60-65 kg", "5", ["62,5", "5"]);
  is([values(), app.typedDrafts(app.getSession()).length, store.has(app.earlyKey()), app.sessionStored()], [["62,5", "5"], 0, false, false],
     "looking at a filled-in set stores nothing and types nothing");
  app.startSession(); app.saveSession(app.getSession()); app.confirmFinish();
  is([stubFor("#sheetTitle").text, app.entryState(entry())], ["Finish this session?", "todo"], "Finish does not ask about it, and Overview calls it untouched");
  app.sheetClose();
  let C = logCardNode();
  const inp = setInputs(C)[0];
  type(inp, "64");
  is([main().text, notes()[0], setInputs(C)[0] === inp, inp._focused], ["Log set 1 · 64 kg × 5", "", true, false], "typing over a value drops where it came from, and the button follows");
  type(inp, "");
  is([main().text, app.draftDirty(entry())], ["Log set 1 · 5 reps", false], "clearing it leaves nothing typed");
  app.renderMain();
  is(values(), ["", "5"], "…and it is not filled in again behind the athlete's back");

  /* One tap logs the plan's or last time's own text, and nothing else. */
  open("60-65 kg", "5", ["62,5", "5"], { logHint: "knee pain during", rpe: "RPE 7" });
  main().onclick();
  is(entry().sets, [{ set: 1, load: "62,5", reps: "5", rpe: "", painDuring: "", note: "" }], "one tap logs it as written, with no effort or pain made up");
  is([main().text, logCardNode().find(n => n.classList.contains("copiedtag")).text], ["Log set 2 · 62,5 kg × 5", "copied from set 1"], "the next set copies it and says so");
  assert(logCardNode().findAll(n => n.tagName === "INPUT").every(i => !i._focused), "…and no field takes focus");

  /* One question at a time. */
  is([questionIn(logCardNode()), entry().sets[0].rpe], ["How hard was set 1?", ""], "effort is asked first");
  app.stepFocus(1); app.stepFocus(-1);
  is(questionIn(logCardNode()), "How hard was set 1?", "…and is still there after looking at another exercise");
  answer(logCardNode(), "7.5");
  is([questionIn(logCardNode()), entry().sets[0].rpe, entry().rpe], ["Knee pain in set 1?", "7.5", "7.5"], "then pain, because this exercise tracks it");
  answer(logCardNode(), "0");
  is([questionIn(logCardNode()), entry().sets[0].painDuring], ["", "0"], "then nothing");
  main().onclick(); answer(logCardNode(), "Skip");
  is([questionIn(logCardNode()), entry().sets[1].rpe], ["Knee pain in set 2?", ""], "skipping effort still asks about pain");
  answer(logCardNode(), "Skip"); app.renderMain();
  is(questionIn(logCardNode()), "", "…and a skipped question does not come back");
  chipsOf(logCardNode())[1].onclick();
  chooseRpe(logCardNode(), "8"); type(painInputIn(logCardNode()), "2");
  actionBtn(logCardNode(), /^Save set 2/).onclick();
  is([entry().sets[1].rpe, entry().sets[1].painDuring, questionIn(logCardNode())], ["8", "2", ""], "tapping the set changes both later");
  main().onclick();
  is([main().text, app.STATE.focus, entry().done, questionIn(logCardNode())], ["Next: Row", 0, true, "How hard was set 3?"],
     "after the last set the screen stays put, the button is Next, and the question is still asked");
  answer(logCardNode(), "Other"); sheetButton(/^5\.5$/).onclick();
  is([entry().sets[2].rpe, entry().done], ["5.5", true], "any rating can be given, and answering leaves the exercise finished");
  chipsOf(logCardNode())[0].onclick(); type(setInputs(logCardNode())[0], "65");
  is(app.statusLine(app.dayExercises()[0], entry()).includes("set 1 changed, not saved"), true, "a change left open in a finished exercise shows on Overview");
  actionBtn(logCardNode(), /^Save set 1/).onclick();
  is([entry().done, entry().sets[0].load, main().text], [true, "65", "Next: Row"], "correcting a set in a finished exercise leaves it finished");
  assert(!/"ask"|holdStart/.test(JSON.stringify(app.buildSessionExport())), "no question reaches the export");
  main().onclick();
  is(app.STATE.focus, 1, "Next moves on");
  main().onclick(); main().onclick();
  is(main().text, "Finish session", "with nothing after it, the button finishes the session");
  app.goFocus(0); chipsOf(logCardNode())[2].onclick();
  const del = actionBtn(logCardNode(), /Delete set/); del.onclick(); del.onclick();
  is([entry().done, entry().sets.length, questionIn(logCardNode())], [false, 2, ""], "taking a set out does unfinish it, and asks nothing about a set that is gone");

  open("60 kg", "5", null, { rpe: "RPE 3-4" });
  main().onclick();
  is(logCardNode().find(n => n.classList.contains("askgrid")).children.map(b => b.text), ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "Other"],
     "easy work can be rated easy");
  answer(logCardNode(), "3");
  is(questionIn(logCardNode()), "", "pain is not asked where the exercise does not track it");
  main().onclick(); app.sealSession();
  is(questionIn(logCardNode()), "", "a finished session has no question left open");

  open("60 kg", "5", null);
  main().onclick(); answer(logCardNode(), "6"); main().onclick();
  chipsOf(logCardNode())[0].onclick();
  const del1 = actionBtn(logCardNode(), /Delete set/); del1.onclick(); del1.onclick();
  is(questionIn(logCardNode()), "How hard was set 1?", "the question follows its set when an earlier one is deleted");
  answer(logCardNode(), "9");
  is(entry().sets.map(r => r.rpe), ["9"], "…and the answer lands on it");

  /* The load can wait. */
  open("As Week 3, held", "5", null);
  main().onclick();
  assert(/✓ 5 reps/.test(chipsOf(logCardNode())[0].text) && /add load/.test(chipsOf(logCardNode())[0].text), "a set logged without its load says it can be added");
  chipsOf(logCardNode())[0].onclick(); type(setInputs(logCardNode())[0], "70"); actionBtn(logCardNode(), /^Save set 1/).onclick();
  is([entry().sets[0].load, entry().load, main().text], ["70", "70", "Log set 2 · 70 kg × 5"], "adding it later fills the set, the summary and the next one");
  open("Bodyweight", "8", null);
  buttonOf(logCardNode(), /^\+ load$/).onclick(); type(setInputs(logCardNode())[0], "10");
  main().onclick();
  is([entry().sets[0].load, main().text], ["10", "Log set 2 · 10 kg × 8"], "bodyweight work can still take a load, and keeps it for the next set");

  /* A new week's plan replaces what was only filled in. */
  const rows = [1, 2].map(w => ({ id: `w${w}d1e1`, week: w, day: D, name: "Lift", sets: "3", reps: w === 1 ? "5" : "3", load: w === 1 ? "60 kg" : "70 kg",
    rpe: "", tempo: "", rest: "", logHint: "", focus: "", progression: "" }));
  store.clear(); app.loadProgram({ meta: { schema: "tp-program-2", block: "B", athlete: "S", athleteId: "s", weeks: 2, days: [D] }, exercises: rows });
  app.applyClaim(1, D); app.STATE.focus = 0;
  type(setInputs(logCardNode())[0], "62"); app.applyClaim(2, D); app.STATE.focus = 0;
  is(main().text, "Log set 1 · 62 kg × 3", "a change of week keeps what was typed and takes the rest from the new week");
}

console.log("\nOverview always says where an exercise stands");
{
  loadFixture("program.v2.sample.json");
  app.STATE.week = 1;
  const exs = app.dayExercises();
  const ex = exs[1];
  app.STATE.focus = 1;
  /* Read Overview without going through setView(), with the draft set up in storage —
     the same state a reload with a set still typed and unconfirmed comes back to. */
  const ovOf = i => {
    app.VIEW = "list";
    const c = exCards()[i];
    app.VIEW = "focus";
    return { line: (c.find(n => n.classList.contains("ov-status")) || {}).text,
             badge: (c.find(n => n.classList.contains("ov-badge")) || {}).text };
  };
  is(ovOf(1).line, "Not started", "an untouched exercise says so, instead of rendering no line at all");
  is(ovOf(1).badge, "○", "…with the untouched badge");

  /* The reported symptom: a set typed but not confirmed was invisible here. */
  let s = app.getSession();
  s.entries[ex.id] = { ...app.blankEntry(),
    draft: { load: "60", reps: "", rpe: "", painDuring: "", note: "", dirty: true } };
  app.saveSession(s);
  is(ovOf(1).line, "Set 1 typed, not logged", "a typed-but-unlogged set is visible, not silent");
  is(ovOf(1).badge, "◐", "…and reads as in progress");

  actionBtn(logCardNode(), /Log set 1/).onclick();
  const target = app.targetSets(ex, app.getSession().entries[ex.id]);
  is(ovOf(1).line, `1 of ${target} sets logged`, "a committed set is counted");
  type(setInputs(logCardNode())[1], "4");
  is(ovOf(1).line, `1 of ${target} sets logged · set 2 typed, not logged`,
     "…and a set in progress on top of it is spelled out");

  endExercise(logCardNode());
  /* The badge carries "done"; the line is spent on what was logged, not on a second tick. */
  is(ovOf(1).badge, "✓", "a finished exercise gets the done badge");
  assert(!/✓/.test(ovOf(1).line) && ovOf(1).line.length > 0,
     `…and its line summarises the work instead (got ${JSON.stringify(ovOf(1).line)})`);

  /* Finishing a warm-up with nothing logged is legitimate, and must read as deliberate
     rather than as an error. */
  const warm = app.dayExercises().find(e => app.prescribedSets(e) === 1) || exs[0];
  const wi = app.dayExercises().indexOf(warm);
  app.goFocus(wi);
  endExercise(logCardNode());
  is(ovOf(wi).line, "Skipped — no sets logged", "a deliberate skip says exactly that");

  is(app.summaryText(app.blankEntry()), "", "summaryText itself reports nothing as empty, not as prose");
}

console.log("\nthe programme's own logHint drives what gets flagged");
{
  loadFixture("program.v2.sample.json");
  app.STATE.week = 1;
  const asked = ex => !!app.painAsked(ex);
  const site = ex => (app.painAsked(ex) || {}).site;

  const iso = { name: "Spanish squat isometric", logHint: "Pain 0-10 during + next-AM stiffness" };
  assert(asked(iso), "an exercise whose logHint mentions pain is flagged");
  is(site(iso), "", "…with no site when the hint names none");
  const sled = { name: "Backward sled drag", logHint: "Total load; knee response during + next AM" };
  assert(asked(sled), "so is 'knee response'");
  is(site(sled), "knee", "…and the site is picked up");
  const ham = { name: "Nordic hamstring eccentric", logHint: "Reps; hamstring soreness next AM" };
  is(site(ham), "hamstring", "a different site is read as itself, not as knee");
  assert(!asked({ name: "Bench press - back-off", logHint: "Load" }), "a plain load hint is not flagged");
  assert(!asked({ name: "Warm-up: bike", logHint: "" }), "and neither is an empty one");
  /* Declared tendon work counts even with no logHint — the category says it. */
  assert(asked({ name: "Something", logHint: "", category: "prehab" }),
     "declared tendon/prehab work is flagged on the category alone");
  /* The keyword guess reaches the same conclusion when nothing is declared. */
  assert(asked({ name: "Copenhagen plank", logHint: "" }),
     "…as does a name the category rules resolve to tendon work");

  is(app.parseHints({ logHint: "Top load; RPE-1; depth owned Y/N; knee pain during + next AM" }),
     ["Top load", "RPE-1", "depth owned Y/N", "knee pain during + next AM"],
     "hints split on semicolons only — a '+' clause is one instruction, not two");
  is(app.parseHints({ logHint: "" }), [], "no hint, no chips");
  is(app.parseHints({ logHint: "a; b; c; d; e" }).length, 4, "and at most four, so the row stays one line-ish");

  /* The pain field is accented where it is asked for, and present either way, on a logged set. */
  const labelsOf = ex => { app.STATE.focus = app.dayExercises().indexOf(ex); app.STATE.setEdit = null;
    const s = app.getSession(), e = app.entryFor(s, ex);
    e.sets = [{ set: 1, load: "50", reps: "5", rpe: "", painDuring: "", note: "" }]; app.saveSession(s);
    chipsOf(logCardNode())[0].onclick(); return logCardNode(); };
  const real = app.dayExercises().find(e => app.painAsked(e));
  const plain = app.dayExercises().find(e => !app.painAsked(e));
  assert(!!real && !!plain, "the fixture has one of each");
  const askedLbl = c => c.findAll(n => n.classList.contains("lbl") && n.classList.contains("asked")).length;
  const painLbls = c => c.findAll(n => n.classList.contains("lbl") && /pain/i.test(n.text)).length;
  assert(askedLbl(labelsOf(real)) >= 1, "the pain label is accented where the programme asks");
  is(askedLbl(labelsOf(plain)), 0, "…and plain where it does not");
  assert(painLbls(labelsOf(plain)) >= 1,
     "but the field is still there — hiding it would make an empty value unreadable");

  /* Account offers the site the programme talks about, rather than expecting the athlete
     to know that "Knee" is a setting. */
  assert(["knee", "hamstring", ""].includes(app.programPainSite()),
     `programPainSite reads a site off the fixture (got ${JSON.stringify(app.programPainSite())})`);
}

console.log("\nclear early stopping and reopening");
{
  loadFixture("program.v2.sample.json");
  app.STATE.week = 1;
  const ex = app.dayExercises().slice().sort((a, b) => app.prescribedSets(b) - app.prescribedSets(a))[0];
  const n = app.prescribedSets(ex);
  assert(n >= 3, `chose "${ex.name}" with ${n} prescribed sets for the early-stop case`);
  app.STATE.focus = app.dayExercises().indexOf(ex);

  /* Finishing with fewer sets than prescribed is legitimate — cutting a set short for
     pain is exactly the signal the coach wants, not something the UI should block. */
  let C = logCardNode();
  type(setInputs(C)[0], "60");
  actionBtn(C, /Log set 1/).onclick();
  const entry = () => app.getSession().entries[ex.id];
  const exIdx = app.STATE.focus;
  is(entry().sets.length, 1, "one set committed");
  endExercise(logCardNode());
  is(entry().done, true, "ending early marks the exercise done");
  is(entry().sets.length, 1, "…without inventing the sets that were never logged");
  is([app.STATE.focus, questionIn(logCardNode())], [exIdx, "How hard was set 1?"], "and the screen stays put, with the last set still to rate");
  assert(/^Next: /.test(actionBtn(logCardNode(), /^Next/).text), "…and Next as the main button");
  const later = sandbox.setTimeout, seen = [];
  sandbox.setTimeout = f => { f(); return 0; };
  ["1|rpe", "1|rpe", "1|pain"].forEach(k => app.showQuestion(k, { scrollIntoView: () => seen.push(k) }));
  sandbox.setTimeout = later;
  is(seen, ["1|rpe", "1|pain"], "each question is brought clear of that button once, when first asked");

  const reopen = actionBtn(logCardNode(), /Reopen exercise/);
  assert(!!reopen, "a completed exercise can be reopened");
  reopen.onclick();
  assert(!!actionBtn(logCardNode(), /Log set 2/), "reopening brings the editor back");
  is(entry().sets.length, 1, "…and does not touch what was already logged");

  /* A warm-up with zero sets can still be finished. */
  loadFixture("program.v2.sample.json");
  const warm = app.dayExercises().find(e => app.prescribedSets(e) === 1) || app.dayExercises()[0];
  app.STATE.focus = app.dayExercises().indexOf(warm);
  const wCard = logCardNode();
  const skipNoSets = buttonOf(wCard, /Skip exercise/);
  assert(!!skipNoSets, "Skip exercise is explicit with nothing logged yet");
  endExercise(wCard);
  is(app.getSession().entries[warm.id].done, true, "and it skips with an empty sets[]");
  is(app.getSession().entries[warm.id].sets.length, 0, "…exactly zero, not a fabricated set");
}

console.log("\nadding a set, and taking it back");
{
  const entry = ex => app.getSession().entries[ex.id] || app.blankEntry();
  const removeBtn = () => buttonOf(logCardNode(), /^Remove$/);
  const removes = () => removeBtn().getAttribute("aria-label");
  const states = () => chipsOf(logCardNode()).map(c => c.getAttribute("data-state"));
  const del = (i, re) => { chipsOf(logCardNode())[i].onclick();
    const b = actionBtn(logCardNode(), re || /Delete set/); b.onclick(); b.onclick(); };
  /* `sets` prescribed, `logged` of them logged, in the first of two exercises. */
  const setup = (sets, logged) => {
    const [ex] = loadSynthetic([{ name: "Row", sets, reps: "8" }, { name: "Press", sets: "3", reps: "8" }]);
    app.STATE.focus = 0; app.STATE.setEdit = null;
    if(logged)type(setInputs(logCardNode())[0], "50");
    for(let i = 0; i < logged; i++)actionBtn(logCardNode(), /^Log /).onclick();
    app.goFocus(0);
    return ex;
  };

  /* Mid-exercise: on the exercise, one tap each way. */
  let ex = setup("3", 1);
  assert(!removeBtn(), "a set the programme asked for has no Remove beside it");
  buttonOf(logCardNode(), /^Add a set$/).onclick();
  is([app.targetSets(ex, entry(ex)), states().length], [4, 4], "Add a set adds one to the plan");
  is(removes(), "Remove set 4", "…and Remove appears, naming the extra set");
  assert(chipsOf(logCardNode()).slice(2).length === 2 && chipsOf(logCardNode()).slice(2).every(c => c.tagName === "SPAN" && !c.onclick), "…while upcoming chips stay inert");
  removeBtn().onclick();
  is([app.targetSets(ex, entry(ex)), states().length, entry(ex).setTarget], [3, 3, null], "Remove puts the plan back as it was");
  assert(!removeBtn(), "…and goes no further than the programme");
  buttonOf(logCardNode(), /^Add a set$/).onclick(); buttonOf(logCardNode(), /^Add a set$/).onclick();
  removeBtn().onclick();
  is(removes(), "Remove set 4", "two extras come off one at a time");
  const capped = entry(ex); capped.setTarget = 12;
  const cs = app.getSession(); cs.entries[ex.id] = capped; app.saveSession(cs);
  assert(buttonOf(logCardNode(), /^Add a set$/).hidden, "there is no Add at the twelve-set limit");

  /* A typed set is not thrown away by one tap. */
  ex = setup("2", 2);
  actionBtn(logCardNode(), /^Add a set$/).onclick();
  type(setInputs(logCardNode())[0], "55");
  app.renderMain();
  const C = logCardNode(), rm = buttonOf(C, /^Remove$/);
  rm.onclick();
  is([entry(ex).draft.load, app.targetSets(ex, entry(ex))], ["55", 3], "one tap on Remove keeps a set that has been typed");
  assert(/Tap again/.test(rm.text), "…and says it needs another");
  rm.onclick();
  is([app.targetSets(ex, entry(ex)), entry(ex).sets.length, app.draftDirty(entry(ex))], [2, 2, false],
     "the second tap removes the extra set and what was typed in it");
  is(entry(ex).done, true, "…which leaves the finished exercise finished");

  /* Deleting a logged set gives its slot back. */
  ex = setup("3", 3);
  actionBtn(logCardNode(), /^Add a set$/).onclick();
  actionBtn(logCardNode(), /^Log set/).onclick(); app.goFocus(0);
  is([entry(ex).sets.length, entry(ex).done], [4, true], "an extra set can be logged");
  actionBtn(logCardNode(), /Reopen exercise/).onclick();
  del(3);
  is([entry(ex).sets.length, app.targetSets(ex, entry(ex))], [3, 3], "deleting it shrinks the plan with it");
  is(states(), ["done", "done", "done"], "…leaving no empty planned set behind");
  del(2);
  is([entry(ex).sets.length, app.targetSets(ex, entry(ex))], [2, 3], "the plan never drops below the programme's own sets");
  ex = setup("4", 1);
  const low = app.getSession(); low.entries[ex.id].setTarget = 2; app.saveSession(low);
  del(0);
  is(app.targetSets(ex, entry(ex)), 2, "…and deleting never raises a plan the athlete made shorter");
  ex = setup("3", 3);
  const over = app.getSession(); over.entries[ex.id].done = false; over.entries[ex.id].setTarget = 4;
  over.entries[ex.id].sets.push({ ...over.entries[ex.id].sets[0], set: 4 }, { ...over.entries[ex.id].sets[0], set: 5 });
  app.saveSession(over);
  del(4);
  is([entry(ex).sets.length, app.targetSets(ex, entry(ex))], [4, 4], "sets logged past the plan do not shrink it early");

  /* Rounds. */
  [ex] = loadSynthetic([{ name: "Circuit", sets: "2 rounds", reps: "10 swings" }]);
  app.STATE.focus = 0; app.STATE.setEdit = null;
  const roundBtn = () => buttonOf(logCardNode(), /^Round \d/);
  roundBtn().onclick();
  assert(!removeBtn(), "no Remove beside the programme's own rounds");
  buttonOf(logCardNode(), /^Add a round$/).onclick();
  is([app.targetSets(ex, entry(ex)), removes()], [3, "Remove round 3"], "a round can be added before the circuit is done");
  is(app.statusLine(ex, entry(ex)), "1 of 3 rounds completed", "Overview counts it");
  removeBtn().onclick();
  is([app.targetSets(ex, entry(ex)), chipsOf(logCardNode()).length], [2, 3], "…and taken back, leaving two rounds and the total time");
}

console.log("\na finished exercise stays finished until something in it changes");
{
  const entry = ex => app.getSession().entries[ex.id];
  const finished = () => {
    const [ex] = loadSynthetic([{ name: "Row", sets: "2", reps: "8" }, { name: "Press", sets: "3", reps: "8" }]);
    app.STATE.focus = 0; app.STATE.setEdit = null;
    type(setInputs(logCardNode())[0], "50");
    actionBtn(logCardNode(), /Log set 1/).onclick(); actionBtn(logCardNode(), /^Log set/).onclick();
    app.goFocus(0);
    return ex;
  };
  const reopen = () => actionBtn(logCardNode(), /Reopen/).onclick();

  let ex = finished();
  const stamp = app.getSession().editedAt;
  reopen();
  assert(!actionBtn(logCardNode(), /Reopen exercise/) && !!actionBtn(logCardNode(), /^Next/), "Reopen shows the editor");
  is([entry(ex).done, app.getSession().editedAt], [true, stamp], "…without un-finishing it or marking the session edited");
  chipsOf(logCardNode())[0].onclick();
  actionBtn(logCardNode(), /Cancel/).onclick();
  app.stepFocus(1);
  is([entry(ex).done, app.getSession().editedAt], [true, stamp], "opening a set, cancelling and moving on leaves it finished");
  app.stepFocus(-1);
  assert(!!actionBtn(logCardNode(), /Reopen exercise/), "…and it comes back as finished");
  reopen(); app.setView("list"); app.setView("focus");
  assert(!!actionBtn(logCardNode(), /Reopen exercise/), "a look at Overview closes it too");

  reopen();
  chipsOf(logCardNode())[0].onclick();
  const load = setInputs(logCardNode())[0];
  type(load, "60");
  is(entry(ex).done, false, "a changed value makes it unfinished, so the unsaved change stays on show");
  is(app.typedDrafts(app.getSession()).length, 1, "…and Finish session asks about it");
  actionBtn(logCardNode(), /Cancel/).onclick();
  is(entry(ex).done, true, "cancelling that change puts it back");
  chipsOf(logCardNode())[0].onclick();
  type(setInputs(logCardNode())[0], "60");
  actionBtn(logCardNode(), /Save set 1/).onclick();
  app.stepFocus(1); app.stepFocus(-1);
  is([entry(ex).done, entry(ex).sets[0].load], [false, "60"], "a saved change counts");
  actionBtn(logCardNode(), /^Next/).onclick();
  is(entry(ex).done, true, "Next finishes it again");
  app.goFocus(0); reopen();
  actionBtn(logCardNode(), /^Next/).onclick();
  is([entry(ex).done, app.STATE.focus], [true, 1], "…as it does with nothing changed");

  /* A phone that cannot save leaves it open, still knowing how it was opened. */
  app.goFocus(0); reopen(); PHONE_FULL = true;
  actionBtn(logCardNode(), /^Next/).onclick();
  assert(app.STATE.focus === 0 && !actionBtn(logCardNode(), /Reopen exercise/), "a Next that did not save stays in the open editor");
  PHONE_FULL = false;
  chipsOf(logCardNode())[0].onclick(); type(setInputs(logCardNode())[0], "61");
  is(entry(ex).done, false, "…where a change still makes it unfinished");
  actionBtn(logCardNode(), /Cancel/).onclick();
  is(entry(ex).done, true, "…and taking it back finishes it again");

  /* Adding a set before the session starts is a plan, not a start. */
  const [plain] = loadSynthetic([{ name: "Row", sets: "2", reps: "8" }]);
  app.STATE.focus = 0;
  buttonOf(logCardNode(), /^Add a set$/).onclick();
  is([app.sessionStored(), app.targetSets(plain, entry(plain))], [false, 3], "adding a set does not start the session, and is kept");
  buttonOf(logCardNode(), /^Remove$/).onclick();
  is([app.sessionStored(), app.targetSets(plain, entry(plain))], [false, 2], "nor does taking it back");
  type(setInputs(logCardNode())[0], "62,5"); PHONE_FULL = true;
  actionBtn(logCardNode(), /Log set 1/).onclick(); PHONE_FULL = false;
  actionBtn(logCardNode(), /Log set 1/).onclick();
  is([entry(plain).sets.map(r => r.load), app.sessionStored()], [["62,5"], true], "a set typed with a comma is logged once, as typed, after a failed save");

  ex = finished();
  const card = logCardNode();
  actionBtn(card, /^Add a set$/).onclick();
  assert(!card.classList.contains("done"), "a card that has become unfinished stops looking finished");
  buttonOf(card, /^Remove$/).onclick();
  assert(card.classList.contains("done"), "…and looks finished again when the change is taken back");

  ex = finished(); reopen();
  chipsOf(logCardNode())[1].onclick();
  const d = actionBtn(logCardNode(), /Delete set/); d.onclick(); d.onclick();
  is(entry(ex).done, false, "deleting a set counts");
  type(setInputs(logCardNode())[0], "50");
  actionBtn(logCardNode(), /^Log set/).onclick();
  is([entry(ex).done, app.STATE.focus], [true, 0], "logging the last set finishes it, even back to what it was");

  /* Ended early, then opened: the unlogged sets are still there, and still not a change. */
  ex = finished();
  const s = app.getSession(); s.entries[ex.id].sets.pop(); app.saveSession(s); app.renderMain();
  actionBtn(logCardNode(), /^Add a set$/).onclick();
  is([app.targetSets(ex, entry(ex)), setLabel(logCardNode()), entry(ex).done], [2, "Set 2 of 2", true],
     "Add a set on one that was ended early opens the next planned set, not an extra");
  buttonOf(logCardNode(), /^Add a set$/).onclick();
  is(app.targetSets(ex, entry(ex)), 3, "a second tap is an extra");
  buttonOf(logCardNode(), /^Remove$/).onclick(); buttonOf(logCardNode(), /^Add a set$/).onclick();
  type(setInputs(logCardNode())[0], "52");
  is(entry(ex).done, false, "typing a set counts");
  endExercise(logCardNode());
  is([entry(ex).done, entry(ex).sets.length], [true, 2], "ending it finishes it again");

  /* Circuits, by both routes in. */
  const [amrap] = loadSynthetic([{ name: "AMRAP", sets: "AMRAP 12", reps: "10 swings" }]);
  app.STATE.focus = 0;
  const field = i => logCardNode().findAll(n => n.classList.contains("circuitresult"))[0]
    .findAll(n => n.tagName === "INPUT")[i];
  type(field(0), "4");
  buttonOf(logCardNode(), /^Save result/).onclick();
  buttonOf(logCardNode(), /✓ 4 rounds/).onclick();
  type(field(0), "5");
  is([entry(amrap).done, entry(amrap).reps], [true, "4 rounds"], "a change being typed leaves a finished result as it was");
  assert(/change not saved/.test(app.statusLine(amrap, entry(amrap))), "…and is named in the list");
  buttonOf(logCardNode(), /^Save result/).onclick();
  is([entry(amrap).done, entry(amrap).reps], [true, "5 rounds"], "saving the new result keeps it finished");
}

console.log("\nthe typed summary — auto-follows sets until overridden");
{
  loadFixture("program.v2.sample.json");
  app.STATE.week = 1;
  const ex = app.dayExercises()[1];
  app.STATE.focus = 1;
  let C = logCardNode();
  type(setInputs(C)[0], "60");
  type(setInputs(C)[1], "5");
  actionBtn(C, /Log set 1/).onclick();
  answer(logCardNode(), "7");

  let e = app.getSession().entries[ex.id];
  /* This fixture row is a timed hold, so the derived value carries the metric's unit —
     "5s", never a bare "5" that reads as five reps. */
  const unit = app.metricOf(ex).unit;
  is([e.load, e.reps, e.rpe], ["60", "5" + unit, "7"],
     "the summary auto-fills from the one set logged, unit and all");
  is(e.summaryAuto, true, "and is still following");

  /* Open "Summary & notes" and edit the load directly — a deliberate override. */
  const summary = C.findAll(n => n.tagName === "DETAILS").find(d => /Summary/.test(d.text));
  const loadField = summary.findAll(n => n.tagName === "INPUT")[0];
  type(loadField, "65");
  e = app.getSession().entries[ex.id];
  is(e.load, "65", "editing the summary directly overrides the derived value");
  is(e.summaryAuto, false, "…and turns off auto-follow for this entry");

  /* Committing another set must not clobber the manual override. */
  C = logCardNode();
  actionBtn(C, /Log set 2/).onclick();
  is(app.getSession().entries[ex.id].load, "65", "a later commit does not overwrite the manual summary");
}

console.log("\nexport — whitelist, never a leaked app-local key");
{
  loadFixture("program.v2.sample.json");
  app.STATE.week = 1;
  const ex = app.dayExercises().find(e => /front squat/i.test(e.name)) || app.dayExercises()[1];
  const s = app.getSession();
  const e = (s.entries[ex.id] = { done: true, load: "80", reps: "3x4", rpe: "7",
    painDuring: "3", notes: "dropped after set 1", sets: [], draft: { load: "80", reps: "4", rpe: "7", painDuring: "", note: "" },
    summaryAuto: false });
  e.sets.push({ set: 1, load: "100", reps: "4", rpe: "9", painDuring: "3", note: "too heavy" });
  e.sets.push({ set: 2, load: "80",  reps: "4", rpe: "7", painDuring: "3", note: "" });
  e.sets.push({ set: 3, load: "80",  reps: "4", rpe: "7", painDuring: "2", note: "" });
  e.sets.push({ set: 4, load: "",    reps: "",  rpe: "",  painDuring: "",  note: "" });   // untouched
  app.saveSession(s);

  const out = app.buildSessionExport();
  is(out.schema, "tp-session-3", "schema stays tp-session-3 — the summary contract did not change shape");
  is(out.athleteId, "fixture-slug", "athleteId taken from meta, not re-slugged from the name");
  const entry = out.entries.find(x => x.exercise === ex.name);
  is(entry.sets.length, 3, "the blank 4th row is dropped from the export");
  is(entry.sets.map(r => r.set), [1, 2, 3], "sets are renumbered contiguously");
  is(entry.sets[0], { set: 1, load: "100", reps: "4", rpe: "9", painDuring: "3", note: "too heavy" },
     "set 1 keeps every field");
  is([entry.load, entry.reps, entry.rpe], ["80", "3x4", "7"],
     "a manually-overridden summary is exported as typed, not recomputed from sets");
  is(Object.keys(entry).sort(),
     ["done", "exercise", "load", "notes", "painDuring", "prescribed", "reps", "rpe", "sets"].sort(),
     "no app-local key (draft, summaryAuto, …) reaches the export — this fixture declares no category");
  assert(!("draft" in entry) && !("summaryAuto" in entry), "draft and summaryAuto specifically are absent");
  assert(out.entries.every(x => Array.isArray(x.sets)), "every entry has a sets array");
  assert(out.entries.every(x => x.prescribed && "load" in x.prescribed), "prescribed denormalised into every entry");
  assert(out.entries.length === app.dayExercises().length, "untouched exercises are still exported");
  is(out.tracking.perSetLogging, true, "tracking always records per-set logging as available now");
  const untouched = out.entries.find(x => x.exercise !== ex.name);
  is(untouched.sets, [], "an untouched exercise exports sets: []");
}

console.log("\nfinishedAt — finished, not finished, or not known");
{
  const prog = loadFixture("program.v2.sample.json");
  const at = "2026-07-27T17:41:52.310Z";
  const built = lifecycle => app.buildSessionPayload(
    { week: 1, day: prog.meta.days[0], date: "2026-07-27", session: {}, entries: {}, ...lifecycle }, prog);
  is(built({ status: "sealed", sealedAt: at }).finishedAt, at, "a finished session carries when");
  is(built({ status: "open", sealedAt: "" }).finishedAt, "", "an open one says not finished");
  assert(!("finishedAt" in built({})), "a record from before Finish existed leaves the key out: not known");
  assert(!("finishedAt" in built({ status: "sealed", sealedAt: "" })),
    "and a finish with no time is never exported as not finished");
  is(built({ status: "sealed", sealedAt: at }).schema, "tp-session-3", "with no new schema version");
}

console.log("\nexport respects the selected week");
{
  loadFixture("program.v2.sample.json");
  app.STATE.week = 2;
  const out = app.buildSessionExport();
  is(out.week, 2, "export records the selected week");
  const names = new Set(app.dayExercises().map(e => e.name));
  assert(out.entries.every(x => names.has(x.exercise)), "entries match week 2's exercises");
}

console.log("\ntp-program-1 export still works (v1 fallback)");
{
  loadFixture("program.sample.json");
  const out = app.buildSessionExport();
  is(out.schema, "tp-session-3", "a v1 programme still exports the current session schema");
  is(out.athleteId, "sample-athlete", "athleteId derived by slugging meta.athlete when absent");
  assert(out.entries.every(x => Array.isArray(x.sets)), "sets array present even with nothing logged");
}

console.log("\nprogramme revision — displayed and stamped on the export");
{
  /* The v2 fixture is deliberately at v3, not v1: a test that passes because the
     expected value happens to be 1 would also pass with the field hard-wired. */
  loadFixture("program.v2.sample.json");
  is(app.progVersion(), 3, "version read from meta.version");
  is(app.buildSessionExport().programVersion, 3, "and stamped on the export");
  app.setView("list"); app.renderAll();
  assert(/·\s*v3$/.test(stubFor("#ctxSub").text),
         `shown in the date view's header context (got ${JSON.stringify(stubFor("#ctxSub").text)})`);

  /* A programme from before the revision convention. The app must not invent "v1". */
  loadFixture("program.sample.json");
  is(app.progVersion(), 0, "an unversioned programme reads as 0");
  is(app.buildSessionExport().programVersion, 0, "exported as 0, not omitted");
  app.setView("list"); app.renderAll();
  assert(!/v\d/.test(stubFor("#ctxSub").text),
         "and no version is claimed in the header");

  /* Junk in meta.version must not put "vNaN" on screen or in a log file. */
  loadFixture("program.v2.sample.json");
  for(const junk of ["", "two", -1, 0, null, {}]){
    app.PROGRAM.meta.version = junk;
    is(app.progVersion(), 0, `meta.version ${JSON.stringify(junk)} reads as 0`);
  }
  app.PROGRAM.meta.version = "4";
  is(app.progVersion(), 4, "a numeric string still works");
}

console.log("\npain on waking — a pre-session field, not a next-morning one");
{
  loadFixture("program.v2.sample.json");
  app.STATE.week = 1;

  /* Reachable at check-in, before a single set is logged, and never a gate on Start. */
  app.setView("list");
  const checkin = checkinCard();
  assert(!!checkin && checkin.classList.contains("checkin"), "the check-in renders on the date view");
  assert(!checkin.classList.contains("card"),
         "as a hairline block rather than another nested card");
  app.setView("focus");
  assert(!checkinCard(), "and never inside the focus logger");
  assert(!cards().some(c => c.classList.contains("checkin")),
         "…which the logger's own render confirms");
  app.setView("list");
  const labels = labelsIn(checkin);
  assert(labels.some(t => /on waking/i.test(t)),
         `labelled for the morning reading (got ${JSON.stringify(labels)})`);
  is(labels[0], "Knee pain on waking", "and it is the first field, not buried under bodyweight");
  assert(!labels.some(t => /next AM/i.test(t)), "the old next-morning field is gone");

  const s = app.getSession();
  s.session.amPainOnWaking = "4";
  app.saveSession(s);
  const out = app.buildSessionExport();
  is(out.session.amPainOnWaking, "4", "the reading round-trips into the export");
  assert(!("amPainNextDay" in out.session), "and amPainNextDay is not exported at all");
  is(out.tracking.painOnWaking, true, "tracking says the field was available");
  assert(!("painNextMorning" in out.tracking), "the old tracking key is gone too");

  /* Switched off, the key keeps its shape so the coach never probes for it. */
  app.SETTINGS.painOnWaking = false;
  const off = app.buildSessionExport();
  is(off.tracking.painOnWaking, false, "switching it off is recorded");
  assert("amPainOnWaking" in off.session, "but the key still ships, so silence is readable");
  assert(!labelsIn(checkinCard()).some(t => /on waking/i.test(t)), "and the input is not rendered");
  app.SETTINGS.painOnWaking = true;

  /* The check-in's own one-line summary is the only place "did I fill this in?" is
     answered, so it has to be right in both directions. */
  is(app.checkinSummary(app.getSession()), "knee pain 4/10", "the closed summary reports the reading");
  is(app.checkinFilled(app.getSession()), true, "and the session counts as filled");
  is(app.checkinSummary({ session: {} }), "Not filled", "an untouched session says so plainly");
  is(app.checkinFilled({ session: {} }), false, "…and reports itself as unfilled");
}

["program.sample.json", "program.v2.sample.json"].forEach(fixture => {
  console.log(`\npain is 0 to 10 in every field (${fixture})`);
  loadFixture(fixture);
  app.STATE.week = 1; app.STATE.focus = 1; app.STATE.setEdit = null;
  const ex = app.dayExercises()[1];
  const entry = () => app.getSession().entries[ex.id];
  const summary = () => logCardNode().findAll(n => n.tagName === "DETAILS").find(d => /Summary/.test(d.text));
  const clean = msg => assert(!/"55"/.test(store.get(app.sessionKey()) + JSON.stringify(app.buildSessionExport())), msg);

  /* The check-in. */
  app.setView("list");
  const checkin = checkinCard(), waking = painInputIn(checkin);
  type(waking, "5"); type(waking, "55");
  is(app.getSession().session.amPainOnWaking, "", "55 on waking is not saved, and neither is the 5 on the way to it");
  assert(/0 to 10/.test(painWarning(checkin)), "…and the check-in says why");
  is([waking.value, waking.getAttribute("aria-invalid")], ["55", "true"], "…leaving what was typed on screen, marked");
  type(waking, "10");
  is([app.getSession().session.amPainOnWaking, painWarning(checkin), waking.getAttribute("aria-invalid")],
     ["10", "", "false"], "10 is saved and the warning goes");
  ["-1", "10.5", "1e1"].forEach(v => { type(waking, v);
    is(app.getSession().session.amPainOnWaking, "", `${v} is not saved`); });
  ["0", "7.5", ""].forEach(v => { type(waking, v);
    is([app.getSession().session.amPainOnWaking, painWarning(checkin)], [v, ""], `${JSON.stringify(v)} is saved as typed`); });
  /* A number field holding text it cannot read ("3,5" on some phones) reports "". */
  waking.validity = { badInput: true }; type(waking, "");
  assert(/0 to 10/.test(painWarning(checkin)), "a value the field cannot read is explained too");

  /* A logged set: it still saves, without the score. */
  let C = logCardNode();
  type(setInputs(C)[0], "80"); actionBtn(C, /Log set 1/).onclick();
  C = logCardNode(); chipsOf(C)[0].onclick(); C = logCardNode();
  type(setInputs(C)[0], "85"); type(painInputIn(C), "55");
  assert(/0 to 10/.test(painWarning(C)), "the set editor says why");
  actionBtn(C, /Save set 1/).onclick();
  is([entry().sets[0].load, entry().sets[0].painDuring, entry().painDuring], ["85", "", ""], "the change is saved without the impossible score");
  clean("55 is in neither the saved session nor the export");
  C = logCardNode(); chipsOf(C)[0].onclick(); C = logCardNode();
  type(painInputIn(C), "4"); actionBtn(C, /Save set 1/).onclick();
  is([entry().sets[0].painDuring, entry().painDuring], ["4", "4"], "a real score saves as before");

  /* Summary & notes. */
  const sum = summary();
  type(painInputIn(sum), "55");
  is([entry().painDuring, entry().sets[0].painDuring], ["", "4"], "the summary refuses it and leaves the set alone");
  assert(/0 to 10/.test(painWarning(sum)), "…and says why");
  clean("55 is still in neither place");
});

console.log("\npain is 0 to 10 in conditioning too");
{
  const rows = loadSynthetic([{ name: "Rounds", sets: "3 rounds", reps: "10 swings", logHint: "Round splits" }]);
  const entry = () => app.getSession().entries[rows[0].id];
  app.STATE.focus = 0; app.STATE.setEdit = null;
  buttonOf(logCardNode(), /^Round 1 of 3/).onclick();
  buttonOf(logCardNode(), /Round done/).onclick();
  let C = logCardNode();
  type(painInputIn(C), "55");
  assert(/0 to 10/.test(painWarning(C)), "a round says why");
  buttonOf(C, /Save round 1/).onclick();
  is([entry().sets.length, entry().sets[0].painDuring], [1, ""], "the round is kept without it");

  buttonOf(logCardNode(), /Total time/).onclick();
  C = logCardNode(); type(painInputIn(C), "55");
  assert(/0 to 10/.test(painWarning(C)), "the whole circuit refuses it and says why");
  type(painInputIn(C), "3"); buttonOf(C, /^Save$/).onclick();
  is(entry().painDuring, "3", "…and takes a real one");

  const final = loadSynthetic([{ name: "For time", sets: "For time", reps: "21-15-9 thrusters" }]);
  app.STATE.focus = 0; app.STATE.setEdit = null;
  type(logCardNode().findAll(n => n.classList.contains("circuitresult"))[0].querySelector("input"), "8:42");
  buttonOf(logCardNode(), /^Save result/).onclick(); buttonOf(logCardNode(), /Time 8:42/).onclick();
  C = logCardNode();
  type(painInputIn(C), "55");
  is([app.getSession().entries[final[0].id].painDuring, /0 to 10/.test(painWarning(C))], ["", true],
     "the final result refuses it and says why");
  assert(!/"55"/.test(store.get(app.sessionKey()) + JSON.stringify(app.buildSessionExport())),
     "55 is in neither the saved session nor the export");
}

console.log("\na stored pain score outside 0 to 10 opens, and is not rewritten");
{
  loadFixture("program.v2.sample.json");
  app.STATE.week = 1; app.STATE.focus = 1; app.STATE.setEdit = null;
  const ex = app.dayExercises()[1];
  type(setInputs(logCardNode())[0], "80"); actionBtn(logCardNode(), /Log set 1/).onclick();
  const old = app.getSession(), e = old.entries[ex.id];
  old.session.amPainOnWaking = "55"; e.sets[0].painDuring = "55"; e.painDuring = "55";
  app.saveSession(old);
  const raw = store.get(app.sessionKey());

  app.setView("list");
  const checkin = checkinCard();
  is([painInputIn(checkin).value, /0 to 10/.test(painWarning(checkin)), /Not saved/.test(painWarning(checkin))],
     ["55", true, false], "the check-in shows the stored value and flags it, without claiming it was not saved");
  chipsOf(logCardNode())[0].onclick();
  is(painInputIn(logCardNode()).value, "55", "so does the set");
  is(store.get(app.sessionKey()), raw, "opening it changes nothing in storage");
  const out = app.buildSessionExport();
  is([out.session.amPainOnWaking, out.entries.find(x => x.exercise === ex.name).sets[0].painDuring], ["55", "55"],
     "and the export still says what the log says");
  const C = logCardNode();
  type(setInputs(C)[0], "82"); actionBtn(C, /Save set 1/).onclick();
  is([app.getSession().entries[ex.id].sets[0].load, app.getSession().entries[ex.id].sets[0].painDuring], ["82", "55"],
     "editing the load leaves the old score alone");

  /* Typed but not logged yet, in a draft or an open edit an earlier build stored. */
  const s = app.getSession(), row = s.entries[ex.id].sets[0];
  s.entries[ex.id].draft = { load: "90", reps: "5", rpe: "", painDuring: "55", note: "", dirty: true,
    edited: { load: true, reps: true, painDuring: true } };
  row.painDuring = "2"; row.edit = { load: "85", reps: "", rpe: "", painDuring: "55", note: "" };
  store.set(app.sessionKey(), JSON.stringify(s));
  app.confirmTypedDrafts(() => {}, "x"); sheetButton(/^Log|^Save/).onclick();
  const sets = app.getSession().entries[ex.id].sets;
  is(sets.map(r => [r.load, r.painDuring]), [["85", "2"], ["90", ""]], "a stored draft or open edit cannot log it now");
}

console.log("\nview modes — Overview (read-only) vs Log (one exercise)");
{
  loadFixture("program.v2.sample.json");
  app.STATE.week = 1;
  const exs = app.dayExercises();
  assert(exs.length >= 3, `the day has ${exs.length} exercises to page through`);


  app.setView("list");
  const overviewCards = exCards();
  is(overviewCards.length, exs.length, "Overview renders every exercise");
  overviewCards.forEach(c => {
    is(c.findAll(n => n.tagName === "INPUT" || n.tagName === "TEXTAREA" || n.tagName === "SELECT").length, 0,
       `Overview card for "${c.find(n=>n.classList.contains("ex-name")).text}" has zero inputs`);
  });
  is(pips().length, 0, "and no pips");

  app.setView("focus");
  is(exCards().length, 1, "Log view renders exactly one card");
  is(exCards()[0].find(n => n.classList.contains("ex-name")).text, exs[0].name, "…the first one");
  is(pips().length, exs.length, "one pip per exercise");
  is(stubFor("#navCount").text, `1 / ${exs.length}`, "the counter says where you are");
  is(stubFor("#prevBtn").disabled, true, "Prev is dead on the first exercise");
  is(stubFor("#nextBtn").disabled, false, "Next is live");

  app.stepFocus(1);
  is(app.STATE.focus, 1, "Next advances");
  is(exCards()[0].find(n => n.classList.contains("ex-name")).text, exs[1].name, "and the card follows");
  app.stepFocus(-1);
  is(app.STATE.focus, 0, "Prev goes back");
  app.stepFocus(-1);
  is(app.STATE.focus, 0, "…and stops at the start rather than going negative");
  app.goFocus(999);
  is(app.STATE.focus, exs.length - 1, "jumping past the end clamps to the last exercise");
  is(stubFor("#nextBtn").disabled, true, "where Next is dead instead");

  /* Ending or skipping deliberately keeps the old forward-navigation behaviour. */
  const isDone = i => !!(app.getSession().entries[exs[i].id] || {}).done;
  app.goFocus(0);
  if(isDone(0)){ actionBtn(logCardNode(),/Reopen exercise/).onclick(); }
  app.goFocus(0);
  endExercise(logCardNode());
  is(app.STATE.focus, 1, "ending moves on to the next exercise");
  is(isDone(0), true, "and the one behind you stays logged");

  const lastIdx = exs.length - 1;
  app.goFocus(lastIdx);
  if(isDone(lastIdx)){ actionBtn(logCardNode(),/Edit result|Reopen exercise/).onclick(); app.goFocus(lastIdx); }
  endExercise(logCardNode());
  is(app.STATE.focus, lastIdx, "and the last exercise has nowhere to advance to");
  is(isDone(lastIdx), true, "…but is still marked done");

  /* Pips have to carry the same truth as the progress bar, or they are decoration. */
  const doneFlags = () => pips().map(p => p.getAttribute("data-done")).join("");
  assert(/1/.test(doneFlags()), `pips mark what is done (${doneFlags()})`);
  is(pips()[app.STATE.focus].getAttribute("aria-current"), "true", "and which one you are on");
  app.goFocus(0);
  is(pips()[0].getAttribute("aria-current"), "true", "tapping a pip moves the focus");

  /* Changing the session must not leave you on exercise 7 of a day that has 4. */
  const other = app.PROGRAM.meta.days.find(d => d !== app.STATE.day);
  app.goFocus(exs.length - 1);
  app.selectDay(other);
  is(app.STATE.focus, 0, "switching day lands on the first exercise not yet done");
  assert(app.STATE.focus < app.dayExercises().length, "and never past the end of the new day");
  is(app.STATE.setEdit, null, "…and any in-progress set edit is cleared");

  app.setView("list");
  is(exCards().length, app.dayExercises().length, "and going back shows everything again");
}

console.log("\ntapping an Overview card opens it in Log");
{
  loadFixture("program.v2.sample.json");
  app.STATE.week = 1;
  app.setView("list");
  const exs = app.dayExercises();
  const idx = exs.length > 1 ? 1 : 0;
  const targetCard = exCards()[idx];
  sandbox.window.scrollY = 640; sandbox.window.pageYOffset = 640;
  targetCard.onclick();
  is(app.viewMode(), "focus", "tapping a card opens the exercise");
  is(app.STATE.focus, idx, "…on the exercise that was tapped");
  is(sandbox.window.scrollY, 0, "Log opens at the top");
  app.setView("list");
  is(sandbox.window.scrollY, 640, "returning to Overview restores its previous position");
}

console.log("\none path through a session");
{
  const today = app.todayISO(), wd = app.weekdayOf(today), before = app.addDays(today, -1);
  const D = `Day 1 (${app.weekdayShort(wd)}) - Squat day`, Y = `Day 2 (${app.weekdayShort(app.weekdayOf(before))}) - Press day`;
  const row = (day, n, name, more) => ({ id: `w1d${day === D ? 1 : 2}e${n}`, week: 1, day, name, sets: "1", reps: "5", load: "60 kg",
    rpe: "", tempo: "", rest: "", logHint: "", focus: "", progression: "", ...more });
  const setup = more => {
    store.clear(); ACTIVE_ELEMENT = null; app.SETTINGS = { ...app.SET_DEFAULTS }; app.APP.source = "personal";
    app.loadProgram({ meta: { schema: "tp-program-2", block: "Path", athlete: "S", athleteId: "s", weeks: 8, days: [D, Y] },
      exercises: [row(D, 1, "Squat"), row(D, 2, "Row"), row(D, 3, "Plank", more), row(Y, 1, "Press"), row(Y, 2, "Curl")] });
    app.sheetClose(); app.SCHEDULE.anchorMonday = app.mondayOf(today); app.showRoute("home");
  };
  const home = () => stubFor("#homeBody"), main = () => stubFor("#main");
  const hb = re => buttonOf(home(), re), mb = re => buttonOf(main(), re);
  const logOne = () => buttonOf(logCardNode(), /^Log set/).onclick();

  setup();
  hb(/^Start session$/).onclick();
  is([app.APP.route, app.viewMode(), app.openState()], ["date", "list", "resume"], "Start on Home starts the session and opens its list");
  is(main().findAll(n => n.classList.contains("ov")).length, 3, "with every exercise on it");
  assert(!!main().find(n => n.id === "checkinHost"), "and the check-in");
  mb(/^Start logging$/).onclick();
  is([app.viewMode(), app.STATE.focus], ["focus", 0], "which leads to the first exercise, with the check-in left alone");

  logOne(); buttonOf(logCardNode(), /^Next: Row$/).onclick(); app.goFocus(2);
  const was = store.get(app.sessionKey());
  app.leaveDate();
  is([app.viewMode(), app.APP.route], ["list", "date"], "the arrow on an exercise goes back to the list");
  assert(!!mb(/^Resume logging$/), "which says Resume once something is logged");
  app.leaveDate();
  is(app.APP.route, "home", "and from the list to Home");
  app.STATE = { week: 1, day: null, block: "", date: today, focus: 0, setEdit: null };
  app.showRoute("home"); hb(/^Resume$/).onclick();
  is([app.viewMode(), app.dayExercises()[app.STATE.focus].name], ["focus", "Plank"], "Resume returns to the exercise last on screen");
  is(store.get(app.sessionKey()), was, "and looking around has not touched the session");
  app.showRoute("home"); app.gotoDate(today, "calendar");
  is(app.viewMode(), "list", "opening the date any other way shows the list");
  store.set("tp_on_v1", JSON.stringify({ key: app.sessionKey(), id: "gone" })); app.adoptDate(today);
  is(app.STATE.focus, 1, "an exercise that is no longer there falls back to the first one not finished");
  store.set("tp_on_v1", JSON.stringify({ key: `tp_sess_v1::${before}::${D}`, id: "w1d1e3" })); app.adoptDate(today);
  is(app.STATE.focus, 1, "and so does one last seen in another session");

  app.goFocus(1); logOne(); app.goFocus(2); logOne();
  const finish = buttonOf(logCardNode(), /^Finish session$/);
  assert(!!finish && finish.classList.contains("primary"), "after the last exercise the main button is Finish session");
  finish.onclick();
  is([stubFor("#sheetTitle").text, app.openState()], ["Finish this session?", "resume"], "which asks first");
  sheetButton(/^Finish session$/).onclick();
  is([app.openState(), app.viewMode()], ["review", "list"], "then finishes it and shows the finished list");
  mb(/^Log more$/).onclick(); app.goFocus(2);
  buttonOf(logCardNode(), /^Back to the session$/).onclick();
  is(app.viewMode(), "list", "on a finished session that button only goes back");

  setup({ sets: "3 rounds", name: "Circuit" });
  hb(/^Start session$/).onclick(); app.setView("focus"); app.goFocus(2);
  const s = app.getSession(); app.entryFor(s, app.dayExercises()[2]).done = true; app.saveSession(s);
  assert(!!buttonOf(logCardNode(), /^Finish session$/), "a session that ends on conditioning can be finished from there too");

  /* Home keeps an earlier day's session until it is finished or removed. */
  setup();
  assert(!/Not finished/.test(home().text), "nothing is unfinished on a fresh programme");
  const leave = (date, day, status) => store.set(`tp_sess_v1::${date}::${day}`, JSON.stringify({ week: 1, day, date, ...(status ? { status } : {}), session: {},
    entries: { w1d2e1: { done: true, name: "Press", sets: [{ set: 1, load: "40", reps: "5" }] } } }));
  leave(before, Y, "open"); leave(app.addDays(today, -9), Y); leave(today, D, "open"); app.invalidateSessionIndex(); app.showRoute("home");
  const open = () => home().findAll(n => n.classList.contains("actrow"));
  is(open().length, 1, "an unfinished session from yesterday is on Home; today's own is not repeated, nor one too old to say whether it was finished");
  assert(/Press day1 of 2 done · Open/.test(open()[0].text), `saying what it was and how far it got (got "${open()[0].text}")`);
  open()[0].onclick();
  is([app.STATE.date, app.STATE.day, app.viewMode()], [before, Y, "list"], "tapping it opens that session");
  assert(!!mb(/^Finish session$/) && !!mb(/^Remove session$/), "where it can be finished or removed");
  app.finishSession(); app.showRoute("home");
  is(open().length, 0, "finishing it takes it off Home");
  leave(before, Y, "open"); app.invalidateSessionIndex(); app.gotoDate(before, "home"); app.removeSession(); app.showRoute("home");
  is(open().length, 0, "and so does removing it");
  for(let i = 1; i <= 5; i++) leave(app.addDays(today, -i), Y, "open");
  app.invalidateSessionIndex(); app.showRoute("home");
  is(open().map(n => n.text.slice(0, app.fmtDateLong(before).length)), [1, 2, 3].map(i => app.fmtDateLong(app.addDays(today, -i)).slice(0, app.fmtDateLong(before).length)),
    "a backlog shows its newest three, newest first");

  /* A rest day opens on its list on any install. */
  setup(); const rest = nonTrainingDate(app, [D, Y]);
  app.gotoDate(rest, "home");
  assert(/nothing scheduled/.test(main().text) && !!mb(/^Doing a different day\?$/), "a rest day says so and offers a different day");
}

console.log("\nthe phone's Back follows the screen");
{
  const prog = loadFixture("program.v2.sample.json");
  const win = sandbox.window, timer = sandbox.setTimeout;
  const pop = LISTENERS.filter(l => l[0] === "popstate").map(l => l[1]);
  is(pop.length, 1, "one listener answers Back");
  /* Just enough history: entries, a position, and popstate after a move. */
  let queue = [], entries = [null], at = 0, left = false, pushes = 0;
  const travel = n => { at += n; if(at < 0){ left = true; at = 0; return; } const state = entries[at]; queue.push(() => pop[0]({ state })); };
  const flush = () => { for(let n = 0; queue.length && n < 50; n++) queue.shift()(); };
  win.history = { get state(){ return entries[at]; }, go: travel,
    pushState(state){ entries = entries.slice(0, at + 1).concat(state); at++; pushes++; } };
  sandbox.setTimeout = fn => { queue.push(fn); return 1; };
  const where = () => [app.APP.route, app.APP.route === "date" ? app.viewMode() : "", stubFor("#sheetWrap").classList.contains("in")];
  const back = () => { const had = pushes; travel(-1); flush(); is(pushes, had, "…and Back itself adds nothing to history"); return where(); };
  app.BACK.at = 0; app.BACK.timer = null; app.BACK.moving = false; app.sheetClose(); app.APP.source = "personal";
  app.showRoute("home"); flush();
  is(at, 0, "Home adds nothing to history");

  app.openCalendarPage(); flush(); app.gotoDate(app.todayISO(), "calendar"); flush(); app.applyClaim(1, prog.meta.days[0]);
  app.setView("focus"); app.openClaimPicker(); flush();
  is([at, where()], [4, ["date", "focus", true]], "calendar, session, exercise and sheet are four steps deep");
  is(back(), ["date", "focus", false], "Back closes the sheet");
  is(back(), ["date", "list", false], "then leaves the exercise for the session");
  is(back(), ["calendar", "", false], "then returns to the calendar it was opened from");
  is(back(), ["home", "", false], "then Home");
  travel(-1); flush();
  assert(left, "and only then leaves the app");

  /* Buttons on screen go back too, and must not leave dead steps behind them. */
  left = false; app.gotoDate(app.todayISO(), "home"); app.setView("focus"); flush();
  is(at, 2, "a jump straight to an exercise still has its list behind it");
  app.leaveDate(); app.leaveDate(); flush();
  is([at, app.APP.route], [0, "home"], "the arrows on screen take the history back with them");
  app.openAccountPage(); app.openAccountSub("appearance"); flush();
  is(at, 2, "a settings screen sits under Account");
  stubFor("#pageBack").hidden = false;
  is(back()[0], "account", "Back returns to the menu");
  app.openProgrammePage(); flush();
  is(at, 1, "tabs are beside each other, not on top of each other");

  /* A reload can land shallower than the history it kept. */
  app.showRoute("home"); queue = []; app.BACK.timer = null; app.BACK.moving = false;
  entries = [null, { depth: 1 }, { depth: 2 }]; at = 2; app.BACK.at = 2;
  app.showRoute("home"); flush();
  is([at, app.APP.route], [0, "home"], "after a reload the leftover steps are dropped");
  sandbox.setTimeout = timer; delete win.history; app.BACK.at = 0; app.BACK.timer = null;
}

console.log("\nOverview position resets when the workout context changes");
{
  const prog = loadFixture("program.v2.sample.json");
  app.STATE.week = 1;
  app.OVERVIEW_SCROLL = 400; app.selectWeek(2);
  is(app.OVERVIEW_SCROLL, 0, "changing week clears the Overview position");

  const otherDay = prog.meta.days.find(d => d !== app.STATE.day);
  app.OVERVIEW_SCROLL = 400; app.selectDay(otherDay);
  is(app.OVERVIEW_SCROLL, 0, "changing day clears the Overview position");

  app.OVERVIEW_SCROLL = 400; app.selectDate("2020-02-02");
  is(app.OVERVIEW_SCROLL, 0, "changing date clears the Overview position");

  app.OVERVIEW_SCROLL = 400; app.loadProgram(prog);
  is(app.OVERVIEW_SCROLL, 0, "importing a programme clears the Overview position");
}

console.log("\nthere is no drawer, and nothing lacks a home");
{
  /* A regression guard, not history: what must never reappear is a second way to change
     week, day or date. Two independent axes are exactly what drifts out of step with the
     claim. Everything the old accordions held has a home named below. */
  loadFixture("program.v2.sample.json");
  ["renderDrawer", "openDrawer", "closeDrawer", "toggleDrawer", "drawerOpen",
   "weekStepper", "dateRow", "renderDayList", "paintDays", "renderDataSection",
   "accordion"].forEach(name => {
    is(typeof app[name], "undefined", `${name}() is gone`);
  });
  /* The week/day picker survives as the claim picker — one sheet, both halves together,
     and it is the context line that opens it. */
  is(typeof app.openClaimPicker, "function", "the claim picker replaces all three pickers");
  is(typeof app.openCalendarPage, "function", "the calendar replaces the date picker");
  is(typeof app.renderAccountPage, "function", "the Account screen holds the settings");
  is(typeof app.renderProgrammePage, "function", "and the Programme screen import/export");
  /* Appearance and Tracked fields live two taps deep on Account — right for settings
     touched twice a year — but they must still render. */
  const appearance = new El("div"); app.renderAppearance(appearance);
  assert(appearance.findAll(n => n.classList.contains("pal")).length >= 2,
    "Appearance still offers its palettes");
  /* Mono offers accents; Mint keeps its own, so it offers none and clears the attribute
     rather than leaving a Mono accent that no CSS block would match anyway. */
  const accents = host => host.findAll(n => n.classList.contains("acc"));
  is(app.SET_DEFAULTS.accent, "amber", "Mono's default accent is amber");
  /* Spelled out, not read from ACCENTS: dropping one from the list must fail here. */
  is(app.ACCENTS.map(a => a.key), ["amber", "orange", "blue", "violet", "pink"],
    "Mono offers amber, orange, blue, violet and pink");
  app.SETTINGS = { ...app.SET_DEFAULTS, palette: "a", accent: "blue" };
  app.applyTheme();
  const mono = new El("div"); app.renderAppearance(mono);
  is(accents(mono).map(b => b.textContent), ["Amber", "Orange", "Blue", "Violet", "Pink"],
    "and draws a chip for each");
  is(accents(mono).filter(b => b.getAttribute("aria-pressed") === "true").map(b => b.textContent),
    ["Blue"], "with the chosen one — and only it — marked pressed");
  is(app.document.documentElement.dataset.accent, "blue", "the chosen accent reaches <html>");
  app.SETTINGS = { ...app.SET_DEFAULTS, palette: "b", accent: "blue" };
  app.applyTheme();
  const mint = new El("div"); app.renderAppearance(mint);
  is(accents(mint).length, 0, "Mint offers no accent picker");
  assert(!("accent" in app.document.documentElement.dataset), "and carries no data-accent");
  /* An accent whose block is missing or hollow silently renders as amber (amber IS the base
     block), so check each block's declarations. Whether its text is readable is
     contrasttest.js. */
  const block = sel => { const i = html.indexOf(sel + "{");
    return i < 0 ? "" : html.slice(i, html.indexOf("}", i)); };
  ["dark", "light"].forEach(m => app.ACCENTS.filter(a => a.key !== "amber").forEach(a => {
    const own = block(`html[data-theme="a-${m}"][data-accent="${a.key}"]`);
    assert(["--accent", "--on-accent", "--accent-soft", "--accent-ink", "--ring"]
      .every(v => own.includes(v + ":")), `${a.key} ${m} overrides the whole accent family`);
  }));
  app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  const fields = new El("div"); app.renderFields(fields);
  is(fields.findAll(n => n.getAttribute("role") === "switch").length,
    app.FIELD_DEFS.filter(f => !f.fixed).length,
    "and Tracked fields still offers every switch but the always-on one");
}

console.log("\nStateEdit is cleared by every navigation entry point");
{
  loadFixture("program.v2.sample.json");
  app.STATE.week = 1;
  const ex = app.dayExercises()[0];
  app.STATE.focus = 0;
  const s = app.getSession();
  s.entries[ex.id] = { done: false, load: "", reps: "", rpe: "", painDuring: "", notes: "",
    sets: [{ set: 1, load: "60", reps: "5", rpe: "7", painDuring: "", note: "" }],
    draft: { load: "60", reps: "5", rpe: "7", painDuring: "", note: "" }, summaryAuto: true };
  app.saveSession(s);

  const setEditing = () => { app.STATE.setEdit = 0; };
  setEditing(); app.goFocus(1); is(app.STATE.setEdit, null, "goFocus clears it");
  setEditing(); app.selectDay(app.PROGRAM.meta.days[1]); is(app.STATE.setEdit, null, "selectDay clears it");
  app.selectDay(app.PROGRAM.meta.days[0]);
  setEditing(); app.selectDate("2020-02-02"); is(app.STATE.setEdit, null, "selectDate clears it");
  setEditing(); app.selectWeek(2); is(app.STATE.setEdit, null, "selectWeek clears it");
  setEditing(); app.loadProgram(JSON.parse(fs.readFileSync(path.join(ROOT, "samples", "program.v2.sample.json"), "utf8")));
  is(app.STATE.setEdit, null, "loadProgram clears it");
}

console.log("\nmigrating a legacy (pre-set-at-a-time) session on read");
{
  loadFixture("program.v2.sample.json");
  app.STATE.week = 1;
  const ex = app.dayExercises()[1];

  /* The old "Log each set" table: the athlete typed into set 1 only, and propagate()
     copied that load into every row below it with `auto:true` — the exact shape that
     used to export as N sets performed when only one ever was. */
  store.set(app.sessionKey(), JSON.stringify({
    block: "old", athlete: "old", week: 1, day: app.STATE.day, date: app.STATE.date,
    session: { overall: "written by an older build" },
    entries: { [ex.id]: { done: false, load: "", reps: "", rpe: "", painDuring: "", notes: "",
      sets: [
        { set: 1, load: "100", reps: "4", rpe: "9", painDuring: "", note: "", auto: false },
        { set: 2, load: "100", reps: "",  rpe: "",  painDuring: "", note: "", auto: true },
        { set: 3, load: "100", reps: "",  rpe: "",  painDuring: "", note: "", auto: true },
        { set: 4, load: "100", reps: "",  rpe: "",  painDuring: "", note: "", auto: true }
      ] } }
  }));
  let s = app.getSession();
  is(s.entries[ex.id].sets.length, 1, "auto-seeded rows the athlete never typed into are dropped, not exported as sets");
  is(s.entries[ex.id].sets[0].load, "100", "the one real set survives");
  is(s.entries[ex.id].load, "100", "the flat summary derives from the surviving set");
  assert(!("auto" in s.entries[ex.id].sets[0]), "the auto flag itself is gone after migration");
  assert(!!s.entries[ex.id].draft, "a draft object exists after migration");

  const out = app.buildSessionExport();
  is(out.entries.find(x => x.exercise === ex.name).sets.length, 1,
     "and the export reflects exactly one set performed, not four");

  /* Migration must be idempotent: reading twice must not change anything further, and
     must not write to storage the second time. */
  const raw1 = store.get(app.sessionKey());
  app.getSession();
  const raw2 = store.get(app.sessionKey());
  is(raw1, raw2, "a second read is a no-op — migration does not re-run every time");

  /* A pre-existing flat-only entry (per-set logging used to be opt-in) must be promoted
     into one committed set, not silently blanked by derivation. */
  store.set(app.sessionKey(), JSON.stringify({
    block: "old", athlete: "old", week: 1, day: app.STATE.day, date: app.STATE.date,
    session: {},
    entries: { [ex.id]: { done: true, load: "60", reps: "3x5", rpe: "7", painDuring: "", notes: "" } }
  }));
  s = app.getSession();
  is(s.entries[ex.id].sets.length, 1, "a flat-only legacy entry is promoted to one set");
  is(s.entries[ex.id].sets[0], { set: 1, load: "60", reps: "3x5", rpe: "7", painDuring: "", note: "" },
     "carrying the original values");
  is([s.entries[ex.id].load, s.entries[ex.id].reps, s.entries[ex.id].rpe], ["60", "3x5", "7"],
     "and deriving right back to the same flat summary — promotion is a fixpoint");

  /* A ticked box with nothing logged must not gain an invented set. */
  store.set(app.sessionKey(), JSON.stringify({
    block: "old", athlete: "old", week: 1, day: app.STATE.day, date: app.STATE.date,
    session: {},
    entries: { [ex.id]: { done: true, load: "", reps: "", rpe: "", painDuring: "", notes: "" } }
  }));
  s = app.getSession();
  is(s.entries[ex.id].sets.length, 0, "a done exercise with nothing logged stays sets: []");

  /* A session missing `session`/`entries` entirely must not blank the app. */
  store.set(app.sessionKey(), JSON.stringify({ week: 1, day: app.STATE.day }));
  app.setView("list");
  assert(cards().length > 0, "a session with no session/entries keys still renders");

  /* Non-string values in a set row must not make Export do nothing. */
  const s2 = app.getSession();
  s2.entries[ex.id] = { done: true, load: "", reps: "", rpe: "", painDuring: "", notes: "",
                        sets: [{ set: 1, load: 100, reps: 4, rpe: null, painDuring: undefined, note: "" }],
                        draft: app.blankDraft(), summaryAuto: false };
  app.saveSession(s2);
  is(app.buildSessionExport().entries.find(x => x.exercise === ex.name).sets,
     [{ set: 1, load: "100", reps: "4", rpe: "", painDuring: "", note: "" }],
     "numbers and nulls in a set row are coerced, not thrown on");
}

console.log("\nsettings migration — a stored view from an older install is dropped");
{
  store.clear();
  store.set("tp_settings_v1", JSON.stringify({ view: "list", palette: "b" }));
  app.loadSettings();
  is(app.SETTINGS.palette, "b", "an unrelated preference is not disturbed");
  const kept = JSON.parse(store.get("tp_settings_v1"));
  is([kept.sv, "view" in kept], [2, false], "the migration is persisted, without the view");
  app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
}

console.log("\nreload mid-session restores the claim, not the schedule's guess");
{
  /* There is no stored position any more: the claim lives in the session record, so a
     reload re-resolves the open date and reads (week, day) straight off it. This is the
     single most likely subtle bug in the whole revamp — saveSession() writes week/day
     from STATE on every keystroke, so if STATE were re-derived from the schedule the
     next autosave would quietly rewrite the claim. */
  const today = app.todayISO();
  const wd = app.weekdayOf(today);
  const d1 = `Day 1 (${app.weekdayShort(wd)}) - Squat day`;
  const d2 = `Day 2 (${app.weekdayShort(wd % 7 + 1)}) - Press day`;
  store.clear(); ACTIVE_ELEMENT = null; app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  const rows = [];
  for(let w = 1; w <= 4; w++) for(const day of [d1, d2])
    rows.push({ id: `w${w}${day === d1 ? "d1" : "d2"}e1`, week: w, day,
      name: day === d1 ? "Back squat" : "Strict press", sets: "3", reps: "5",
      load: String(90 + w * 5), rpe: "RPE 7", tempo: "", rest: "", logHint: "",
      focus: "", progression: "" });
  app.loadProgram({ meta: { schema: "tp-program-2", block: "Dated", athlete: "Sample",
    athleteId: "sample", weeks: 4, days: [d1, d2] }, exercises: rows });

  is([app.STATE.date, app.STATE.day], [today, d1],
    "a fresh import lands on today, resolved through the schedule");
  is(app.STATE.week, 1, "at the week the anchor puts today in");
  is(app.openState(), "start", "with nothing stored, today is a session waiting to be started");

  /* Two weeks behind the plan — the most common way a block goes off-plan. */
  app.applyClaim(3, d1);
  is(app.openState(), "start", "claiming a week without logging creates nothing");
  is(app.sessionsOn(today).length, 0, "…so browsing weeks never litters the calendar");
  app.startSession();
  is(app.openState(), "resume", "starting a session writes it, and that write IS the claim");
  const c = logCardNode();
  const inputs = setInputs(c);
  type(inputs[0], "97.5"); type(inputs[1], "5");
  actionBtn(c, /^Log set|^Log final/).onclick();

  /* A cold start is a fresh STATE plus today's date, and nothing else. */
  const reload = () => {
    app.STATE = { week: 1, day: null, date: "not-a-date", focus: 0, setEdit: null };
    app.invalidateSessionIndex();
    app.adoptDate(app.todayISO());
  };
  reload();
  is(app.STATE.date, today, "a reload opens today");
  is([app.STATE.week, app.STATE.day], [3, d1],
    "and reads the claimed week and day off the stored session, not the schedule's week 1");
  is(app.dayExercises().map(e => e.load), ["105"],
    "so the prescriptions on screen are the claimed week's");
  is(app.getSession().entries["w3d1e1"].sets[0].load, "97.5",
    "and the set logged before the reload is still there");

  app.saveSession(app.getSession());
  is(JSON.parse(store.get(app.sessionKey())).week, 3,
    "an autosave after the reload keeps the claim rather than overwriting it");

  /* Re-claiming corrects the session in place rather than orphaning it. */
  app.applyClaim(4, d1);
  is(JSON.parse(store.get(app.sessionKey())).week, 4, "re-claiming rewrites the stored week");
  is(app.sessionsOn(today).length, 1, "without leaving a second session on the date");
  is(app.getSession().entries["w4d1e1"]?.sets[0].load, "97.5",
    "and the logged set moves to the claimed week's row");

  /* A different day on the same date is a different session, and adopts its own week. */
  app.applyClaim(2, d2);
  app.startSession();
  is(app.sessionsOn(today).length, 2, "two sessions on one date are allowed and listed");
  app.applyClaim(4, d1);
  app.selectDay(d2);
  is(app.STATE.week, 2, "switching to a day already claimed on this date adopts its week");

  /* A v1 programme has no per-week rows, but the week still has to survive a reload —
     the progression banner is read against it. */
  const v1 = loadFixture("program.sample.json");
  app.applyClaim(5, v1.meta.days[0]);
  app.startSession();
  reload();
  is(app.STATE.week, 5, "a v1 programme restores its claimed week too");
  assert(!app.isV2(), "…and is still read as v1");
}

console.log("\na refresh keeps the screen, a launch starts on Home");
{
  const prog = loadFixture("program.v2.sample.json"), [D, Y] = prog.meta.days, today = app.todayISO();
  const auth = sandbox.window.TPAuth, allowed = auth.canAccessCached, state = auth.getState;
  app.APP.source = "personal";
  /* What the page holds in memory is gone; what the tab and the phone hold is not. */
  const start = () => {
    app.PROGRAM = null; app.VIEW = "list"; app.invalidateSessionIndex();
    app.STATE = { week: 1, day: null, block: "", date: today, focus: 0, setEdit: null };
    Object.assign(app.APP, { route: "entry", sub: null, source: null, from: "home",
      coach: { athlete: null, session: null, week: 0, day: "" }, plan: { at: null, open: {}, scroll: 0 } });
    app.HELD = app.readPlace(); app.bootSurface();
  };
  const refresh = () => { app.syncBack(); start(); };
  const at = () => [app.APP.route, app.APP.sub];
  const open = () => [app.APP.route, app.viewMode(), app.STATE.date, app.STATE.week, app.STATE.day];

  app.showRoute("home"); refresh(); is(at(), ["home", null], "Home stays Home");
  app.openCalendarPage(); refresh(); is(at(), ["calendar", null], "the calendar stays open");
  app.openAccountSub("appearance"); refresh(); is(at(), ["account", "appearance"], "so does a settings screen");
  app.openPlanSub("session", { block: app.blocks()[0].key, week: 2, day: Y }); refresh();
  is([at(), app.APP.plan.at.week], [["programme", "session"], 2], "and a planned session");

  /* Picked, not started: only the place knows. */
  app.gotoDate(today, "calendar"); app.applyClaim(3, Y); refresh();
  is([open(), app.APP.from], [["date", "list", today, 3, Y], "calendar"], "a day picked but not started is still the one on screen, with its way back");
  is(app.sessionsOn(today).length, 0, "and the refresh starts nothing");

  app.startSession(); app.setView("focus"); app.goFocus(1); const ex = app.dayExercises()[1].id;
  const typed = app.getSession(); app.entryFor(typed, app.dayExercises()[1]).draft.load = "42"; app.saveSession(typed);
  const before = store.get(app.sessionKey()); refresh();
  is([open(), app.dayExercises()[app.STATE.focus].id], [["date", "focus", today, 3, Y], ex], "an exercise comes back to that exercise");
  is(store.get(app.sessionKey()), before, "without changing a byte of the session, the typed draft included");

  app.syncBack(); store.set(app.sessionKey(), JSON.stringify({ ...JSON.parse(before), week: 2 })); start();
  is([app.STATE.week, app.viewMode()], [2, "list"], "a stored session's own week wins over the place, and a missing exercise falls back to the list");
  app.applyClaim(1, D); app.startSession(); app.applyClaim(2, Y); refresh();
  is(app.STATE.day, Y, "with two sessions on a date, the one on screen comes back");

  const past = app.addDays(today, -1); app.gotoDate(past, "calendar"); refresh();
  is(app.STATE.date, past, "an earlier date stays open over a refresh");
  tab.clear(); start();
  is([at()[0], app.STATE.date], ["home", today], "and a launch starts on Home, today");

  app.gotoDate(past, "calendar"); app.syncBack();
  const aged = ms => { const p = JSON.parse(tab.get("tp_place_v1")); tab.set("tp_place_v1", JSON.stringify({ ...p, left: p.left - ms })); start(); };
  aged(50000); is([at()[0], app.STATE.date], ["date", past], "a place left under a minute ago is used");
  app.syncBack(); aged(70000); is([at()[0], app.STATE.date], ["home", today], "a reload after a longer idle starts on Home, today");
  app.openCalendarPage(); app.syncBack(); aged(-5000); is(at()[0], "home", "and so does a place from the future, after a clock change");
  app.openCalendarPage(); app.syncBack();
  { const p = JSON.parse(tab.get("tp_place_v1")); delete p.left; tab.set("tp_place_v1", JSON.stringify(p)); start(); }
  is(at()[0], "home", "or one that does not say when it was left");
  /* Reading without a tap for ten minutes, then refreshing: leaving the page is what counts. */
  app.openCalendarPage(); app.syncBack(); tab.set("tp_place_v1", JSON.stringify({ ...JSON.parse(tab.get("tp_place_v1")), left: Date.now() - 600000 }));
  LISTENERS.filter(([t]) => t === "pagehide").forEach(([, fn]) => fn({})); start();
  is(at()[0], "calendar", "a refresh long after the last tap still keeps the screen");

  /* Overnight: taps after midnight must not make yesterday's session today's. */
  const clock = app.todayISO, tomorrow = app.addDays(today, 1);
  for(const started of [false, true]){
    store.delete(`tp_sess_v1::${today}::${D}`); store.delete(`tp_sess_v1::${today}::${Y}`); app.invalidateSessionIndex();
    app.showRoute("calendar"); app.gotoDate(today, "calendar"); app.applyClaim(1, D); if(started) app.startSession();
    app.todayISO = () => tomorrow; app.syncBack(); app.setView("focus"); app.setView("list"); start();
    is([at()[0], app.STATE.date], ["home", tomorrow], `${started ? "a started" : "an unstarted"} session left open overnight refreshes to Home, taps or not`);
    app.showRoute("calendar"); app.gotoDate(today, "calendar"); refresh();
    is([at()[0], app.STATE.date], ["date", today], "but opened on purpose the next day, it stays");
    app.todayISO = clock;
  }

  /* Only looked at: what the app suggested then is not what it suggests now. */
  const clear = () => { [D, Y].forEach(x => store.delete(`tp_sess_v1::${today}::${x}`)); app.invalidateSessionIndex(); app.showRoute("calendar"); };
  const suggest = (week, day) => { app.scheduleForDate = iso => iso === today ? { week, day } : null; };
  const schedule = app.scheduleForDate;
  clear(); suggest(1, D); app.gotoDate(today, "calendar"); app.setView("focus"); app.syncBack(); suggest(2, D); start();
  is(open(), ["date", "list", today, 2, D], "a suggestion that changed is worked out again, and opens on its list");
  clear(); suggest(1, D); app.gotoDate(today, "calendar"); app.syncBack();
  store.set(`tp_sess_v1::${today}::${Y}`, JSON.stringify({ week: 1, day: Y, date: today, status: "open", session: {}, entries: {} })); start();
  is([app.STATE.day, app.openState()], [Y, "resume"], "a session logged for today since then is the one that opens");
  clear(); suggest(1, D); app.gotoDate(today, "calendar"); app.applyClaim(3, Y); refresh(); suggest(2, D); refresh();
  is(open().slice(3), [3, Y], "a day picked by hand is kept, over a second refresh too");
  app.gotoDate(today, "calendar"); refresh();
  is(open().slice(3), [2, D], "until the date is opened again");
  app.scheduleForDate = schedule; clear();

  app.openCalendarPage(); app.syncBack();
  auth.canAccessCached = () => false; auth.getState = () => ({ status: "loading" }); start();
  assert(app.APP.route === "entry" && !!app.HELD, "the place waits while sign-in is being checked");
  auth.canAccessCached = allowed; auth.getState = state; app.bootSurface();
  is([at()[0], app.HELD], ["calendar", null], "and is used once it is done");
  auth.canAccessCached = () => false; auth.getState = () => ({ status: "guest" }); start(); app.syncBack();
  is([at()[0], app.HELD, tab.size], ["entry", null, 0], "signed out, it is dropped");
  auth.canAccessCached = allowed; auth.getState = state;
  tab.set("tp_place_v1", "{not json"); start(); is(at()[0], "home", "a broken place is ignored");
  app.openCalendarPage(); app.APP.source = "sample"; app.syncBack();
  is(tab.size, 0, "the sample leaves no place behind");
  /* The real start-up order: with access already known, subscribing answers at once. */
  const subscribe = auth.subscribe;
  app.APP.source = "personal"; app.openCalendarPage(); app.syncBack();
  app.PROGRAM = null; app.APP.source = null; app.APP.route = "entry"; app.HELD = app.readPlace();
  auth.subscribe = fn => { fn(); return () => {}; }; app.boot(); auth.subscribe = subscribe;
  is(at()[0], "calendar", "start-up opens the screen once, not Home on top of it");
  /* A tapped notification that opens the app, over a session left on screen, whether access
     is known at once or only after the check. */
  for(const late of [false, true]){
    app.sheetClose(); app.APP.source = "personal"; app.showRoute("calendar"); app.gotoDate(today, "calendar"); app.applyClaim(1, D); app.startSession(); app.syncBack();
    const logged = store.get(app.sessionKey());
    app.PROGRAM = null; app.APP.source = null; app.APP.route = "entry"; app.HELD = app.readPlace();
    sandbox.window.location = { hash: "#programme", pathname: "/", search: "" };
    let hash = "#programme", tick = null;
    sandbox.window.history = { state: null, replaceState(){ hash = ""; sandbox.window.location.hash = ""; }, pushState(){}, go(){} };
    if(late){ auth.canAccessCached = () => false; auth.getState = () => ({ status: "loading" }); }
    auth.subscribe = fn => { tick = fn; fn(); return () => {}; }; app.boot(); auth.subscribe = subscribe;
    auth.canAccessCached = allowed; auth.getState = state; if(late) tick();
    is([at()[0], app.APP.notice, app.HELD, hash, stubFor("#sheetWrap").classList.contains("in")], ["programme", false, null, "", false],
      `a tapped notification opens Programme, not the screen that was left (${late ? "after the sign-in check" : "access known at once"})`);
    is(store.get(`tp_sess_v1::${today}::${D}`), logged, "and the session is untouched");
    delete sandbox.window.location; delete sandbox.window.history; app.BACK.timer = null; app.BACK.at = 0;
    clear();
  }
  /* A programme imported from the gate opens before `source` is set. */
  app.APP.source = null; app.openCalendarPage(); app.syncBack();
  is(tab.size, 1, "a programme just imported does");
  app.APP.source = "personal"; app.HELD = null; tab.clear();
}

console.log("\nchanging the week or day never loses what was logged");
{
  /* Exercise ids belong to one week, so everything filed under them has to move with the
     claim. Each case below is a way logged work could vanish, double up or land on the
     wrong exercise. */
  const today = app.todayISO(), wd = app.weekdayOf(today);
  const d1 = `Day 1 (${app.weekdayShort(wd)}) - Squat day`;
  const d2 = `Day 2 (${app.weekdayShort(wd % 7 + 1)}) - Press day`;
  const row = (week, day, i, x) => ({ id: `w${week}d${day === d1 ? 1 : 2}e${i + 1}`, week, day,
    load: "", rpe: "RPE 7", tempo: "", rest: "", logHint: "", focus: "", progression: "", ...x });
  const S = (name, sets = "3", reps = "5") => ({ name, sets, reps });
  /* weeks: [[day-1 rows], …]; every week has the same single day-2 row. */
  const programme = (block, weeks) => ({ meta: { schema: "tp-program-2", block, athlete: "Sample",
      athleteId: "sample", weeks: weeks.length, days: [d1, d2] },
    exercises: weeks.flatMap((list, w) => [...list.map((x, i) => row(w + 1, d1, i, x)),
      row(w + 1, d2, 0, S("Strict press"))]) });
  const open = weeks => {
    store.clear(); ACTIVE_ELEMENT = null;
    app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "list";
    app.loadProgram(programme("Moves", weeks));
    app.sheetClose();                                  /* the new block's start sheet */
    app.applyClaim(1, d1);
  };
  const set = (load, reps = "5") => ({ set: 1, load, reps, rpe: "8", painDuring: "", note: "" });
  /* File work under the row the athlete would have been on. */
  const log = (name, patch) => {
    const s = app.getSession(), ex = app.dayExercises().find(x => x.name === name);
    Object.assign(app.entryFor(s, ex), patch); app.saveSession(s);
  };
  const raw = day => JSON.parse(store.get(`tp_sess_v1::${today}::${day}`));
  const entryOn = name => app.getSession().entries[(app.dayExercises().find(x => x.name === name) || {}).id] || app.blankEntry();
  const exported = name => app.buildSessionExport().entries.find(e => e.exercise === name);
  const sheetOpenNow = () => stubFor("#sheetWrap").classList.contains("in");
  const sheetText = () => stubFor("#sheetTitle").text + stubFor("#sheetCopy").text + stubFor("#sheetBody").text;

  /* On screen, in the saved copy and in the account — with the order changed between weeks,
     so matching by position would put squats under the row. */
  open([[S("Back squat"), S("Barbell row")], [S("Barbell row"), S("Back squat")]]);
  const staged = [];
  sandbox.TPPrograms = sandbox.window.TPPrograms = { getActiveIdentity: () => ({ id: "cloud-programme" }) };
  sandbox.TPSessions = sandbox.window.TPSessions = { stage: (key, id, payload) => staged.push({ key, id, payload }) };
  const typed = { load: "62.5", reps: "8", rpe: "", painDuring: "", note: "", dirty: true, edited: { load: true, reps: true } };
  log("Back squat", { sets: [set("100"), set("105"), set("107.5"), set("110")].map((x, i) => ({ ...x, set: i + 1 })),
    setTarget: 5, done: true, notes: "belt on", load: "110", reps: "4x5" });
  log("Barbell row", { draft: typed });
  app.applyClaim(2, d1);
  is(app.STATE.week, 2, "a week change with every exercise in the new week goes straight through");
  assert(!sheetOpenNow(), "…without asking anything");
  is(entryOn("Back squat").sets.map(x => x.load), ["100", "105", "107.5", "110"],
    "the logged sets, extra ones included, are on screen under the same exercise");
  is([entryOn("Back squat").done, entryOn("Back squat").notes, entryOn("Back squat").setTarget],
    [true, "belt on", 5], "with their done mark, note and adjusted set count");
  is([entryOn("Barbell row").draft.load, entryOn("Barbell row").draft.dirty, entryOn("Barbell row").sets.length],
    ["62.5", true, 0], "a typed set moves too, still typed and still not logged");
  is(Object.keys(raw(d1).entries).sort(), ["w2d1e1", "w2d1e2"], "nothing is left behind to be a second copy");
  is([exported("Back squat").sets.length, exported("Back squat").notes, exported("Barbell row").sets.length],
    [4, "belt on", 0], "the saved copy carries the sets");
  const sent = staged[staged.length - 1];
  is([sent.payload.week, sent.payload.entries.find(e => e.exercise === "Back squat").sets.length], [2, 4],
    "and so does what is sent to the account");
  is([...new Set(staged.map(x => x.key))], [`tp_sess_v1::${today}::${d1}`],
    "under the same key, so the same account row is updated");
  app.applyClaim(1, d1);
  is([entryOn("Back squat").sets.length, Object.keys(raw(d1).entries).sort()], [4, ["w1d1e1", "w1d1e2"]],
    "and changing back brings everything back");
  sandbox.TPPrograms = sandbox.window.TPPrograms = undefined;
  sandbox.TPSessions = sandbox.window.TPSessions = undefined;

  /* Conditioning. */
  open([[S("Couplet", "4 rounds", "10 burpees")], [S("Couplet", "5 rounds", "10 burpees")],
        [S("Couplet", "12 min AMRAP", "10 burpees")]]);
  log("Couplet", { circuit: { ...app.blankCircuit(), mode: "quick", rounds: 2, touched: true },
    sets: [{ ...set("", "As prescribed"), rpe: "" }, { ...set("", "1:42"), set: 2, rpe: "" }] });
  app.applyClaim(2, d1);
  is([entryOn("Couplet").sets.map(x => x.reps), entryOn("Couplet").circuit?.rounds, entryOn("Couplet").circuit?.mode],
    [["As prescribed", "1:42"], 2, "quick"], "conditioning rounds move with their circuit");
  app.applyClaim(3, d1);
  assert(sheetOpenNow() && app.STATE.week === 2,
    "rounds are not silently re-read as an AMRAP result: that asks first");
  app.sheetClose();

  /* Not in the new week: named, and nothing moves until the athlete chooses. */
  open([[S("Back squat"), S("Barbell row"), S("Curl")], [S("Back squat")]]);
  log("Back squat", { sets: [set("100")] });
  log("Barbell row", { sets: [set("60")] });
  app.sealSession();
  const key = `tp_sess_v1::${today}::${d1}`, before = store.get(key);
  app.applyClaim(2, d1);
  assert(sheetOpenNow(), "an exercise the new week does not have stops the change");
  assert(/Barbell row/.test(sheetText()), "and is named");
  assert(!/Back squat|Curl/.test(sheetText()), "while the ones that can move, or hold nothing, are not");
  is([app.STATE.week, app.STATE.day], [1, d1], "the open week has not changed");
  is(store.get(key), before, "and not one byte of the stored session has");
  sheetButton(/^Cancel$/)?.click();
  is([sheetOpenNow(), app.STATE.week, store.get(key) === before], [false, 1, true], "Cancel leaves it exactly there");
  app.applyClaim(2, d1);
  const remove = sheetButton(/^Remove/) || new El("button");
  remove.click();
  is([app.STATE.week, store.get(key) === before], [1, true], "one tap on Remove only arms it");
  remove.click();
  is([app.STATE.week, Object.keys(raw(d1).entries)], [2, ["w2d1e1"]],
    "the second removes those sets and changes the week");
  is(entryOn("Back squat").sets[0]?.load, "100", "keeping every other set");
  assert(app.sealed(app.getSession()), "and a finished session stays finished");

  /* A typed draft, a note or a done mark is something the athlete did, too. */
  [["a typed set", { draft: typed }], ["a note", { notes: "grip" }], ["a done mark", { done: true }]].forEach(([what, patch]) => {
    open([[S("Barbell row")], [S("Back squat")]]);
    log("Barbell row", patch);
    app.applyClaim(2, d1);
    assert(sheetOpenNow() && app.STATE.week === 1, `${what} alone is never dropped without asking`);
    app.sheetClose();
  });

  /* The same exercise twice: told apart by its sets and reps, or not matched at all. */
  open([[S("Bench press", "1", "3"), S("Bench press", "3", "8")], [S("Bench press", "3", "8"), S("Bench press", "1", "3")],
        [S("Bench press", "3", "6"), S("Bench press", "3", "6")], [S("Bench press", "3", "8")]]);
  const s = app.getSession();
  app.entryFor(s, app.dayExercises()[0]).sets = [set("120", "3")];
  app.entryFor(s, app.dayExercises()[1]).sets = [set("90", "8")];
  app.saveSession(s);
  app.applyClaim(2, d1);
  is([raw(d1).entries.w2d1e1?.sets[0].load, raw(d1).entries.w2d1e2?.sets[0].load], ["90", "120"],
    "a repeated exercise follows its prescription, not its position");
  app.applyClaim(3, d1);
  assert(sheetOpenNow() && app.STATE.week === 2, "with nothing to tell the two apart, it asks instead of guessing");
  app.sheetClose();
  app.applyClaim(4, d1);
  assert(sheetOpenNow() && /120/.test(sheetText()) && !/90/.test(sheetText()),
    "and two never merge into one: only the one without a partner is listed");
  app.sheetClose();

  /* A name in another script still has letters in it. */
  open([[S("Жим лёжа"), S("Тяга")], [S("Тяга"), S("Жим лёжа")]]);
  log("Жим лёжа", { sets: [set("80")] });
  app.applyClaim(2, d1);
  is(entryOn("Жим лёжа").sets.length, 1, "a non-Latin name matches itself, not whatever else is non-Latin");

  /* 45 seconds must not become 45 reps. */
  open([[S("Wall sit", "3", "45 sec")], [S("Wall sit", "3", "10")]]);
  log("Wall sit", { sets: [set("", "45")] });
  app.applyClaim(2, d1);
  assert(sheetOpenNow() && app.STATE.week === 1, "a value is never moved to where its unit changes");
  app.sheetClose();
  open([[S("Wall sit", "3", "45 sec")], [S("Wall sit", "3", "10")]]);
  log("Wall sit", { sets: [{ ...set("20", ""), edit: { load: "20", reps: "45", rpe: "8", painDuring: "", note: "" } }] });
  app.applyClaim(2, d1);
  assert(sheetOpenNow() && app.STATE.week === 1, "nor is one typed into a logged set but not saved yet");
  app.sheetClose();

  /* Sets a phone already hides under another week's ids are not written over. */
  open([[S("Back squat")], [S("Back squat")]]);
  log("Back squat", { sets: [set("100")] });
  const hidden = raw(d1); hidden.entries.w2d1e1 = { name: "Back squat", sets: [set("140")] };
  store.set(key, JSON.stringify(hidden)); app.invalidateSessionIndex();
  app.applyClaim(2, d1);
  assert(sheetOpenNow() && raw(d1).entries.w2d1e1.sets[0].load === "140" && raw(d1).entries.w1d1e1.sets[0].load === "100",
    "two logs of one exercise are never merged or overwritten");
  app.sheetClose();

  /* Changing the day: the old session stays, and the date lists both. */
  open([[S("Back squat")], [S("Back squat")]]);
  log("Back squat", { sets: [set("100")] });
  const dayOne = store.get(key);
  const list = () => cards().find(c => c.classList.contains("datelist"));
  assert(!list(), "one session on a date needs no list");
  app.applyClaim(1, d2);
  is(store.get(key), dayOne, "changing the day leaves the first session exactly as it was");
  is(app.openState(), "start", "and the new day is not started by it");
  assert(/Squat day/.test(list()?.text), "the first session is listed at once");
  app.startSession();
  log("Strict press", { sets: [set("50")] });
  is(app.sessionsOn(today).map(r => r.day).sort(), [d1, d2], "the date then holds both");
  assert(/Squat day/.test(list()?.text) && /Press day/.test(list()?.text), "and lists both");
  app.STATE = { week: 1, day: null, date: "", focus: 0, setEdit: null };
  app.adoptDate(today);
  is(app.STATE.day, d2, "reopening the date opens the one being logged, not the first by name");
  const dayTwo = store.get(`tp_sess_v1::${today}::${d2}`);
  buttonOf(list() || new El("div"), /Squat day/)?.click();
  is([app.STATE.day, entryOn("Back squat").sets[0]?.load], [d1, "100"], "tapping the first opens it");
  buttonOf(list() || new El("div"), /Press day/)?.click();
  is([app.STATE.day, entryOn("Strict press").sets[0]?.load], [d2, "50"], "and the second");
  is([store.get(key), store.get(`tp_sess_v1::${today}::${d2}`)], [dayOne, dayTwo], "opening either changes nothing");
  const doneOn = app.weekdayShort(wd), planned = app.weekdayShort(wd % 7 + 1);
  assert(list().text.includes(`${doneOn} · Press day`) && !list().text.includes(planned),
    "each is named by the day it was done, not the day it was planned for");

  /* Labels that are only a weekday would both read as today. */
  const bare = programme("Bare days", [[S("Back squat")]]), names = ["Monday", "Tuesday"];
  bare.exercises.forEach(x => { x.day = names[bare.meta.days.indexOf(x.day)]; });
  bare.meta.days = names;
  store.clear(); app.loadProgram(bare); app.sheetClose();
  app.applyClaim(1, "Monday"); app.startSession(); app.applyClaim(1, "Tuesday");
  assert(/Monday/.test(list().text) && /Tuesday/.test(list().text),
    "two sessions that would share a name keep the coach's, so they can be told apart");
  open([[S("Back squat")], [S("Back squat")]]);
  log("Back squat", { sets: [set("100")] });
  app.applyClaim(1, d2); app.startSession();

  /* The picker carries the week the other session was logged in. */
  app.applyClaim(2, d1);
  app.applyClaim(1, d2);
  app.openClaimPicker();
  assert(/what you logged moves/i.test(stubFor("#sheetCopy").text), "the picker says a week change moves the sets");
  stubFor("#sheetBody").findAll(n => n.classList.contains("dayitem"))[0].onclick();
  sheetButton(/^Train Week .* · D1$/).onclick();
  is([app.STATE.week, app.STATE.day, entryOn("Back squat").sets.length], [2, d1, 1],
    "so picking a day already logged opens it rather than moving it");

  /* Tapping Remove for a session on a day that is not open must not touch the open one. */
  open([[S("Back squat"), S("Curl")], [S("Back squat")]]);
  log("Curl", { sets: [set("20")] });
  app.applyClaim(1, d2); app.startSession();
  app.applyClaim(2, d1);
  is([sheetOpenNow(), app.STATE.week, app.STATE.day], [true, 1, d2], "a stop leaves the day that was open, open");
  app.sheetClose();

  /* An earlier block's session moves inside its own block. */
  open([[S("Back squat")], [S("Leg press"), S("Back squat")]]);
  log("Back squat", { sets: [set("100")] });
  const oldBlock = app.programKeyOf(app.PROGRAM);
  app.loadProgram(programme("Next block", [[S("Curl")], [S("Curl")]]));
  app.sheetClose();
  app.openDate(today);
  is(app.STATE.block, oldBlock, "the date still reads against the block it was logged in");
  app.applyClaim(2, d1);
  is([app.STATE.block, entryOn("Back squat").sets.length, raw(d1).programKey], [oldBlock, 1, oldBlock],
    "and its week changes against that block's exercises, not the active programme's");

  /* v1 has one set of rows for every week, so nothing needs to move or be asked. */
  const v1 = loadFixture("program.sample.json");
  const c1 = logCardNode();
  const id = app.dayExercises()[app.STATE.focus].id;
  type(setInputs(c1)[0], "100"); type(setInputs(c1)[1], "5");
  actionBtn(c1, /^Log set|^Log final/).onclick();
  app.applyClaim(5, v1.meta.days[0]);
  is([app.STATE.week, app.getSession().entries[id].sets[0].load, app.buildSessionExport().week], [5, "100", 5],
    "a v1 week change keeps every set where it is");
}

console.log("\nsealing a session, and what an edit does to it afterwards");
{
  const prog = loadFixture("program.v2.sample.json");
  const first = app.dayExercises()[0];
  const c = logCardNode();
  const inputs = setInputs(c);
  type(inputs[0], "100"); type(inputs[1], "5");
  actionBtn(c, /^Log set|^Log final/).onclick();
  is(app.openState(), "resume", "a session with logged work is open");

  const sealedSession = app.sealSession();
  assert(app.sealed(sealedSession), "Finish session seals it");
  assert(/^\d{4}-\d{2}-\d{2}T/.test(sealedSession.sealedAt), "and records when");
  is(app.openState(), "review", "so the date now reads as a sealed session to review");
  /* Sealing is local: it must work with the radio off, or a dropped connection would
     look like an unfinished workout. */
  is(JSON.parse(store.get(app.sessionKey())).status, "sealed", "and it is stored, not sent");

  /* An edit must not un-seal. */
  app.markExported();
  assert(!app.editedSinceExport(app.getSession()), "exporting is not itself an edit");
  const s = app.getSession();
  s.entries[first.id].notes = "felt heavier than it read";
  app.saveSession(s);
  assert(app.sealed(app.getSession()), "an edit after sealing leaves the session sealed");
  is(app.openState(), "review", "so the date's state does not change");
  assert(app.editedSinceExport(app.getSession()),
    "but the exported file is now marked stale");

  /* Re-exporting clears it again. */
  app.markExported();
  assert(!app.editedSinceExport(app.getSession()), "re-exporting clears the stale mark");

  /* An explicit reopen exists so a mis-tapped Finish is not permanent. */
  app.unsealSession();
  is(app.openState(), "resume", "reopening the day is deliberate and available");
  is(app.getSession().sealedAt, "", "and clears the seal time with it");
}

console.log("\na rest day, and no programme at all");
{
  /* A date the programme does not train has no session and no key — a rest day holds
     notes, not a workout. The guard matters: a stray autosave must not file a `::null`
     record that the calendar would then have to explain. */
  const today = app.todayISO();
  const wd = app.weekdayOf(today);
  const other = `Day 1 (${app.weekdayShort(wd % 7 + 1)}) - Not today`;
  store.clear(); app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  app.loadProgram({ meta: { schema: "tp-program-2", block: "Rest", athlete: "Sample",
    athleteId: "sample", weeks: 2, days: [other] },
    exercises: [{ id: "w1d1e1", week: 1, day: other, name: "Squat", sets: "3", reps: "5",
      load: "100", rpe: "RPE 7", tempo: "", rest: "", logHint: "", focus: "", progression: "" }] });
  is(app.STATE.day, null, "today is a rest day for this programme");
  is(app.openState(), "rest", "and reads as one");
  is(app.sessionKey(), "", "with no session key");
  const before = store.size;
  app.saveSession({ entries: {}, session: {} });
  is(store.size, before, "a save with no day claimed writes nothing at all");
  const next = app.nextScheduled(today);
  is(next && next.date, app.addDays(today, 1), "and the next session is one day out");
  /* A fresh import anchors week 1 to this calendar week's Monday, so "one day out" is
     only still week 1 unless today IS the week's last day — tomorrow being a Monday
     always starts week 2, no matter which anchor the block picks. */
  is(next && next.week, wd === 7 ? 2 : 1, "in the week that date falls in");

  /* Claiming from a rest day is the documented way to train something today. */
  app.applyClaim(1, other);
  is(app.openState(), "start", "claiming a day on a rest date gives it a session to start");
  is(app.dayExercises().length, 1, "with that day's exercises on screen");

  app.PROGRAM = null; app.refreshSchedule();
  is(app.openState(), "noprogram", "with nothing imported the date has no state to resolve");
  is(app.nextScheduled(today), null, "and there is no next session");
}

console.log("\nthe derived schedule");
{
  /* Nothing in tp-program-2 carries a date, so the whole calendar hangs off one anchor
     plus a weekday read out of each day label. Every case below is a documented
     fallback in docs/design-rationale.md, in that order. */
  const prog = loadFixture("program.v2.sample.json");
  const sched = app.SCHEDULE;
  assert(!!sched, "loading a programme derives a schedule");
  is(sched.days.map(d => d.weekday), [1, 2],
    "the weekday is parsed out of a real day label's parenthetical");
  is(app.weekdayOf(sched.anchorMonday), 1, "the anchor is always a Monday");
  is(sched.anchorMonday, app.mondayOf(app.todayISO()),
    "and defaults to the Monday of the week the programme was imported");
  is(JSON.parse(store.get("tp_schedule_v1")).anchorMonday, sched.anchorMonday,
    "the resolved anchor is persisted, so it keeps meaning 'imported' rather than 'now'");
  is(sched.weeks, 4, "the schedule knows how many weeks the block runs");

  /* Round-trip, and specifically across a month boundary — the place naive date maths
     breaks. Anchored on a Monday late in January, week 2 Tuesday lands in February. */
  app.setAnchorMonday("2026-01-26");
  is(app.SCHEDULE.anchorMonday, "2026-01-26", "the anchor can be moved in one call");
  const d1 = prog.meta.days[0], d2 = prog.meta.days[1];
  is(app.dateFor(1, d1), "2026-01-26", "week 1 day 1 is the anchor itself");
  is(app.dateFor(2, d2), "2026-02-03", "week 2 day 2 crosses into the next month");
  is(app.scheduleForDate("2026-02-03"), { week: 2, day: d2 },
    "and reading that date back gives the same (week, day)");
  is(app.dateFor(4, d2), "2026-02-17", "the last week of the block still resolves");
  is(app.scheduleForDate("2026-02-17"), { week: 4, day: d2 }, "and round-trips");
  /* Every (week, day) in the block, both directions. */
  let roundTripped = 0, brokeAt = null;
  for(let w = 1; w <= app.SCHEDULE.weeks; w++) for(const day of [d1, d2]){
    const iso = app.dateFor(w, day);
    const back = app.scheduleForDate(iso);
    if(back && back.week === w && back.day === day) roundTripped++;
    else brokeAt = brokeAt || `${w} / ${day} -> ${iso}`;
  }
  is([roundTripped, brokeAt], [app.SCHEDULE.weeks * 2, null],
    "every (week, day) in the block round-trips through its date");

  /* Outside the block, and on a weekday the programme doesn't train: null, not a guess. */
  is(app.scheduleForDate("2026-01-25"), null, "a date before the anchor has nothing on it");
  is(app.scheduleForDate("2026-01-28"), null, "an untrained weekday is a rest day, not a session");
  is(app.scheduleForDate("2026-03-30"), null, "a date past the last week has nothing on it");
  is(app.dateFor(1, "Day 9 (Sun) - not in this program"), "",
    "a day this programme does not have resolves to no date");

  /* A leap day is a real calendar day and must not be skipped or doubled. */
  app.setAnchorMonday("2024-02-26");
  is(app.dateFor(1, d2), "2024-02-27", "…");
  is(app.dateFor(2, d1), "2024-03-04", "a week spanning 29 February advances exactly seven days");
}

console.log("\nschedule fallbacks: unlabelled days, and no programme at all");
{
  /* Second fallback exhausted: no label parses. Distribute across consecutive weekdays
     from Monday, which is the documented behaviour — a programme whose labels carry no
     weekday must still import and be trainable. */
  const days = ["Session A - Lower", "Session B - Upper", "Session C - Conditioning"];
  app.loadProgram({ meta: { schema: "tp-program-2", block: "Unlabelled", athlete: "Sample",
    athleteId: "sample", weeks: 2, days },
    exercises: days.map((day, i) => ({ id: `w1d${i + 1}e1`, week: 1, day, name: "Squat",
      sets: "3", reps: "5", load: "100", rpe: "RPE 7", tempo: "", rest: "", logHint: "",
      focus: "", progression: "" })) });
  is(app.SCHEDULE.days.map(d => d.weekday), [1, 2, 3],
    "days with no readable weekday are distributed from Monday");
  app.setAnchorMonday("2026-01-05");
  is(app.dateFor(1, days[2]), "2026-01-07", "so they still resolve to real dates");

  /* Mixed: the labels that DO parse keep their weekday, and the rest fill the gaps
     rather than flattening the whole programme back to Mon/Tue/Wed. */
  const mixed = ["Day 1 (Mon) - Lower", "Day 2 - Upper", "Day 3 (Thu) - Skill", "Day 4 - Row"];
  app.loadProgram({ meta: { schema: "tp-program-2", block: "Mixed", athlete: "Sample",
    athleteId: "sample", weeks: 1, days: mixed },
    exercises: mixed.map((day, i) => ({ id: `w1d${i + 1}e1`, week: 1, day, name: "Squat",
      sets: "3", reps: "5", load: "100", rpe: "RPE 7", tempo: "", rest: "", logHint: "",
      focus: "", progression: "" })) });
  is(app.SCHEDULE.days.map(d => d.weekday), [1, 2, 4, 3],
    "a partly-labelled programme keeps the weekdays it declares and fills the gaps");

  /* First fallback: structured fields, which nothing emits yet. Adding them later must
     be a no-op in the app, so the reader accepts them now. */
  const structured = [{ label: "Session A - Lower", weekday: 3 },
                      { label: "Session B - Upper", weekday: "Saturday" }];
  app.loadProgram({ meta: { schema: "tp-program-2", block: "Structured", athlete: "Sample",
    athleteId: "sample", weeks: 1, startDate: "2026-03-11", days: structured },
    exercises: [{ id: "w1d1e1", week: 1, day: "Session A - Lower", name: "Squat",
      sets: "3", reps: "5", load: "100", rpe: "RPE 7", tempo: "", rest: "", logHint: "",
      focus: "", progression: "" }] });
  is(app.SCHEDULE.days.map(d => d.weekday), [3, 6],
    "a declared weekday is used ahead of anything parsed, as a number or a name");
  is(app.SCHEDULE.anchorMonday, "2026-03-09",
    "meta.startDate anchors the block to the Monday of its own week");
  is(app.dateFor(1, "Session A - Lower"), "2026-03-11", "and the declared weekdays resolve");

  /* "Monostructural" is not Monday. */
  is(app.parseWeekday("Day 2 (Tue) - Monostructural grind"), 2,
    "a weekday word inside another word is not mistaken for a weekday");
  is(app.parseWeekday("Day 1 (Mon) - Sunday long grind"), 1,
    "the parenthetical convention wins over a weekday word elsewhere in the label");
  is(app.parseWeekday("Day 3 Thursday - Snatch"), 4, "a bare weekday word is read too");

  /* No programme loaded is one of the honest date states, not an error. */
  app.PROGRAM = null; app.refreshSchedule();
  is(app.SCHEDULE, null, "with no programme there is no schedule");
  is(app.dateFor(1, "Day 1 (Mon) - anything"), "", "and no date resolves");
  is(app.scheduleForDate(app.todayISO()), null, "and no date has anything on it");
  is(app.setAnchorMonday("2026-01-05"), "", "and the anchor cannot be set");
}

console.log("\nprogrammes that run in order: no weekday named in any day");
{
  /* A Wednesday, so "earlier this week" and "later this week" both exist. */
  const realToday = app.todayISO;
  const wed = "2026-07-15", on = iso => { app.todayISO = () => iso; };
  const A = "Day 1 - Lower", B = "Day 2 - Upper", C = "Day 3 - Engine";
  const program = (name, days, weeks, version) => ({ meta: { schema: "tp-program-2", block: name,
    athlete: "Sample", athleteId: "sample", weeks, version: version || 1, days },
    exercises: Array.from({ length: weeks }, (_, w) => days.map((day, i) => ({ id: `w${w + 1}d${i + 1}e1`,
      week: w + 1, day, name: "Lift " + (i + 1), sets: "1", reps: "5", load: "100", rpe: "RPE 7",
      tempo: "", rest: "", logHint: "", focus: "", progression: "" }))).flat() });
  const inOrder = weeks => program("Any day", [A, B, C], weeks || 3);
  const clean = () => { store.clear(); ACTIVE_ELEMENT = null; app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
    app.ACCOUNT_SETTINGS = { values: {}, at: {} };
    app.PROGRAM = null; app.refreshSchedule(); on(wed); };
  const boot = () => { app.PROGRAM = null; app.APP.source = null; app.loadSettings(); app.bootSurface(); };
  const next = iso => { const d = app.dateStateOf(iso || app.todayISO()); return [d.kind, d.week, d.day]; };
  const train = (iso, week, day) => { app.gotoDate(iso, "calendar"); app.applyClaim(week, day); app.startSession(); };
  const home = () => { app.renderHome(); return stubFor("#homeBody"); };
  const btn = (host, re) => host.findAll(n => n.tagName === "BUTTON").find(b => re.test(b.text));
  const sessions = () => [...store.keys()].filter(k => k.startsWith("tp_sess_v1::")).map(k => k + store.get(k)).join();
  const orderSwitch = () => { app.openProgrammePage(); return stubFor("#pageBody").find(n => n.getAttribute("role") === "switch"); };
  const stamps = () => Object.values(app.ACCOUNT_SETTINGS.values);

  /* 1. Any day offers the next session, and nothing is missed. */
  clean(); app.loadProgram(inOrder());
  is(next(), ["start", 1, A], "a new one offers its first session on the day it is imported");
  assert(!!btn(home(), /^Start session$/) && /Lower/.test(home().text), "…as Home's one action");
  is(["2026-07-16", "2026-07-18", "2026-07-19", "2026-07-22"].map(iso => { on(iso); return next(iso); }),
    Array(4).fill(["start", 1, A]), "and still offers it a day late, at the weekend or next week");
  on(wed); train(wed, 1, A);
  is(next(), ["resume", 1, A], "a started session is what its date holds");
  app.removeSession();
  is(next(), ["start", 1, A], "removing it offers it again");
  train(wed, 1, A);
  on("2026-07-19");
  is(next(), ["start", 1, B], "training late does not skip the session after it");
  is(app.lastMissed("2026-07-19"), null, "no day behind it is missed");
  assert(!btn(home(), /late$/) && !home().findAll(n => n.getAttribute("data-missed") === "true").length,
    "so Home outlines nothing and offers nothing late");
  on("2027-03-01");
  is(next(), ["start", 1, B], "a long break does not run the block out");
  is(app.STATE.date, wed, "asking never moves the open date");

  /* A label with no weekday is called by its number: "Day" alone names nothing. */
  assert(/Week 1 · Day 2 · Upper/.test(home().text), "Home calls it Day 2");
  app.gotoDate("2027-03-01", "home"); app.setView("focus"); app.renderHeader();
  assert(/^Week 1 · D2 \S/.test(stubFor("#ctxLine").text), "and the logger's header, which is short of room, D2");
  is([A, "Day 1 (Mon) - Lower", "Day 3 Thursday - Snatch", "Session A - Lower", "Day 1"].map(d => app.dayParts(d).short),
    ["Day 1", "Mon", "Day", "Session", "Day"], "a label with a weekday, another name or nothing more to say reads as before");

  /* 2. Next: the rest of the week being trained, then the week after. */
  clean(); app.loadProgram(inOrder());
  train("2026-07-13", 1, B);
  is(next(), ["start", 1, A], "within the week, the first session not started comes first");
  train("2026-07-14", 2, B);
  is(next(), ["start", 2, A], "starting a later week moves on, and stops offering week 1's gaps");
  on("2026-07-16"); train("2026-07-15", 2, A); train("2026-07-16", 2, C);
  on("2026-07-17");
  is(next(), ["start", 3, A], "a finished-off week leads to the first session of the week after");
  train("2026-07-17", 1, A);
  on("2026-07-18");
  is(next(), ["start", 3, A], "filling an old gap does not go back to that week");
  is(app.sessionsOn("2026-07-17").map(r => [r.week, r.day]), [[1, A]], "and an old gap can still be trained");
  is(app.suggestedWeek("2026-07-18"), 3, "the claim picker opens on the week being trained");
  [[A, "2026-07-20"], [B, "2026-07-21"], [C, "2026-07-22"]].forEach(([d, iso]) => train(iso, 3, d));
  on("2026-07-23");
  is(next()[0], "rest", "with the last week done there is nothing left to offer");
  is(app.nextScheduled("2026-07-23"), null, "and no next session to point at");

  /* A day with no rows in a week is not a session; offering it would block the queue. */
  clean();
  const deload = inOrder(); deload.exercises = deload.exercises.filter(e => e.id !== "w1d1e1");
  app.loadProgram(deload);
  is(next(), ["start", 1, B], "a day the week does not programme is passed over");

  /* A v1 programme has no per-week rows. */
  clean(); app.loadProgram({ meta: { block: "Old", athlete: "Sample", weeks: 2, days: [A, B] },
    exercises: [A, B].map((day, i) => ({ id: "e" + i, day, name: "Lift", sets: "1", reps: "5" })) });
  train("2026-07-13", 1, A); train("2026-07-14", 1, B);
  is(next(), ["start", 2, A], "a tp-program-1 programme runs in order too");

  /* A second phone has the account's sessions, not a copy on the device. */
  clean(); app.loadProgram(inOrder());
  let remote = [{ block: "Any day", athlete: "Sample", date: "2026-07-01", day: A, week: 2 },
                { block: "Other", athlete: "Sample", date: "2026-07-02", day: A, week: 3 }];
  sandbox.TPSessions = sandbox.window.TPSessions = { getState: () => ({ items: remote }), stage(){} };
  is(next(), ["start", 2, B], "sessions in the account count as started, for their own programme only");
  train("2026-07-13", 1, A);
  remote = [{ block: "Any day", athlete: "Sample", date: "2026-07-13", day: A, week: 3 }];
  is(next(), ["start", 1, B], "but this phone's own copy of a session wins over the account's");
  delete sandbox.TPSessions; delete sandbox.window.TPSessions;

  /* 3. The calendar shows what was done, and guesses nothing. */
  clean(); app.loadProgram(inOrder());
  train("2026-07-13", 2, A); app.sealSession();
  is(app.calendarMark("2026-07-13"), "sealed", "a session done is marked on its date");
  is(Array.from({ length: 60 }, (_, i) => app.addDays("2026-07-14", i)).filter(d => app.calendarMark(d) !== "none"), [],
    "no other date, today or later, is marked");
  app.showRoute("calendar");
  const page = stubFor("#pageBody");
  is(page.findAll(n => n.classList.contains("cal-week")).map(n => n.text).filter(t => t !== "·"), ["W2"],
    "a row is named by the week trained in it, not by counting from the start");
  is(app.calendarRange().last, "2026-07-26", "and the scroll ends a week past today");
  is(next("2026-07-20")[0], "rest", "a later date offers no session");
  app.gotoDate("2026-07-20", "calendar");
  const later = app.dateHead(app.getSession()).text;
  assert(/No session on this date/.test(later) && !/Rest day/.test(later), "and does not claim to be a rest day");
  assert(/Next session · Week 2 · Upper/.test(later), "naming the next session with no date");
  app.openClaimPicker();
  assert(/runs in order/.test(stubFor("#sheetCopy").text) && !!sheetButton(/^Train Week 2 · D2$/),
    "the claim picker opens on the next session");
  app.sheetClose();

  /* 4. Any weekday named: fixed days, as ever. */
  clean(); app.loadProgram(program("Mixed days", ["Day 1 (Mon) - Lower", B, C], 2));
  is([next("2026-07-13"), next("2026-07-14"), next("2026-07-15"), next("2026-07-16")[0]],
    [["start", 1, "Day 1 (Mon) - Lower"], ["start", 1, B], ["start", 1, C], "rest"],
    "one named weekday keeps the whole programme on fixed days");
  is([app.calendarMark("2026-07-20"), app.lastMissed("2026-07-16").date], ["scheduled", wed],
    "with future dates and missed days");
  is([orderSwitch(), stamps()], [null, []], "and there is no switch, and nothing is stored about it");
  app.setSetting(app.orderKey(app.PROGRAM), true); app.refreshSchedule();
  is([app.SCHEDULE.inOrder, next("2026-07-14")], [false, ["start", 1, B]],
    "even a stored choice cannot take it off its days");

  /* 5. Already on the phone when the app is updated: the same dates as before. */
  const installed = (settings) => { clean();
    store.set("tp_settings_v1", JSON.stringify(settings || { view: "focus", sv: 1 }));
    store.set("tp_program_v1", JSON.stringify(inOrder()));
    store.set("tp_schedule_v1", JSON.stringify({ programKey: app.programKeyOf(inOrder()), anchorMonday: "2026-07-06" })); };
  const fixedMarks = () => ["2026-07-06", "2026-07-08", "2026-07-09", "2026-07-20", "2026-07-23"].map(app.calendarMark);
  const FIXED = ["scheduled", "scheduled", "none", "scheduled", "none"];
  installed(); boot();
  is([next(), fixedMarks()], [["start", 2, C], FIXED], "updating the app leaves it on fixed days");
  on("2026-07-16"); assert(!!btn(home(), /late$/), "with its missed day still offered"); on(wed);
  boot(); is(next(), ["start", 2, C], "on the next launch too");
  app.loadProgram(program("Any day", [A, B, C], 3, 2));
  is([next(), fixedMarks()], [["start", 2, C], FIXED], "a coach's revision keeps the choice");
  const longer = program("Any day", [A, B, C], 5, 3);
  app.loadProgram(longer);
  is(app.SCHEDULE.inOrder, false, "and so does one that changes how many weeks it has");

  clean(); app.loadProgram(inOrder());
  const fresh1 = app.ACCOUNT_SETTINGS.at[app.orderKey(app.PROGRAM)];
  clean(); app.loadProgram(program("Loses names", ["Day 1 (Mon) - L", "Day 2 (Tue) - U"], 2));
  app.loadProgram(program("Loses names", ["Day 1 - L", "Day 2 - U"], 2, 2));
  is(app.SCHEDULE.inOrder, false, "a revision that drops the weekday names stays on fixed days");
  assert(app.ACCOUNT_SETTINGS.at[app.orderKey(app.PROGRAM)] > fresh1, "…and beats a phone that has just got it");

  /* An earlier block, archived before the update. */
  installed();
  store.set("tp_blocks_v1", JSON.stringify([{ anchorMonday: "2026-06-15", program: program("Before", [A, B], 3) }]));
  boot();
  is([app.scheduleForDate("2026-06-16"), app.calendarMark("2026-06-16")], [{ week: 1, day: B }, "scheduled"],
    "an archived block keeps its dates");
  app.loadProgram(program("Before", [A, B], 3));
  is(app.SCHEDULE.inOrder, false, "and its choice when it is used again");

  /* The same programme on two phones, in either order of updating. */
  const store2 = require(path.join(ROOT, "js", "settings-store.js"));
  const key = app.orderKey(inOrder());
  installed(); boot();
  const kept = app.ACCOUNT_SETTINGS;
  clean(); app.loadProgram(inOrder());
  const fresh = app.ACCOUNT_SETTINGS;
  is([kept.values[key], fresh.values[key]], [false, true], "(one phone had it, the other has just got it)");
  is([store2.mergeRecords(kept, fresh).values[key], store2.mergeRecords(fresh, kept).values[key]], [false, false],
    "the phone that already had it decides, whichever syncs first");
  app.APP.route = "home"; app.renderHome();
  app.adoptAccountSettings(store2.mergeRecords(fresh, kept));
  is([app.SCHEDULE.inOrder, next()], [false, ["start", 1, C]], "and the other phone follows, on fixed days");
  assert(/Engine/.test(stubFor("#homeBody").text), "with Home redrawn");
  clean(); app.adoptAccountSettings(kept); app.loadProgram(inOrder());
  is(app.SCHEDULE.inOrder, false, "a phone that already heard keeps the choice on import");
  /* The old build keeps a record it does not understand; updating must not act on it. */
  installed(); store.set("tp_account_settings_v1", JSON.stringify(fresh)); boot();
  is(app.SCHEDULE.inOrder, false, "a default picked on another phone does not move this one on update");

  /* 6. The switch. */
  installed(); store.set(`tp_sess_v1::2026-07-06::${A}`, JSON.stringify({ block: "Any day", athlete: "Sample",
    week: 1, day: A, date: "2026-07-06", status: "sealed", session: {}, entries: {} }));
  boot();
  const before = sessions();
  is(orderSwitch().getAttribute("aria-checked"), "false", "the active programme has a switch, showing its choice");
  orderSwitch().onclick();
  is([orderSwitch().getAttribute("aria-checked"), next()], ["true", ["start", 1, B]], "switching it on runs it in order");
  assert(app.ACCOUNT_SETTINGS.at[key] > "2000", "stamped as the athlete's own choice, which beats any default");
  is(store2.mergeRecords(kept, app.ACCOUNT_SETTINGS).values[key], true, "so it reaches the other phone");
  boot(); is(app.SCHEDULE.inOrder, true, "and survives a restart");
  orderSwitch().onclick();
  is([next(), fixedMarks().slice(1)], [["start", 2, C], FIXED.slice(1)], "switching back puts the same dates back");
  is(sessions(), before, "and neither way touches a logged session");

  /* Blocks before and after one that runs in order. */
  clean(); app.loadProgram(inOrder(2)); train("2026-07-13", 1, A);
  on("2026-08-12");
  app.loadProgram(program("Next one", ["Day 1 (Wed) - Lower"], 2));
  is(app.SCHEDULE.anchorMonday, "2026-08-10", "the block after it starts this week, not by its week count");
  is([next(), app.lastMissed("2026-08-13")], [["start", 1, "Day 1 (Wed) - Lower"],
    { date: "2026-08-12", week: 1, day: "Day 1 (Wed) - Lower" }], "and keeps its own weekdays and missed days");
  app.setAnchorMonday("2026-08-17");
  is(next(), ["start", 1, B], "until it starts, the earlier one still offers its next session");
  is([next("2026-08-13")[0], app.nextScheduled("2026-07-15")], ["rest", { date: "", week: 1, day: B }],
    "with no date of its own");
  is(app.lastMissed("2026-08-16"), null, "and nothing missed behind it");
  clean(); app.loadProgram(inOrder()); app.setAnchorMonday("2026-07-20");
  is([next()[0], app.nextScheduled(wed)], ["rest", { date: "2026-07-20", week: 1, day: A }],
    "a start the athlete put off is waited for, and named");
  assert(home().text.includes("Nothing running“Any day” starts " + app.fmtDateLong("2026-07-20")), "on Home too");

  /* Done early: the next block need not wait out the weeks it was written for. */
  clean(); app.loadProgram(inOrder(6)); train("2026-07-13", 1, A); app.loadProgram(program("Then", [A, B], 2));
  is(app.SCHEDULE.anchorMonday, "2026-07-20", "a block after one trained this week starts next Monday");
  on("2026-07-22"); train("2026-07-22", 1, B);
  is(app.nextScheduled("2026-07-15"), { date: "", week: 1, day: A },
    "an earlier block that has been replaced has no next session");
  app.openStartDate();
  assert(/next session/.test(stubFor("#sheetCopy").text) && !/Week 1/.test(stubFor("#sheetCopy").text), "Start date promises no dates for it");
  app.sheetClose();
  /* The earlier block put back on the phone by hand is still over. */
  app.loadProgram(inOrder(6)); on("2026-07-23");
  is(next(), ["start", 1, A], "a block that has ended is never offered, even while the phone holds it");
  assert(/Week 1 of 2/.test(home().text), "and the week strip counts in the one that is running");

  /* Fixed days first, with one missed, then a block in order that is finished. */
  clean(); app.loadProgram(program("Fixed", ["Day 1 (Mon) - L", "Day 2 (Fri) - U"], 1)); app.setAnchorMonday("2026-07-06");
  train("2026-07-06", 1, "Day 1 (Mon) - L");
  app.loadProgram(program("Short", [A], 1)); train("2026-07-14", 1, A);
  is([next()[0], app.lastMissed(wed)], ["rest", null], "training in order since then clears an older missed day");

  /* After the last week it says so, and says what comes next. */
  const COACH = "Your coach will send your next programme.", READY = "Start your next programme when you’re ready.",
    UPDATE = "Your coach updated this programme.", DONE = /All weeks done/;
  const FIX = ["Day 1 (Mon) - L", "Day 2 (Fri) - U"];
  const today = () => home().find(n => n.classList.contains("hometoday"));
  const head = iso => { app.gotoDate(iso || app.todayISO(), "home"); return app.dateHead(app.getSession()).text; };
  const strip = () => home().find(n => n.classList.contains("hs-link")).text;
  const actions = () => today().findAll(n => n.tagName === "BUTTON").map(b => b.text + ":" + b.className);
  const FINISH = ["Finish programme:primary"];
  const library = items => { sandbox.TPPrograms = sandbox.window.TPPrograms = items &&
    { getState: () => ({ activeId: "now", items }), getActiveIdentity: () => ({ id: "now" }), isListed: () => true,
      library: () => items.map(i => { const p = program(i.title, FIX, i.weeks || 2); p.meta.startDate = i.startDate;
        return { id: i.id, payload: p, createdAt: i.updatedAt, updatedAt: i.updatedAt }; }) }; };
  const fixedBlock = () => { clean(); app.loadProgram(program("Fixed", FIX, 2)); app.setAnchorMonday("2026-07-06"); };

  fixedBlock();
  on("2026-07-14");
  assert(today().text.includes("Rest day · next is " + app.fmtDateLong("2026-07-17")) && !/done/.test(today().text + head()),
    "a rest day inside a block names the next session, as ever");
  on("2026-07-19");
  assert(/Rest day$/.test(today().text) && !actions().length && /Rest day — nothing scheduled/.test(head()),
    "and the last week's Sunday is still a rest day");
  on("2026-07-20");
  const stored = [...store].join();
  assert(today().text.includes("All weeks doneFixed · 0 of 4 sessions" + COACH) && !/Rest day/.test(today().text),
    "the day after its last week, Home says all weeks are done and the coach sends the next");
  is(actions(), FINISH, "and leads to Finish programme");
  assert(/^This week›$/.test(strip()) && !btn(home(), /late$/), "a missed session is no longer offered late");
  is([...store].join(), stored, "and looking stores nothing");
  assert(head().includes("All weeks done" + COACH) && !/Rest day/.test(head()), "the date says the same");
  assert(!!btn(app.dateHead(app.getSession()), /Doing a different day/), "and can still take a session, until it is finished");
  app.openClaimPicker();
  assert(!/rest day|block/.test(stubFor("#sheetCopy").text), "from a picker that does not call it a rest day");
  app.sheetClose();
  assert(DONE.test(head("2026-07-22")) && /Rest day/.test(head("2026-07-18")),
    "so does a later date, and a date gone by reads as it did");
  home(); btn(today(), /^Finish programme$/).onclick();
  assert(/^Finish “Fixed”\?$/.test(stubFor("#sheetTitle").text), "the button opens the Finish sheet"); app.sheetClose();
  on("2027-03-01");
  assert(DONE.test(today().text), "months later it still says so");
  train("2027-03-01", 2, FIX[1]);
  assert(!!btn(home(), /^Resume$/) && !DONE.test(today().text), "a session trained late comes first on its day");
  is(btn(home(), /^Finish programme$/).className, "quietaction", "with Finish as a quiet link under it");

  /* What the app already knows is waiting in the account. */
  const now = more => ({ id: "now", title: "Fixed", current: true, startDate: "", updatedAt: "2026-07-10", ...more });
  const other = more => ({ id: "other", title: "Other", weeks: 1, current: false, startDate: "", updatedAt: "2026-07-01", ...more });
  const says = items => { library(items); return today().text.replace(/^.*sessions/, "").replace(/(Open Programme|See what’s next|Finish programme)*$/, ""); };
  fixedBlock(); on("2026-07-20");
  is(says([now({ current: false })]), UPDATE, "an update not taken yet is what comes next");
  is(actions(), ["Open Programme:primary", "Finish programme:quietaction"], "and then the way to it is the main button");
  is(says([now(), other({ startDate: "2026-07-20" })]), READY, "so is a programme dated after this one");
  is(actions(), ["See what’s next:primary", "Finish programme:quietaction"], "which the main button leads to");
  btn(today(), /^See what’s next$/).onclick(); is([app.APP.route, app.TPProgrammeUI.place().tab], ["programme", "next"], "on the Next tab");
  assert(head().includes(READY), "on the date too");
  is(says([now(), other({ updatedAt: "2026-07-18" })]), READY, "or one with no date that arrived after it");
  is(says([now({ current: false }), other({ startDate: "2026-07-20" })]), READY, "a next programme comes before an update");
  is([says([now()]), says([now(), other()]), says([now(), other({ startDate: "2026-05-04", updatedAt: "2026-07-18" })]),
    says([now(), other({ startDate: "2026-07-08" })]), says([])], Array(5).fill(COACH),
    "an older programme is not called the next one");
  sandbox.TPSessions = sandbox.window.TPSessions = { getState: () => ({ status: "ready", hasMore: false, items: [{ block: "Other", date: "2026-05-04", day: A, week: 1 }] }), stage(){} };
  is(says([now(), other({ updatedAt: "2026-07-18" })]), COACH, "nor is one already trained, however late it was edited");
  is(app.programmePlaces().next.length, 0, "and the Programme tab does not offer it either");
  delete sandbox.TPSessions; delete sandbox.window.TPSessions;
  clean(); app.loadProgram(program("Other", FIX, 1)); app.setAnchorMonday("2026-06-29"); train("2026-06-29", 1, FIX[0]);
  app.loadProgram(program("Fixed", FIX, 2)); app.setAnchorMonday("2026-07-06"); on("2026-07-20");
  is(says([now(), other({ updatedAt: "2026-07-18" })]), COACH, "nor the block before it, still on the phone");
  library();
  app.APP.source = "sample"; app.refreshSchedule(); app.setAnchorMonday("2026-07-06");
  assert(!DONE.test(head()) && !DONE.test(today().text), "the sample has no coach to send another, so it reads as it did");
  app.APP.source = "personal";

  /* Another on the phone with its start picked: that is what comes next. */
  fixedBlock(); train("2026-07-06", 1, FIX[0]);
  app.loadProgram(program("Then", FIX, 2)); app.setAnchorMonday("2026-07-27"); on("2026-07-22");
  const THEN = "“Then” starts " + app.fmtDateLong("2026-07-27") + ".";
  assert(today().text.includes("sessions" + THEN) && head().includes("All weeks done" + THEN), "after one's last week it names when the next one starts");
  is([actions(), /Rest day/.test(head("2026-07-28"))], [["See what’s next:primary"], true], "and leads there, with no Finish, and a rest day in it is a rest day");
  on("2026-08-10");
  assert(DONE.test(today().text), "until the last of them has ended");

  /* In order: finished when nothing is left to offer, whatever the date. */
  clean(); app.loadProgram(inOrder(1));
  train("2026-07-13", 1, A); train("2026-07-14", 1, B);
  on("2027-03-01");
  assert(!!btn(home(), /^Start session$/) && !DONE.test(today().text), "in order, a session left means not finished");
  on(wed); train(wed, 1, C); app.sealSession();
  assert(!!btn(home(), /^Review$/) && !DONE.test(today().text) && /Week 1 of 1/.test(strip()),
    "the last session is today's session on the day it is done");
  on("2026-07-16");
  assert(today().text.includes("All weeks doneAny day · 1 of 3 sessions" + COACH), "and all weeks are done the day after, mid-week");
  is(strip(), "This week›", "with the week strip no longer counting");
  assert(head().includes("All weeks done" + COACH) && /No programme on this date/.test(head("2026-07-12")),
    "the date says so, and an earlier empty one reads as it did");
  app.gotoDate(wed, "home"); app.removeSession();
  assert(!!btn(home(), /^Start session$/), "removing a session offers it again");
  train(wed, 1, C); app.loadProgram(program("Then", FIX, 1)); app.setAnchorMonday("2026-07-20");
  assert(today().text.includes("“Then” starts " + app.fmtDateLong("2026-07-20")), "a next one with a start date is named by its date");
  clean(); app.loadProgram({ ...inOrder(1), exercises: [] });
  assert(!DONE.test(today().text), "a programme with nothing in it was never finished");

  clean(); app.todayISO = realToday;
}

console.log("\na session names the day it was done, not the day it was planned");
{
  /* 2026-06-01 is a Monday and 2026-06-03 a Wednesday. */
  const on = (label, iso = "2026-06-03") => app.dayLabelOn(label, iso);
  is(on("Monday - Lower"), "Wednesday - Lower", "a full weekday name follows the date");
  is(on("Day 1 (Mon) - Clean Skill"), "Day 1 (Wed) - Clean Skill", "and so does the short one");
  is(on("Lower Monday"), "Lower Wednesday", "wherever it sits in the label");
  is(on("Day 1 (Mon) - Sunday long grind"), "Day 1 (Wed) - Sunday long grind",
    "only the day the label is planned for changes, not a word in its theme");
  is(on("Monday - Lower", "2026-06-01"), "Monday - Lower", "done on its own day, nothing changes");
  is(on("Session A - Lower"), "Session A - Lower", "a label with no weekday is left alone");
  is(on("Day 2 - Wall sat + Monostructural"), "Day 2 - Wall sat + Monostructural",
    "an exercise is not a weekday");
  is(on("Monday/Thursday - Lower"), "Monday/Thursday - Lower", "a label for several days is left as written");
  is([on("", "2026-06-03"), on("Monday - Lower", "")], ["", "Monday - Lower"], "no day or no date changes nothing");

  /* Both programme versions, on every screen that names a stored session's day. */
  const day = "Monday - Lower", other = "Tuesday - Upper", wed = "2026-06-03";
  ["tp-program-1", "tp-program-2"].forEach(schema => {
    store.clear(); app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
    const row = (id, d) => ({ id, week: 1, day: d, name: "Back squat", sets: "2", reps: "5", load: "100",
      rpe: "RPE 7", tempo: "", rest: "", logHint: "", focus: "", progression: "" });
    app.loadProgram({ meta: { schema, block: "Named days", athlete: "Sample", athleteId: "sample",
      weeks: 2, days: [day, other] }, exercises: [row("w1d1e1", day), row("w1d2e1", other)] });
    app.openDate(wed); app.applyClaim(1, day);
    app.startSession();
    app.setView("list");
    const title = cards()[0].find(n => n.classList.contains("dh-what")).text;
    is(title, "Week 1 · Wednesday · Lower", `${schema}: the date view titles it with the day it was done`);
    app.setView("focus"); app.renderHeader();
    assert(/^Week 1 · Wednesday /.test(stubFor("#ctxLine").text), "so does the header while logging");
    is([app.STATE.day, app.sessionKey()], [day, `tp_sess_v1::${wed}::${day}`], "the stored day and its key are untouched");
    is(app.buildSessionExport().day, day, "and so is the export");
    is(app.dayExercises().map(e => e.id), ["w1d1e1"], "and the exercises still match");
    assert(/^Wed/.test(app.calLabel(wed, app.calendarMark(wed))), "the calendar names the date itself");

    /* Home, for a session on today that was planned for another weekday. */
    const today = app.todayISO(), wd = app.weekdayOf(today);
    const names = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
    const planned = wd === 1 ? other : day;
    app.openDate(today); app.applyClaim(1, planned); app.startSession();
    app.renderHome();
    is(stubFor("#homeBody").find(n => n.classList.contains("ht-what")).text,
      `Week 1 · ${names[wd - 1]} · ${planned.split(" - ")[1]}`, "Home names today, not the planned weekday");
    app.setView("list");
  });

  /* "Last time" names another day only by the day it was done. */
  app.openDate(wed); app.applyClaim(1, day);
  app.openPreviousSheet(app.dayExercises()[0], { date: "2026-05-29", day: other, block: app.STATE.block, sets: [], entry: {} });
  assert(/Friday - Upper/.test(stubFor("#sheetCopy").text) && !/Tuesday/.test(stubFor("#sheetCopy").text),
    "the last-time sheet names the day that session was done");
  app.sheetClose();
}

console.log("\nsession lifecycle state, read tolerantly");
{
  const prog = loadFixture("program.v2.sample.json");
  const day = prog.meta.days[0];

  /* A record already on a phone has none of the lifecycle keys, and absent status must
     read as OPEN. Written straight into storage and then opened by date, which is how it
     would really arrive — and the index has to be dropped, as the app's own writes do. */
  const legacyKey = "tp_sess_v1::2026-05-04::" + day;
  store.set(legacyKey, JSON.stringify({ block: "x", athlete: "y", week: 1, day,
    date: "2026-05-04", session: { readiness: "Green" },
    entries: { [prog.exercises[0].id]: { done: true, load: "100", reps: "5", rpe: "7",
      painDuring: "1", notes: "", sets: [{ set: 1, load: "100", reps: "5", rpe: "7",
        painDuring: "1", note: "" }] } } }));
  app.invalidateSessionIndex();
  app.openDate("2026-05-04");
  is([app.STATE.day, app.STATE.week], [day, 1],
    "a session already on the phone is found by its date and its claim adopted");
  const legacy = app.getSession();
  is(legacy.status, "open", "a stored session with no status reads as open");
  is([legacy.sealedAt, legacy.exportedAt, legacy.lastSetAt], ["", "", ""],
    "and the other lifecycle fields default to empty rather than undefined");
  is(legacy.session.readiness, "Green", "without losing what was already logged");
  is(legacy.entries[prog.exercises[0].id].sets.length, 1, "or the sets that were committed");
  assert(!app.sealed(legacy), "so it is not treated as sealed");

  /* Sealing is a stored fact, and editing a sealed session must not un-seal it. */
  legacy.status = "sealed"; legacy.sealedAt = "2026-05-04T18:00:00.000Z";
  app.saveSession(legacy);
  const reread = app.getSession();
  assert(app.sealed(reread), "a sealed session reads back as sealed");
  is(reread.sealedAt, "2026-05-04T18:00:00.000Z", "with the time it was sealed");

  /* A garbage status is not a third state. */
  store.set(legacyKey, JSON.stringify({ ...reread, status: "finished-ish" }));
  is(app.getSession().status, "open", "an unrecognised status falls back to open");

  /* exportedAt vs editedAt: information the app has never had before. */
  const s = app.getSession();
  s.status = "sealed"; s.exportedAt = "2026-05-04T18:00:00.000Z";
  s.editedAt = "2026-05-04T17:00:00.000Z";
  assert(!app.editedSinceExport(s), "a session exported after its last edit is not stale");
  app.saveSession(s);
  assert(app.editedSinceExport(app.getSession()),
    "but any later edit makes the exported file stale, without un-sealing the session");
  assert(app.sealed(app.getSession()), "editing a sealed session leaves it sealed");
}

console.log("\nthe session index");
{
  const prog = loadFixture("program.v2.sample.json");
  const day1 = prog.meta.days[0], day2 = prog.meta.days[1];
  const first = prog.exercises.find(e => e.day === day1);

  /* Log the same exercise on two earlier dates, then open a third. */
  const logOn = (date, load) => {
    app.selectDate(date); app.selectDay(day1);
    const c = logCardNode();
    const inputs = setInputs(c);
    type(inputs[0], load); type(inputs[1], "5");
    actionBtn(c, /^Log set|^Log final/).onclick();
  };
  logOn("2026-05-04", "100");
  logOn("2026-05-11", "105");
  app.selectDate("2026-05-18");

  is(app.sessionsOn("2026-05-11").length, 1, "a stored session is indexed on its date");
  is(app.sessionsOn("2026-05-11")[0].day, day1, "with the day it was logged against");
  is(app.sessionsOn("2026-05-13").length, 0, "a date with nothing stored resolves to nothing");

  const last = app.lastLoggedFor(first, "2026-05-18");
  is(last && last.date, "2026-05-11", "'last time' is the most recent EARLIER session");
  is(last && last.sets[0].load, "105", "and carries what was actually logged");
  const earlier = app.lastLoggedFor(first, "2026-05-11");
  is(earlier && earlier.date, "2026-05-04", "asking from an earlier date walks further back");
  is(app.lastLoggedFor(first, "2026-05-04"), null,
    "and the first session in the block has nothing before it");

  /* Matching survives a re-generated programme: same names, new ids. */
  const renamedIds = JSON.parse(JSON.stringify(prog));
  renamedIds.exercises.forEach((e, i) => { e.id = "regen-" + i; });
  const regen = renamedIds.exercises.find(e => e.day === day1);
  const byName = app.lastLoggedFor(regen, "2026-05-18");
  is(byName && byName.date, "2026-05-11",
    "a re-generated programme still finds last time by normalised name");
  is(app.lastLoggedFor({ id: "nope", name: "Nothing ever logged" }, "2026-05-18"), null,
    "an exercise never logged returns nothing rather than an empty row");

  /* It is a cache. Every write must drop it, or the calendar goes stale mid-block. */
  app.selectDate("2026-05-18"); app.selectDay(day2);
  const c = logCardNode();
  const inputs = setInputs(c);
  type(inputs[0], "60"); type(inputs[1], "8");
  actionBtn(c, /^Log set|^Log final/).onclick();
  is(app.sessionsOn("2026-05-18").length, 1,
    "a session logged after the index was read appears immediately");

  /* The demo namespace is separate storage, so it must be a separate index. */
  app.APP.source = "sample"; app.invalidateSessionIndex();
  is(app.sessionsOn("2026-05-11").length, 0, "sample mode never sees personal sessions");
  app.APP.source = "personal"; app.invalidateSessionIndex();
  is(app.sessionsOn("2026-05-11").length, 1, "and personal sessions come back");
}

console.log("\nthe rest clock's timestamp");
{
  const prog = loadFixture("program.v2.sample.json");
  app.selectDay(prog.meta.days[0]);
  is(app.getSession().lastSetAt, "", "a session with nothing logged has no last-set time");
  const c = logCardNode();
  const inputs = setInputs(c);
  type(inputs[0], "100"); type(inputs[1], "5");
  actionBtn(c, /^Log set|^Log final/).onclick();
  const stamped = app.getSession().lastSetAt;
  assert(/^\d{4}-\d{2}-\d{2}T/.test(stamped), "committing a set stamps lastSetAt");
  /* Session-level on purpose, and stored rather than held in memory. */
  is(app.getSession().lastSetAt, stamped, "and it is stored, so it survives a reload");
}

console.log("\nthe date view: one date, one action, and a claim picker");
{
  const today = app.todayISO();
  const wd = app.weekdayOf(today);
  const d1 = `Day 1 (${app.weekdayShort(wd)}) - Squat day`;
  const d2 = `Day 2 (${app.weekdayShort(wd % 7 + 1)}) - Press day`;
  store.clear(); ACTIVE_ELEMENT = null; app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  const rows = [];
  for(let w = 1; w <= 4; w++) for(const day of [d1, d2])
    rows.push({ id: `w${w}${day === d1 ? "d1" : "d2"}e1`, week: w, day,
      name: day === d1 ? "Back squat" : "Strict press", sets: "2", reps: "5",
      load: String(90 + w * 5), rpe: "RPE 7", tempo: "", rest: "", logHint: "",
      focus: "", progression: "" });
  app.loadProgram({ meta: { schema: "tp-program-2", block: "Dated", athlete: "Sample",
    athleteId: "sample", weeks: 4, days: [d1, d2] }, exercises: rows });
  app.setView("list");

  const head = () => cards().find(c => c.classList.contains("datehead"));
  const headText = () => { const h = head(); return h ? h.text : ""; };
  const foot = () => cards().find(c => c.classList.contains("datefoot"));

  assert(!!head(), "the date view leads with the date, not with an exercise");
  is(head().getAttribute("data-state"), "start", "…in the state the date resolves to");
  assert(/Today/.test(headText()), "today is named as today");
  assert(/Week 1/.test(headText()), "with the week the schedule puts it in");
  assert(!!buttonOf(head(), /^Start session$/), "and one primary action: Start");
  assert(!foot(), "nothing is offered to finish before anything has started");

  /* The check-in is above the list and below the action, so it never gates Start. */
  const order = cards().map(c => c.className);
  const iHead = order.findIndex(c => /datehead/.test(c));
  const ids = cards().map(c => c.id || "");
  const iCheck = ids.indexOf("checkinHost");
  const iCard = order.findIndex(c => /card ov/.test(c));
  assert(iHead === 0, "the head is first");
  assert(iCheck > iHead && iCheck < iCard,
    `the check-in sits between the action and the exercise list (${JSON.stringify(order)})`);
  assert(!head().findAll(n => n.tagName === "INPUT").length,
    "and the head itself has no inputs on it");

  /* Start writes the session, which is what makes the date a claim. */
  buttonOf(head(), /^Start session$/).onclick();
  is(app.viewMode(), "focus", "Start on the list, which is already on screen, opens the first exercise");
  app.setView("list");
  is(head().getAttribute("data-state"), "resume", "and the date now reads as in progress");
  assert(!!buttonOf(head(), /^Start logging$/), "offering the first exercise, because nothing is logged to resume");
  assert(!!buttonOf(foot(), /^Finish session$/), "with Finish at the end of the list");

  /* Finish seals, behind a confirmation that says what will be kept. */
  buttonOf(foot(), /^Finish session$/).onclick();
  assert(/0 of 1 exercises are marked done/.test(stubFor("#sheetCopy").text),
    `the confirmation says exactly what is being recorded (got ${JSON.stringify(stubFor("#sheetCopy").text)})`);
  sheetButton(/^Finish session$/).onclick();
  is(head().getAttribute("data-state"), "review", "the date is now a sealed session");
  assert(/Finished/.test(headText()), "which it says out loud");
  assert(!/export/i.test(headText()), "and says nothing about files — sync carries it");
  const save = buttonOf(foot(), /^Save a copy$/);
  assert(!!save && save.className === "quietaction", "a copy is one quiet link at the foot, not a bar");
  assert(!buttonOf(head(), /Start|Resume/), "with no Start or Resume left to offer");
  assert(!!buttonOf(head(), /^Log more$/), "but editing is still one tap away");

  /* Editing a sealed session does not un-seal it. */
  const s = app.getSession();
  s.session.overall = "knee quiet throughout";
  app.saveSession(s);
  app.renderMain();
  is(head().getAttribute("data-state"), "review", "an edit leaves the date sealed");

  /* Reopen is deliberate, and behind its own confirmation. */
  buttonOf(head(), /^Reopen day$/).onclick();
  sheetButton(/^Reopen day$/).onclick();
  is(head().getAttribute("data-state"), "resume", "reopening is available for a mis-tap");

  /* The claim picker: week and day together, current selection preselected. */
  buttonOf(head(), /Doing a different day\?/).onclick();
  const sheet = stubFor("#sheetBody");
  assert(/the schedule suggests Week 1/.test(stubFor("#sheetCopy").text),
    "the picker says what the schedule suggests");
  assert(/week and what you logged moves.*day and it stays/.test(stubFor("#sheetCopy").text),
    "and what changing the week or the day does to a session already here");
  const weekVal = () => sheet.findAll(n => n.classList.contains("stepval"))[0].text;
  is(weekVal(), "Week 1", "the week starts where the date already is");
  const dayBtns = () => sheet.findAll(n => n.classList.contains("dayitem"));
  is(dayBtns().length, 2, "every day of the programme is offered");
  is(dayBtns().map(b => b.getAttribute("aria-pressed")), ["true", "false"],
    "with the day already open preselected");
  sheet.findAll(n => n.classList.contains("stepbtn"))[1].onclick();
  is(weekVal(), "Week 2", "the week steps");
  dayBtns()[1].onclick();
  is(dayBtns().map(b => b.getAttribute("aria-pressed")), ["false", "true"], "and the day picks");
  const go = sheet.findAll(n => n.classList.contains("primary"))
    .find(b => /^Train Week/.test(b.text));
  is(go.text, "Train Week 2 · D2", "the confirm names both halves of the claim");
  go.onclick();
  is([app.STATE.week, app.STATE.day], [2, d2], "confirming claims week AND day together");
  is(app.dayExercises().map(e => e.load), ["100"], "so the prescriptions follow the week");
  is(app.openState(), "start", "and the new day has nothing stored yet");
  is(app.sessionsOn(today).length, 1, "while the session already on this date is untouched");

  /* Move the anchor back a fortnight, so there are passed dates inside the block at all. */
  app.setAnchorMonday(app.addDays(app.mondayOf(today), -14));
  app.openDate(app.addDays(today, -7));
  is(head().getAttribute("data-state"), "start", "a passed scheduled date is still just 'not done'");
  assert(!!buttonOf(head(), /^Log it late$/), "and offers to be logged late");
  assert(/days ago|Yesterday/.test(headText()), "saying how far back it is");
  is(app.STATE.week, 2, "at the week the schedule puts that date in");

  /* A rest day: no action, but the next session and the picker. */
  app.openDate(nonTrainingDate(app, [d1, d2]));
  is(head().getAttribute("data-state"), "rest", "an untrained weekday is a rest day");
  assert(/Rest day/.test(headText()), "and says so");
  assert(!buttonOf(head(), /Start|Resume|Log it late/), "with no session action at all");
  assert(/Next session/.test(headText()), "but it points at the next one");
  assert(!!buttonOf(head(), /Doing a different day\?/), "and the picker is still there");
  assert(!checkinCard(), "a rest day has no check-in to fill");
  assert(!foot(), "and nothing to finish");
}

console.log("\nonly Start, a logged set or a check-in answer starts a session");
{
  const today = app.todayISO();
  const wd = app.weekdayOf(today);
  const d1 = `Day 1 (${app.weekdayShort(wd)}) - Squat day`;
  const d2 = `Day 2 (${app.weekdayShort(wd % 7 + 1)}) - Press day`;
  const program = { meta: { schema: "tp-program-2", block: "Starting", athlete: "Sample",
    athleteId: "sample", weeks: 2, days: [d1, d2] }, exercises: [] };
  for(let w = 1; w <= 2; w++) for(const day of [d1, d2])
    program.exercises.push({ id: `w${w}${day === d1 ? "d1" : "d2"}e1`, week: w, day,
      name: day === d1 ? "Back squat" : "Strict press", sets: "2", reps: "5", load: "100",
      rpe: "RPE 7", tempo: "", rest: "", logHint: "", focus: "", progression: "" });
  const fresh = () => {
    store.clear(); ACTIVE_ELEMENT = null; app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
    app.loadProgram(JSON.parse(JSON.stringify(program)));
    app.setView("list");
  };
  const sessionKeys = () => [...store.keys()].filter(k => /^tp_(demo_)?sess_v1::/.test(k));
  const reload = () => {
    app.STATE = { week: 1, day: null, date: "not-a-date", focus: 0, setEdit: null };
    app.invalidateSessionIndex();
    app.adoptDate(today);
  };
  const headState = () => cards().find(c => c.classList.contains("datehead")).getAttribute("data-state");
  const notStarted = what => {
    is(sessionKeys(), [], `${what} stores no session`);
    is([app.openState(), headState(), app.calendarMark(today), app.dateStateOf(today).kind],
      ["start", "start", "scheduled", "start"], "…the date view, the calendar and Home agree on that");
  };

  const staged = [];
  sandbox.TPPrograms = { getActiveIdentity: () => ({ id: "p", revision: 1, pending: false }) };
  sandbox.TPSessions = { stage(key, id, payload){ staged.push(payload); } };
  sandbox.window.TPPrograms = sandbox.TPPrograms; sandbox.window.TPSessions = sandbox.TPSessions;

  fresh();
  notStarted("opening a date");
  type(setInputs(logCardNode())[0], "9");
  app.setView("list");
  notStarted("typing one character in a set");
  is(staged.length, 0, "…nothing is sent to the account");
  is(app.readPersonalSessions().length, 0, "…and nothing is there for a later upload to find");
  is(app.lastLoggedFor(app.dayExercises()[0], app.addDays(today, 1)), null, "…nor for last time");
  reload();
  is(app.getSession().entries["w1d1e1"].draft.load, "9", "what was typed is still there after a reload");
  assert(/typed, not logged/i.test(exCards()[0].text), "and shown as typed, not logged");
  app.applyClaim(2, d1);
  is(app.getSession().entries["w2d1e1"]?.draft.load, "9", "it follows a change of week");
  is(sessionKeys(), [], "which still starts nothing");
  app.applyClaim(1, d1);
  const box = checkinCard();
  const notes = box.findAll(n => n.tagName === "TEXTAREA")[0];
  type(notes, "s");
  notStarted("a character in the overall notes");

  const started = what => {
    is([sessionKeys().length, app.openState(), staged.length > 0], [1, "resume", true], what);
    is([...store.keys()].filter(k => /early/.test(k)), [], "…and what was typed is in it, not beside it");
  };
  buttonOf(cards().find(c => c.classList.contains("datehead")), /^Start session$/).onclick();
  started("tapping Start starts it");
  is([app.getSession().entries["w1d1e1"].draft.load, app.getSession().session.overall], ["9", "s"],
    "with everything typed before it");

  fresh(); staged.length = 0;
  const c = logCardNode();
  type(setInputs(c)[0], "95"); type(setInputs(c)[1], "5");
  is(sessionKeys(), [], "a typed set is not a started session");
  actionBtn(c, /^Log set/).onclick();
  started("logging a set starts it");

  fresh(); staged.length = 0;
  endExercise(logCardNode());
  started("skipping an exercise is a tap that logs something, so it starts it too");

  fresh(); staged.length = 0;
  cards();
  const answer = checkinCard().findAll(n => n.tagName === "INPUT")[0];
  type(answer, "3");
  started("answering the check-in starts it");
  is(stubFor("#main").children.find(n => n.classList && n.classList.contains("datehead")).getAttribute("data-state"),
    "resume", "the open page says so without being redrawn");
  assert(stubFor("#main").children.some(n => n.classList && n.classList.contains("datefoot")),
    "and gains its foot");

  /* A new block that puts the same day on the same date starts from its own blank page. */
  fresh();
  type(setInputs(logCardNode())[0], "9");
  app.setView("list");
  const next = JSON.parse(JSON.stringify(program)); next.meta.block = "Another block";
  app.loadProgram(next);
  is(app.openState(), "start", "a replaced block's date is still not started");
  is(Object.keys(app.getSession().entries), [], "and text typed for the old block is not shown under the new one");
  app.loadProgram(JSON.parse(JSON.stringify(program)));
  is(app.getSession().entries["w1d1e1"]?.draft.load, "9", "it waits for the block it was typed for");

  /* A phone in use today: a stored session is a started one, whatever is or is not in it. */
  fresh();
  store.set(app.sessionKey(), JSON.stringify({ block: "Starting", athlete: "Sample", week: 1, day: d1,
    date: today, session: { overall: "x" }, entries: {} }));
  reload();
  is(app.openState(), "resume", "a session stored by an earlier version counts as started");

  /* The sample keeps its own, like everything else about it. */
  fresh();
  app.APP.source = "sample"; app.invalidateSessionIndex();
  type(setInputs(logCardNode())[0], "9");
  is([...store.keys()].filter(k => /early/.test(k)).map(k => /^tp_demo_/.test(k)), [true],
    "the sample's typed text stays in the sample");
  app.APP.source = "personal"; app.invalidateSessionIndex();
  app.setView("list");
  sandbox.TPPrograms = undefined; sandbox.window.TPPrograms = undefined;
  sandbox.TPSessions = undefined; sandbox.window.TPSessions = undefined;
}

console.log("\nremoving a session");
{
  const today = app.todayISO();
  const wd = app.weekdayOf(today);
  const d1 = `Day 1 (${app.weekdayShort(wd)}) - Squat day`;
  const d2 = `Day 2 (${app.weekdayShort(wd % 7 + 1)}) - Press day`;
  const rows = [d1, d2].map((day, i) => ({ id: `w1d${i + 1}e1`, week: 1, day,
    name: "Back squat", sets: "2", reps: "5", load: "100", rpe: "RPE 7", tempo: "", rest: "",
    logHint: "", focus: "", progression: "" }));
  store.clear(); ACTIVE_ELEMENT = null; app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  app.loadProgram({ meta: { schema: "tp-program-2", block: "Removing", athlete: "Sample",
    athleteId: "sample", weeks: 1, days: [d1, d2] }, exercises: rows });
  app.setView("list");

  const calls = [];
  let saved = true, accepts = true;
  sandbox.TPPrograms = { getActiveIdentity: () => ({ id: "p", revision: 1, pending: false }) };
  sandbox.TPSessions = { stage(){}, isSaved: () => saved,
    remove(key){ calls.push([key, store.has(key)]); return accepts; } };
  sandbox.window.TPPrograms = sandbox.TPPrograms; sandbox.window.TPSessions = sandbox.TPSessions;

  const page = () => stubFor("#main").children.filter(n => n.nodeType === 1);
  const removeLink = () => { const f = cards().find(c => c.classList.contains("datefoot"));
    return f && buttonOf(f, /^Remove session$/); };
  const logSet = () => { const c = logCardNode(); type(setInputs(c)[0], "95"); type(setInputs(c)[1], "5");
    actionBtn(c, /^Log set|^Log final/).onclick(); app.setView("list"); };
  const copy = () => stubFor("#sheetCopy").text;

  assert(!removeLink(), "a date with no session has nothing to remove");
  logSet(); logSet();
  const key = app.sessionKey(), before = store.get(key);
  const last = cards()[cards().length - 1];
  assert(last.classList.contains("datefoot"), "the foot is the end of the session");
  is(last.findAll(n => n.tagName === "BUTTON").pop().text, "Remove session", "and removing is the last thing in it");
  is(removeLink().className, "quietaction", "small, not a main button");

  removeLink().onclick();
  assert(copy().includes(app.fmtDateLong(today)) && /\b2 sets\b/.test(copy()),
    `the question names the date and the number of sets (got ${JSON.stringify(copy())})`);
  assert(/hidden copy/.test(copy()), "and says the account keeps a hidden copy");
  is(store.get(key), before, "opening the question removes nothing");
  sheetButton(/^Cancel$/).onclick();
  is([store.get(key) === before, calls.length], [true, 0], "nor does cancelling it");

  saved = false;
  removeLink().onclick();
  assert(/gone for good/.test(copy()) && !/hidden copy/.test(copy()),
    "a session the account never had is said to be gone for good");
  sheetButton(/^Cancel$/).onclick();
  saved = true;

  accepts = false;
  removeLink().onclick(); sheetButton(/^Remove$/).onclick();
  is(store.get(key), before, "a removal the phone cannot store leaves the session alone");
  accepts = true; calls.length = 0;

  /* A second session on the same date, which must be left as it is. */
  app.applyClaim(1, d2); app.startSession(); logSet();
  const otherKey = app.sessionKey(), other = store.get(otherKey);
  app.applyClaim(1, d1);
  store.set(app.earlyKey(), JSON.stringify({ week: 1, session: {}, entries: {} }));
  removeLink().onclick(); sheetButton(/^Remove$/).onclick();
  is(calls, [[key, true]], "the removal is noted for the account before the phone lets go of the session");
  assert(!store.has(key), "it is gone from the phone");
  assert(![...store.keys()].some(k => /early/.test(k)), "with anything typed beside it");
  is(store.get(otherKey), other, "the other session on that date is untouched");
  is([app.STATE.day, app.openState()], [d2, "resume"], "and is what the date now shows");
  is(app.lastLoggedFor(app.PROGRAM.exercises[0], app.addDays(today, 1)).day, d2, "last time no longer finds it");

  removeLink().onclick(); sheetButton(/^Remove$/).onclick();
  is([app.STATE.day, app.STATE.week, app.openState()], [d1, 1, "start"],
    "with none left the date goes back to what the programme says");
  is(app.calendarMark(today), "scheduled", "on the calendar too");
  is(app.lastLoggedFor(app.PROGRAM.exercises[0], app.addDays(today, 1)), null, "and last time is empty");
  assert(!page().some(n => n.classList.contains("datefoot")), "nothing is left to remove");

  /* Finished sessions can be removed too, and rounds are counted as rounds. */
  logSet(); app.sealSession();
  assert(!!removeLink(), "a finished session can be removed");
  app.setView("focus");
  assert(!cards().some(c => buttonOf(c, /Remove session/)), "Log does not offer it");
  app.setView("list");

  /* The account says another phone removed it. */
  app.showRoute("date");
  app.droppedElsewhere(app.sessionKey());
  is([app.openState(), app.sessionsOn(today).length], ["start", 0],
    "a session removed on another phone leaves this one while it is open");
  assert(/another device/.test(stubFor("#toast").text), "and the page says why");
  app.showRoute("home");
  sandbox.TPPrograms = undefined; sandbox.window.TPPrograms = undefined;
  sandbox.TPSessions = undefined; sandbox.window.TPSessions = undefined;

  loadSynthetic([{ sets: "3 rounds", reps: "10 swings + 10 burpees" }]);
  app.startSession();
  const s = app.getSession(), e = app.entryFor(s, app.dayExercises()[0]);
  app.circuitState(e, app.dayExercises()[0]);
  e.sets.push({ set: 1, load: "", reps: "As prescribed", rpe: "", painDuring: "", note: "" });
  is(app.loggedWords(s), "1 round", "a circuit counts rounds");
  is(app.loggedWords({ entries: {} }), "no sets", "and an empty session says it has none");
}

console.log("\nexport records that the session left the phone");
{
  const prog = loadFixture("program.v2.sample.json");
  const c = logCardNode();
  const inputs = setInputs(c);
  type(inputs[0], "100"); type(inputs[1], "5");
  actionBtn(c, /^Log set|^Log final/).onclick();
  is(app.getSession().exportedAt, "", "a session that has never been exported says so");

  app.exportSession();
  const at = app.getSession().exportedAt;
  assert(/^\d{4}-\d{2}-\d{2}T/.test(at), "a successful export stamps exportedAt");
  assert(!app.editedSinceExport(app.getSession()), "and is not itself an edit");

  /* Copy JSON is the fallback when the download fails, and also how the JSON gets
     looked at — neither is a file on disk, so it claims nothing. */
  const s = app.getSession();
  s.session.overall = "second look";
  app.saveSession(s);
  assert(app.editedSinceExport(app.getSession()), "a later edit marks the file stale");
  app.setView("list");
  app.sealSession();
  app.renderMain();
  assert(!/export/i.test(cards().map(c => c.text).join(" ")),
    "the date view keeps the stale mark to itself — it is data for the coaching side");
}

console.log("\nthe hub: today first, this week as a strip, a tab bar to everything else");
{
  const today = app.todayISO();
  const wd = app.weekdayOf(today);
  const d1 = `Day 1 (${app.weekdayShort(wd)}) - Squat day`;
  const d2 = `Day 2 (${app.weekdayShort(wd % 7 + 1)}) - Press day`;
  store.clear(); ACTIVE_ELEMENT = null; app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  const rows = [];
  for(let w = 1; w <= 4; w++) for(const day of [d1, d2])
    rows.push({ id: `w${w}${day === d1 ? "d1" : "d2"}e1`, week: w, day,
      name: day === d1 ? "Back squat" : "Strict press", sets: "2", reps: "5",
      load: String(90 + w * 5), rpe: "RPE 7", tempo: "", rest: "", logHint: "",
      focus: "", progression: "" });
  app.loadProgram({ meta: { schema: "tp-program-2", block: "Hub block", athlete: "Sample",
    athleteId: "sample", weeks: 4, days: [d1, d2] }, exercises: rows });

  const home = () => { app.renderHome(); return stubFor("#homeBody"); };
  const homeText = () => home().text;
  const homeBtn = re => home().findAll(n => n.tagName === "BUTTON").find(b => re.test(b.text));
  const strip = () => home().findAll(n => n.classList.contains("cal-cell"));

  assert(/Hub block/.test(homeText()), "the hub names the block it is for");
  assert(/Today/.test(homeText()), "and always shows today, never the next thing");
  assert(/Week 1/.test(homeText()), "with what is on today");
  assert(!!homeBtn(/^Start session$/), "one primary action: Start");
  is(strip().length, 7, "this week is a strip of seven days");
  is(strip().filter(c => c.getAttribute("data-today") === "true").length, 1, "with today marked once");
  assert(!/^Calendar$|^Account$/m.test(homeText()), "and no rows to the other screens — the tab bar has them");
  /* Sync state is a line inside Account, never a badge here. */
  assert(!/queued|conflict|Syncing/.test(homeText()),
    "no sync badge competes with today's session for attention");

  /* Start from the hub lands on that date's own view. */
  homeBtn(/^Start session$/).onclick();
  is(app.APP.route, "date", "the hub's primary action opens the date");
  is(app.STATE.date, today, "…which is today");
  app.startSession();
  const c = logCardNode();
  const inputs = setInputs(c);
  type(inputs[0], "97.5"); type(inputs[1], "5");
  actionBtn(c, /^Log set|^Log final/).onclick();
  assert(/Resume/.test(homeText()), "an open session turns the hub's action into Resume");
  assert(/1 of 1 done|0 of 1 done/.test(homeText()), "with how far through it is");

  app.sealSession();
  assert(!!homeBtn(/^Review$/), "a sealed session turns it into Review");

  /* An earlier day this week carries its own mark in the strip, and opens at its claim. */
  const monday = app.mondayOf(today);
  const earlier = today === monday ? null : monday;
  const s1 = "tp_sess_v1::" + (earlier || app.addDays(today, -7)) + "::" + d1;
  const body = (date, day, week, status) => JSON.stringify({ block: "Hub block",
    athlete: "Sample", week, day, date, status,
    session: {}, entries: { [`w${week}${day === d1 ? "d1" : "d2"}e1`]:
      { done: true, sets: [{ set: 1, load: "100", reps: "5", rpe: "7", painDuring: "", note: "" }] } } });
  if(earlier){
    store.set(s1, body(earlier, d1, 3, "sealed"));
    app.invalidateSessionIndex();
    const cell = strip().find(c => c.getAttribute("aria-label").startsWith(app.fmtDate(earlier)));
    is(cell.getAttribute("data-state"), "sealed", "a finished day this week shows the calendar's own mark");
    cell.onclick();
    is(app.STATE.date, earlier, "tapping it opens that date");
    is(app.STATE.week, 3, "at the week it was claimed for");
  }
  const calLink = home().findAll(n => n.classList.contains("hs-link"))[0];
  calLink.onclick();
  is(app.APP.route, "calendar", "the strip's title opens the whole calendar");

  /* A rest day: no action, but the next session and the missed one behind. */
  const restProgram = { meta: { schema: "tp-program-2", block: "Rest block",
    athlete: "Sample", athleteId: "sample", weeks: 4, days: [d2] },
    exercises: [{ id: "w1d2e1", week: 1, day: d2, name: "Press", sets: "2", reps: "5",
      load: "60", rpe: "RPE 7", tempo: "", rest: "", logHint: "", focus: "", progression: "" }] };
  store.clear(); app.loadProgram(restProgram);
  app.setAnchorMonday(app.addDays(app.mondayOf(today), -7));
  is(app.dateStateOf(today).kind, "rest", "today is a rest day for this programme");
  assert(/Rest day/.test(homeText()), "the hub says so");
  assert(!homeBtn(/^Start session$|^Resume$|^Review$/), "with no session action");
  assert(/Rest day · next is/.test(homeText()), "but points at the next one, on the same line");
  assert(!homeBtn(/Open today anyway/), "with no separate way into today — the strip has it");
  const missed = app.lastMissed(today);
  assert(!!missed, "and finds the scheduled day just behind, unlogged");
  assert(!!homeBtn(/^Log .* late$/), "offering to log it late");
  is(homeBtn(/^Log .* late$/).className, "quietaction", "as a quiet link, never a button that competes");
  if(missed.date >= app.mondayOf(today))
    is(strip().filter(c => c.getAttribute("data-missed") === "true").length, 1,
      "and outlines the missed day in the strip");
  homeBtn(/^Log .* late$/).onclick();
  is(app.STATE.date, missed.date, "which opens that date");

  /* Once the last scheduled day HAS been trained, nothing is offered — a missed date
     stays quiet, and this is an offer rather than a list of accusations. */
  app.startSession();
  is(app.lastMissed(today), null, "a trained last-scheduled-day silences the offer");

  /* No programme is a state, not an error. */
  app.PROGRAM = null; app.refreshSchedule(); app.invalidateSessionIndex();
  assert(/No programme loaded/.test(homeText()), "no programme is an honest hub state");
  assert(!!homeBtn(/^Import a programme$/), "with the one action that fixes it");
}

console.log("\nthe calendar: every date resolves to exactly one state");
{
  const today = app.todayISO();
  const wd = app.weekdayOf(today);
  const d1 = `Day 1 (${app.weekdayShort(wd)}) - Squat day`;
  store.clear(); ACTIVE_ELEMENT = null; app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  app.loadProgram({ meta: { schema: "tp-program-2", block: "Cal", athlete: "Sample",
    athleteId: "sample", weeks: 3, days: [d1] },
    exercises: [1, 2, 3].map(w => ({ id: `w${w}d1e1`, week: w, day: d1, name: "Back squat",
      sets: "2", reps: "5", load: "100", rpe: "RPE 7", tempo: "", rest: "", logHint: "",
      focus: "", progression: "" })) });

  /* Sessions already in localStorage — written by an older build, with no status and no
     new keys — must appear on their correct dates with NO migration. This is the whole
     justification for keeping the existing tp_sess_v1::<date>::<day> key. */
  const oldDate = app.addDays(today, -7);
  store.set(`tp_sess_v1::${oldDate}::${d1}`, JSON.stringify({ block: "Cal", athlete: "Sample",
    week: 2, day: d1, date: oldDate, session: { amPainOnWaking: "5" },
    entries: { w2d1e1: { done: true, load: "100", reps: "5", rpe: "7", painDuring: "1",
      notes: "", sets: [{ set: 1, load: "100", reps: "5", rpe: "7", painDuring: "1", note: "" }] } } }));
  app.invalidateSessionIndex();
  is(app.sessionsOn(oldDate).length, 1, "a pre-existing session is found on its own date");
  is(app.calendarMark(oldDate), "part", "and marked as logged but not finished");

  is(app.calendarMark(today), "scheduled", "a scheduled date with nothing on it is 'scheduled'");
  is(app.calendarMark(app.addDays(today, 1)), "none", "an untrained weekday has no mark");
  app.gotoDate(today, "calendar");
  app.startSession();
  is(app.calendarMark(today), "claimed", "a started session with nothing logged is 'claimed'");
  const c = logCardNode();
  const inputs = setInputs(c);
  type(inputs[0], "100"); type(inputs[1], "5");
  actionBtn(c, /^Log set|^Log final/).onclick();
  is(app.calendarMark(today), "part", "logging turns it into 'part'");
  app.sealSession();
  is(app.calendarMark(today), "sealed", "and finishing into 'sealed'");
  is(app.calendarMark(app.addDays(today, -400)), "none", "a date far outside the block is plain");

  /* Exactly one state, for every date in a two-month sweep. */
  const seen = new Set();
  let bad = null;
  for(let i = -30; i <= 30; i++){
    const iso = app.addDays(today, i);
    const mark = app.calendarMark(iso);
    seen.add(mark);
    if(!["sealed", "part", "claimed", "scheduled", "none"].includes(mark)) bad = iso + " -> " + mark;
    const kind = app.dateStateOf(iso).kind;
    if(!["noprogram", "rest", "start", "resume", "review"].includes(kind))
      bad = bad || iso + " -> " + kind;
  }
  is(bad, null, "every date over two months resolves to one known state");
  assert(seen.has("scheduled") && seen.has("none") && seen.has("sealed"),
    `and the sweep actually covers several of them (${[...seen].join(", ")})`);

  /* The pain tick is gated on the athlete tracking it at all: no mark, and no legend
     entry, for someone who doesn't — not a greyed one. */
  is(app.calendarPain(oldDate), 5, "a pain-on-waking reading above zero shows on the calendar");
  app.SETTINGS.painOnWaking = false;
  is(app.calendarPain(oldDate), 0, "an athlete who does not track it sees no mark");
  const legendOff = app.calendarLegend().text;
  app.SETTINGS.painOnWaking = true;
  const legendOn = app.calendarLegend().text;
  assert(/on waking/.test(legendOn) && !/on waking/.test(legendOff),
    "…and no legend entry either");

  /* The calendar renders, covers the block plus a week either side, and the week labels
     name the block's weeks. */
  app.renderCalendar();
  const page = stubFor("#pageBody");
  const cells = page.findAll(n => n.classList.contains("cal-cell"));
  const weeks = page.findAll(n => n.classList.contains("cal-week")).map(n => n.text);
  assert(cells.length >= 35, `the calendar is a continuous scroll of weeks (${cells.length} cells)`);
  is(cells.length % 7, 0, "always whole weeks");
  assert(weeks.includes("W1") && weeks.includes("W3"), "labelled W1–Wn across the block");
  assert(weeks.includes("·"), "with dates outside the block still present but plain");
  is(page.findAll(n => n.classList.contains("cal-dow")).map(n => n.text),
    ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], "one column per weekday, Monday first");
  const todayCells = cells.filter(n => n.getAttribute("data-today") === "true");
  is(todayCells.length, 1, "exactly one cell is today");
  todayCells[0].onclick();
  is([app.APP.route, app.STATE.date, app.APP.from], ["date", today, "calendar"],
    "tapping a date opens it, and remembers it came from the calendar");
  app.backFromDate();
  is(app.APP.route, "calendar", "so back returns to the calendar rather than the hub");
}

console.log("\na new calendar date redraws Home and Calendar, and nothing else");
{
  const realToday = app.todayISO;
  const day1 = realToday(), day2 = app.addDays(day1, 1);
  const wd = app.weekdayOf(day1);
  const d1 = `Day 1 (${app.weekdayShort(wd)}) - Squat day`;
  const d2 = `Day 2 (${app.weekdayShort(wd % 7 + 1)}) - Press day`;
  const setup = () => {
    app.todayISO = () => day1;
    store.clear(); ACTIVE_ELEMENT = null; app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
    app.loadProgram({ meta: { schema: "tp-program-2", block: "Midnight", athlete: "Sample",
      athleteId: "sample", weeks: 2, days: [d1, d2] },
      exercises: [1, 2].flatMap(week => [d1, d2].map(day => ({ id: `w${week}${day === d1 ? "d1" : "d2"}e1`,
        week, day, name: day === d1 ? "Back squat" : "Strict press", sets: "3", reps: "5",
        load: "100", rpe: "RPE 7", tempo: "", rest: "", logHint: "", focus: "", progression: "" }))) });
  };
  const resume = type => {
    const hits = LISTENERS.filter(([t]) => t === type);
    hits.forEach(([, fn]) => fn({ type }));
    return hits.length;
  };
  const home = stubFor("#homeBody"), page = stubFor("#pageBody");
  const start = () => home.findAll(n => n.tagName === "BUTTON").find(b => /^Start session$/.test(b.text));
  const cells = host => host.findAll(n => n.classList.contains("cal-cell"));
  const marked = host => cells(host).filter(n => n.getAttribute("data-today") === "true")
    .map(n => n.getAttribute("aria-label").split(" — ")[0]);
  const homeDate = () => home.findAll(n => n.classList.contains("ht-date"))[0].text;
  const sessions = () => [...store.keys()].filter(k => k.startsWith("tp_sess_v1::"));

  /* An installed app may come back with any one of these and not the others. */
  for(const type of ["visibilitychange", "pageshow", "focus"]){
    setup(); app.showRoute("home");
    const drawn = home.children[0];
    assert(resume(type) > 0, `the app listens for ${type}`);
    assert(home.children[0] === drawn, `${type} on the same date redraws nothing on Home`);
    app.todayISO = () => day2;
    resume(type);
    is(homeDate(), app.fmtDateLong(day2), `${type} on a new date moves Home's Today to it`);
    is(marked(home), [app.fmtDate(day2)], "…and the week strip's today");
    assert(/Press day/.test(home.text), "…and the session offered");
    start().onclick();
    is([app.APP.route, app.STATE.date, app.STATE.day], ["date", day2, d2], "…and what Start opens");
  }

  setup(); app.showRoute("calendar");
  const grid = page.children[0];
  resume("visibilitychange");
  assert(page.children[0] === grid, "the calendar is left alone on the same date");
  app.todayISO = () => day2;
  resume("visibilitychange");
  is(marked(page), [app.fmtDate(day2)], "and marks the new today after midnight");

  /* Midnight with Home on screen, so no resume event has run. */
  setup(); app.showRoute("home");
  app.todayISO = () => day2;
  start().onclick();
  is(app.APP.route, "home", "Start on yesterday's Home does not open the old date");
  is(homeDate(), app.fmtDateLong(day2), "it redraws Home for today instead");
  is(sessions(), [], "and writes nothing");
  start().onclick();
  is([app.APP.route, app.STATE.date], ["date", day2], "so the next tap starts today");
  setup(); app.showRoute("calendar");
  app.todayISO = () => day2;
  cells(page).find(n => n.getAttribute("data-today") === "true").onclick();
  is([app.APP.route, marked(page)], ["calendar", [app.fmtDate(day2)]],
    "the calendar's old today cell redraws the same way");
  setup(); app.showRoute("calendar");
  app.todayISO = () => day2;
  const other = app.addDays(day1, 7);
  cells(page).find(n => n.getAttribute("aria-label").startsWith(app.fmtDate(other) + " ")).onclick();
  is([app.APP.route, app.STATE.date], ["date", other], "a cell picked by its own date still opens at once");

  /* Training past midnight: nothing under the athlete's hands moves. */
  setup(); app.gotoDate(day1, "home"); app.startSession();
  const card = logCardNode(), inputs = setInputs(card);
  type(inputs[0], "97.5");
  inputs[1].focus();
  const before = JSON.stringify(app.STATE), main = stubFor("#main").children.slice();
  app.todayISO = () => day2;
  ["visibilitychange", "pageshow", "focus"].forEach(resume);
  is(app.APP.route, "date", "an open session stays open past midnight");
  is(JSON.stringify(app.STATE), before, "on the same date and exercise");
  assert(stubFor("#main").children.every((n, i) => n === main[i]) && setInputs(card)[1] === inputs[1],
    "with nothing rebuilt under the input");
  assert(ACTIVE_ELEMENT === inputs[1], "and the field still focused");
  type(inputs[1], "5");
  actionBtn(card, /^Log set/).onclick();
  is(sessions(), [`tp_sess_v1::${day1}::${d1}`], "the next set is logged to the date it was started on");
  is(app.getSession().entries.w1d1e1.sets.map(x => x.load), ["97.5"], "in the same session");
  app.backFromDate();
  is(homeDate(), app.fmtDateLong(day2), "and leaving it shows today's Home");

  /* A day opened but not started holds nothing yet, so it stops calling itself today. */
  const main2 = stubFor("#main");
  const head = () => main2.findAll(n => n.classList.contains("datehead"))[0];
  const rel = () => head().findAll(n => n.classList.contains("dh-rel"))[0].text;
  const openDay1 = () => { setup(); app.setView("list"); app.showRoute("home"); app.gotoDate(day1, "home"); };
  for(const type of ["visibilitychange", "pageshow", "focus"]){
    openDay1();
    const drawn = head().children[0], rest = main2.children.slice();
    resume(type);
    assert(head().children[0] === drawn, `${type} on the same date redraws nothing on an unstarted day`);
    app.todayISO = () => day2;
    resume(type);
    is(rel(), "Yesterday", `${type} on a new date: an unstarted day says Yesterday`);
    assert(!!buttonOf(head(), /^Log it late$/) && !buttonOf(head(), /^Start session$/), "…and offers to log late");
    is([app.STATE.date, app.STATE.day, sessions()], [day1, d1, []], "…on the date that was opened, writing nothing");
    assert(main2.children.every((n, i) => n === rest[i]), "…with the check-in and exercises below untouched");
  }
  openDay1(); app.todayISO = () => day2;
  buttonOf(head(), /^Start session$/).onclick();
  is([sessions(), rel(), app.viewMode()], [[], "Yesterday", "list"],
    "Start on an unstarted day drawn as today, tapped after midnight, says Yesterday and writes nothing");
  buttonOf(head(), /^Log it late$/).onclick();
  is(sessions(), [`tp_sess_v1::${day1}::${d1}`], "Log it late then logs to the date it names");
  setup(); app.setView("list"); app.showRoute("home"); app.gotoDate(day2, "home"); app.todayISO = () => day2;
  buttonOf(head(), /^Start session$/).onclick();
  is(sessions(), [`tp_sess_v1::${day2}::${d2}`], "a day opened ahead of time starts at once when it arrives");

  openDay1(); app.setView("focus");
  const logged = main2.children[0];
  setInputs(logged)[0].focus();
  const field = ACTIVE_ELEMENT;
  assert(!/not today/.test(stubFor("#ctxLine").textContent), "the logger's header is quiet on today");
  app.todayISO = () => day2; resume("focus");
  assert(/not today/.test(stubFor("#ctxLine").textContent), "and says not today after midnight, before anything is logged");
  assert(main2.children[0] === logged && ACTIVE_ELEMENT === field, "without rebuilding the card or moving focus");

  openDay1(); app.startSession(); app.renderMain();
  const open = head().children[0];
  app.todayISO = () => day2; resume("focus");
  assert(head().children[0] === open, "a started session's page is not redrawn at all");

  app.PROGRAM = null; app.refreshSchedule(); app.invalidateSessionIndex();
  app.showRoute("calendar");
  const empty = page.children[0];
  resume("focus");
  assert(page.children[0] === empty, "a calendar with no programme is not redrawn on every resume");
  app.todayISO = realToday;
}

console.log("\nrouting: one place decides which surface is visible");
{
  const seen = {};
  ["entry", "home", "calendar", "date", "programme", "account"].forEach(route => {
    app.showRoute(route);
    seen[route] = {
      entry: !stubFor("#profileView").hidden, home: !stubFor("#homeView").hidden,
      page: !stubFor("#pageView").hidden, date: !stubFor("#workoutView").hidden
    };
    seen[route + "Tabs"] = !stubFor("#tabBar").hidden;
  });
  is(["entry", "home", "calendar", "date", "programme", "account"].map(r => seen[r + "Tabs"]),
    [false, true, true, false, true, true], "the tab bar is on the four top-level screens, never the gate or a date");
  app.showRoute("calendar");
  is(stubFor("#tabCalendar").getAttribute("aria-current"), "page", "and marks the one you are on");
  is(stubFor("#tabHome").getAttribute("aria-current"), "false", "and only that one");
  /* The coach published a revision the athlete has not taken: the Programme tab says so. */
  loadFixture("program.v2.sample.json");
  const library = current => ({ getState: () => ({ items: [{ id: "p1", current }], activeId: "p1" }), getActiveIdentity: () => ({ id: "p1" }) });
  sandbox.TPPrograms = sandbox.window.TPPrograms = library(false);
  app.showRoute("home");
  is(stubFor("#tabDot").hidden, false, "an update waiting puts a dot on the Programme tab");
  sandbox.TPPrograms = sandbox.window.TPPrograms = library(true);
  app.showRoute("home");
  is(stubFor("#tabDot").hidden, true, "and taking it clears the dot");
  delete sandbox.TPPrograms; delete sandbox.window.TPPrograms;
  is(seen.entry, { entry: true, home: false, page: false, date: false }, "the gate stands alone");
  is(seen.home, { entry: false, home: true, page: false, date: false }, "so does the hub");
  is(seen.calendar, { entry: false, home: false, page: true, date: false },
    "the calendar shares the page chrome");
  is(seen.programme, { entry: false, home: false, page: true, date: false }, "so does Programme");
  is(seen.account, { entry: false, home: false, page: true, date: false }, "and Account");
  is(seen.date, { entry: false, home: false, page: false, date: true }, "and the date view is its own");
  app.showRoute("nonsense");
  is(app.APP.route, "entry", "an unknown route falls back to the gate rather than showing nothing");
  app.showRoute("date");
  is(app.APP.surface, "workout", "the older `surface` question still answers correctly");
  app.showRoute("home");
  is(app.APP.surface, "profile", "…in both directions");
}

console.log("\nthe focus logger: the instruments, and the regressions this can reintroduce");
{
  const prog = loadFixture("program.v2.sample.json");
  const exs = app.dayExercises();
  const first = exs[0];

  /* ---- the reported regressions, first, because this phase can bring each one back ---- */
  const c = logCardNode();
  const inputs = setInputs(c);
  const rpe = c.findAll(n => n.classList.contains("pickerbtn"))[0];
  assert(!!rpe, "RPE is still a picker, not a keyboard field");
  /* Typing a full 7.5 through the picker must not move focus or rebuild the row. */
  ACTIVE_ELEMENT = inputs[0];
  inputs[0].value = "100"; inputs[0].oninput();
  is(ACTIVE_ELEMENT, inputs[0], "an oninput never moves focus off the field it fired from");
  is(setInputs(exCards()[0])[0], inputs[0],
    "and never replaces the input node — the old focus-loss bug");
  const rated = app.dayExercises().findIndex(x => !(parseInt((/RPE (\d+)/.exec(x.rpe) || [])[1], 10) < 6) && !app.circuitOf(x));
  app.goFocus(rated);
  actionBtn(logCardNode(), /^Log set/).onclick(); answer(logCardNode(), 7.5);
  is(app.getSession().entries[app.dayExercises()[rated].id].sets[0].rpe, "7.5",
    "a half-point RPE is stored exactly as picked");

  /* metricOf() still drives the reps field: a 45-second hold must not get a digits-only
     keypad, and the label has to say what the number means. */
  const holdEx = { name: "Spanish squat isometric", sets: "3", reps: "45 sec" };
  is(app.metricOf(holdEx).fieldLabel, "Hold (s)", "a 45-second hold is a Hold, in seconds");
  is(app.metricOf(holdEx).placeholder, "45", "with the prescription as its placeholder");
  is(app.metricOf({ reps: "8-10 min" }).fieldLabel, "Time (min)", "a warm-up is minutes");
  is(app.metricOf({ reps: "20 m" }).fieldLabel, "Dist (m)", "a sled drag is metres");
  is(app.metricOf({ reps: "5 cleans + 15 cal bike" }).inputmode, "text",
    "and prose gets a full keyboard, never a numeric keypad");
  const holdCard = (() => {
    loadSynthetic([{ name: "Spanish squat isometric", sets: "3", reps: "45 sec" }]);
    return logCardNode();
  })();
  const holdInput = setInputs(holdCard)[1];
  is(holdInput.getAttribute("inputmode"), "decimal",
    "the rendered field opens a keyboard that can type a decimal, not a digits-only pad");
  is(holdInput.getAttribute("placeholder"), "45", "…with the prescribed hold in it");

  /* ---- the hold stopwatch ----
     Its own clock and interval registry: what matters is which button a live ticker
     repaints, and that there is only ever one. */
  {
    const clock = vm.runInContext("Date", sandbox), realNow = clock.now;
    const realSet = app.setInterval, realClear = app.clearInterval;
    const live = new Map(); let ids = 0, t0 = 0;
    app.setInterval = fn => { live.set(++ids, fn); return ids; };
    app.clearInterval = id => { live.delete(id); };
    const watch = () => stubFor("#main").findAll(n => n.classList.contains("holdwatch"))[0];
    const seen = [];
    /* n seconds after the hold began: mark which buttons are still on the page, then let
       every live interval fire once. */
    const at = n => {
      clock.now = () => t0 + n * 1000;
      const now = watch(); if(now && !seen.includes(now)) seen.push(now);
      seen.forEach(b => { b.isConnected = b === now; });
      [...live.values()].forEach(fn => fn());
    };
    const entry = id => app.getSession().entries[id || "w1d1e1"];
    const field = () => setInputs(exCards()[0])[1].value;
    const start = () => { watch().onclick(); t0 = Date.parse(entry().draft.holdStart); };
    const open = reps => {
      loadSynthetic([{ name: "Wall sit", sets: "3", reps }, { name: "Back squat", sets: "3", reps: "5" }]);
      logCardNode(); at(0);
      return live.size;                                  /* the rest clock's, if it is running */
    };

    let idle = open("45 sec");
    is(watch().text, "Time it", "an unstarted stopwatch offers to time the hold");
    start();
    is(live.size, idle + 1, "starting a hold starts one ticker");
    at(5);
    is(watch().text, "Stop · 0:05", "…which counts on screen");

    const mainText = () => exCards()[0].findAll(n => n.classList.contains("mainrow"))[0].children[0].text;
    is(mainText(), "Stop the hold · 0:05", "…on the main button too, which cannot log a set mid-hold");

    const first = watch();
    app.renderMain();
    assert(watch() !== first, "a redraw replaces the button");
    at(9);
    is(watch().text, "Stop · 0:09", "…and the running hold keeps counting");
    is(live.size, idle + 1, "…on one ticker, not one per redraw");
    is(first.text, "Stop · 0:05", "…while the button that left the page is no longer painted");

    buttonOf(exCards()[0], /\+ note/).onclick();
    is(live.size, idle + 1, "a redraw replaces the ticker at once, not a second later");
    at(12);
    is(watch().text, "Stop · 0:12", "opening a note does not freeze it either");

    app.stepFocus(1);
    at(20);
    is(live.size, idle, "paging away stops the ticker with its button");
    app.stepFocus(-1);
    is(watch().text, "Stop · 0:20", "paging back shows the true elapsed time");
    at(21);
    is(watch().text, "Stop · 0:21", "…and it counts on from there");

    /* A reload: no intervals survive, only what was stored. */
    live.clear();
    app.renderMain();
    at(30);
    is(watch().text, "Stop · 0:30", "a hold that was running before a reload is still counting");
    is(field(), "45", "nothing is written over the plan's time while it runs");
    is(entry().draft.reps, "45", "…nor into the saved draft");
    at(47);
    watch().onclick();
    is(entry().draft.reps, "47", "Stop records the whole hold in seconds, redraws and all");
    is(entry().draft.holdStart, "", "…and clears the start");
    is(watch().text, "Time it", "…and the button is ready for the next hold");
    is(live.size, idle, "…with no ticker left behind");

    idle = open("8-10 min");
    start(); at(60);
    app.renderMain();
    at(510);
    is(watch().text, "Stop · 8:30", "a hold in minutes keeps counting through a redraw too");
    is(entry().draft.reps, "8", "…with nothing written until Stop");
    watch().onclick();
    is(entry().draft.reps, "8.5", "…which records minutes");

    /* A hold is the only thing under way: Finish has to see it with nothing typed. */
    open("45 sec"); start(); at(25);
    app.confirmFinish();
    is([stubFor("#sheetTitle").text, entry().draft.reps], ["1 set typed but not logged", "25"], "Finish stops a running hold and asks about it");
    app.sheetClose();
    open("45 sec"); start(); at(0);
    app.confirmFinish();
    is([stubFor("#sheetTitle").text, entry().draft.holdStart], ["Finish this session?", ""], "…and one too short to measure is ended, then Finish asks as usual");
    app.sheetClose();

    /* The main button mid-hold ends the hold; the set is logged by the next tap. */
    idle = open("45 sec");
    type(setInputs(exCards()[0])[1], "40");
    start(); at(32);
    actionBtn(exCards()[0], /^Stop the hold/).onclick();
    is([entry().sets.length, entry().draft.reps, entry().draft.holdStart, mainText()], [0, "32", "", "Log set 1 · 32 s"],
      "the main button mid-hold stops it and logs nothing, then says what it measured");
    is(live.size, idle, "…with nothing left ticking");
    actionBtn(exCards()[0], /Log set 1/).onclick();
    is([entry().sets[0].reps, entry().draft.holdStart], ["32", undefined], "the next tap logs the measured time, against the set that was held");
    is(watch().text, "Time it", "…and the next set's stopwatch has not started");
    start(); at(20);
    buttonOf(exCards()[0], /End after/).onclick();
    assert(/2 of 3 planned sets/.test(stubFor("#sheetCopy").text), "ending the exercise mid-hold counts the hold");
    app.sheetClose();
    is(entry().draft.reps, "20", "…which is kept if the athlete goes back");
    app.renderMain(); start(); at(25);
    app.confirmFinish();
    assert(stubFor("#sheetBody").text.includes("Wall sit · set 2 · 25s"), "Finish mid-hold asks about the time held");
    sheetButton(/^Discard$/).onclick(); app.sheetClose();
    actionBtn(logCardNode(), /Log set 2/).onclick();
    exCards(); type(setInputs(exCards()[0])[1], "40"); actionBtn(exCards()[0], /Log set 3/).onclick();
    chipsOf(exCards()[0])[2].onclick(); const last3 = actionBtn(exCards()[0], /Delete set/); last3.onclick(); last3.onclick();
    chipsOf(exCards()[0])[0].onclick(); type(setInputs(exCards()[0])[1], "40"); actionBtn(exCards()[0], /^Save set 1/).onclick();

    /* Timing a hold while editing a logged set works on the copy, like typing does. */
    const chip = () => chipsOf(exCards()[0])[0];
    const editStart = () => { chip().onclick(); watch().onclick(); t0 = Date.parse(entry().sets[0].edit.holdStart); };
    editStart(); at(52); watch().onclick();
    is([entry().sets[0].reps, entry().sets[0].edit.reps], ["40", "52"], "a hold timed in an edit waits for Save");
    actionBtn(exCards()[0], /^Cancel/).onclick();
    is(entry().sets[0].reps, "40", "…and Cancel drops it");
    editStart(); at(33); watch().onclick();
    actionBtn(exCards()[0], /^Save set 1/).onclick();
    is(entry().sets[0].reps, "33", "…while Save keeps it");
    editStart(); at(28); actionBtn(exCards()[0], /^Stop the hold/).onclick();
    is([entry().sets[0].reps, mainText()], ["33", "Save set 1"], "mid-hold, the main button stops the hold there too, and saves nothing");
    actionBtn(exCards()[0], /^Save set 1/).onclick();
    is([entry().sets[0].reps, entry().sets[0].edit], ["28", undefined], "…until Save");
    editStart(); app.stepFocus(1); app.stepFocus(-1); at(6);
    is(watch().text, "Stop · 0:06", "a hold running in an edit is still on screen after paging away");
    actionBtn(exCards()[0], /^Cancel/).onclick();
    editStart(); actionBtn(exCards()[0], /^Cancel/).onclick();
    assert(!JSON.parse(app.localStorage.getItem(app.sessionKey())).entries.w1d1e1.sets[0].edit,
      "cancelling mid-hold drops the running stopwatch from the saved copy too");

    /* Changing week mid-hold. */
    const D = "Day 1 (Mon) - Holds";
    const mk = (w, name, reps) => ({ id: `w${w}d1e1`, week: w, day: D, name, sets: "3", reps, load: "Bodyweight", rpe: "",
      tempo: "", rest: "", logHint: "", focus: "", progression: "" });
    const twoWeeks = (name, reps) => {
      app.sheetClose(); stubFor("#sheetTitle").textContent = ""; store.clear();
      app.loadProgram({ meta: { schema: "tp-program-2", block: "Holds", athlete: "Sample", athleteId: "sample", weeks: 2, version: 1, days: [D] },
        exercises: [mk(1, "Wall sit", "45 sec"), mk(2, name, reps)] });
      app.sheetClose(); stubFor("#sheetTitle").textContent = "";
      app.applyClaim(1, D); app.STATE.focus = 0; logCardNode(); at(0); start(); at(10);
      app.applyClaim(2, D); app.STATE.focus = 0;
    };
    twoWeeks("Wall sit", "50 sec"); at(15);
    is([app.STATE.week, watch().text, entry("w2d1e1").sets.length], [2, "Stop · 0:15", 0], "a hold follows its exercise to another week, still counting");
    for(const [name, reps, why] of [["Plank", "45 sec", "Not in Week 2"], ["Wall sit", "12", "Measured differently"]]){
      twoWeeks(name, reps);
      is([app.STATE.week, stubFor("#sheetBody").text.includes(why), /a hold still being timed/.test(stubFor("#sheetBody").text)], [1, true, true],
        `${name} × ${reps} in the new week: nothing moves until the athlete decides about the hold`);
      sheetButton(/^Cancel$/).onclick(); app.renderMain(); at(20);
      is(watch().text, "Stop · 0:20", "…and Cancel leaves it running where it was");
    }
    app.openDate(app.addDays(app.todayISO(), 1)); app.openDate(app.todayISO()); app.STATE.focus = 0; app.renderMain();
    is(watch() && watch().text, "Stop · 0:20", "it is still there after looking at another date before Start");

    clock.now = realNow; app.setInterval = realSet; app.clearInterval = realClear;
  }

  /* ---- the rest clock ---- */
  loadFixture("program.v2.sample.json");
  is(app.parseRestSeconds({ rest: "90 sec" }), 90, "a rest in seconds is read as seconds");
  is(app.parseRestSeconds({ rest: "2.5-3 min" }), 150,
    "a range takes its lower bound — the mark is 'you may go', not 'you must wait'");
  is(app.parseRestSeconds({ rest: "EMOM / 90 sec" }), 90, "and prose around it is ignored");
  is(app.parseRestSeconds({ rest: "~90 sec between rounds" }), 90, "…in either direction");
  is(app.parseRestSeconds({ rest: "1 min easy between" }), 60, "minutes too");
  /* A unit is REQUIRED: guessing at a bare number would read 90 as an hour and a half. */
  is(app.parseRestSeconds({ rest: "90" }), 0, "a bare number is never guessed at");
  is(app.parseRestSeconds({ rest: "-" }), 0, "and prose simply leaves the clock unmarked");
  is(app.parseRestSeconds({ rest: "Included" }), 0, "…as does 'Included'");
  is(app.parseRestSeconds({}), 0, "…and a missing rest");

  is(app.restSeconds({ lastSetAt: "" }), null,
    "with nothing logged there is no rest to show — not zero");
  is(app.restSeconds({ lastSetAt: "not a date" }), null, "corrupt storage shows nothing");
  const t0 = Date.parse("2026-05-04T10:00:00.000Z");
  is(app.restSeconds({ lastSetAt: "2026-05-04T10:00:00.000Z" }, t0 + 95000), 95,
    "otherwise it is exactly now minus lastSetAt");
  is(app.fmtClock(95), "1:35", "shown as minutes and seconds");
  is(app.fmtClock(0), "0:00", "including the moment a set lands");
  is(app.fmtClock(605), "10:05", "and past ten minutes");

  /* Inside the prescribed rest it counts down; past it, it counts on rather than expiring. */
  is(app.restReading(30, 90), { value: "1:00", label: "rest left · 1:30", ready: false },
    "inside the prescribed rest it counts DOWN to 'you may go', in the 'now' colour");
  is(app.restReading(105, 90), { value: "+0:15", label: "past 1:30 rest", ready: true },
    "past it, it counts on as '+0:15' instead of expiring");
  is(app.restReading(40, 0), { value: "0:40", label: "since last set", ready: true },
    "with no countable rest it stays the plain count-up");
  is([89, 90, 91, 92, 500].map(n => app.restCueDue(n, 90)), [false, true, true, false, false],
    "the cue is due only in the two seconds after the rest runs out — never on a late reload");
  is(app.restCueDue(90, 0), false, "and never without a prescribed rest to run out");
  /* Once per set, and only when switched on. */
  let buzzes = 0;
  app.navigator.vibrate = () => { buzzes++; return true; };
  const due = { lastSetAt: new Date(Date.now() - 90000).toISOString() };
  app.SETTINGS.restCue = false;
  app.restClockNode({ rest: "90 sec" }, due)._paint();
  is(buzzes, 0, "the cue is off by default — switched off, the clock never buzzes");
  app.SETTINGS.restCue = true;
  const cueNode = app.restClockNode({ rest: "90 sec" }, due);
  cueNode._paint(); cueNode._paint();
  is(buzzes, 1, "switched on, it fires once when the rest runs out, not on every repaint");
  app.restClockNode({ rest: "90 sec" }, { lastSetAt: new Date(Date.now() - 90500).toISOString() })._paint();
  is(buzzes, 2, "and again after the next set");
  app.document.visibilityState = "hidden";
  app.restClockNode({ rest: "90 sec" }, { lastSetAt: new Date(Date.now() - 91000).toISOString() })._paint();
  is(buzzes, 2, "a backgrounded page never cues, even if it still repaints inside the window");
  app.document.visibilityState = "visible";
  app.SETTINGS.restCue = false; delete app.navigator.vibrate;

  /* It is stored, so it survives a reload, a backgrounded tab and a killed PWA — there
     is no timer state to lose. */
  const card = logCardNode();
  const ins = setInputs(card);
  type(ins[0], "100"); type(ins[1], "5");
  actionBtn(card, /^Log set|^Log final/).onclick();
  const stamped = app.getSession().lastSetAt;
  assert(/^\d{4}-\d{2}-\d{2}T/.test(stamped), "committing a set stamps the clock's origin");
  const clock = exCards()[0].findAll(n => n.classList.contains("restclock"))[0];
  assert(!!clock, "the logger shows a rest clock");
  assert(!clock.hidden, "…once something has been logged");
  assert(/^\d+:\d{2}$/.test(clock.findAll(n => n.classList.contains("rc-value"))[0].text),
    "reading as a clock");
  /* Reload: fresh STATE, same storage. The clock comes back because it is derived. */
  app.STATE = { week: app.STATE.week, day: app.STATE.day, date: app.STATE.date,
    focus: 0, setEdit: null };
  app.invalidateSessionIndex();
  is(app.getSession().lastSetAt, stamped, "and it is still there after a reload");
  /* Nothing in the log path reads it, so it can never interfere with logging. The
     payload's own `exportedAt` is stamped at build time, so it is the one key that
     legitimately differs between two builds. */
  const payload = () => { const p = app.buildSessionExport(); delete p.exportedAt;
    return JSON.stringify(p); };
  const before = payload();
  app.getSession();
  is(payload(), before, "and it never reaches an export or changes one");
  assert(!/lastSetAt|sealedAt|editedAt|"status"/.test(before),
    "…nor do any of the other lifecycle fields");

  /* ---- "last time" ---- */
  /* Its own programme, with a genuinely multi-set exercise: the fixture's day 1 opens
     with a one-set warm-up, and one commit there finishes the exercise and advances. */
  const day1 = "Day 1 (Mon) - Squat day";
  store.clear(); app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  app.loadProgram({ meta: { schema: "tp-program-2", block: "Last time", athlete: "Sample",
    athleteId: "sample", weeks: 2, days: [day1] },
    exercises: [1, 2].map(w => ({ id: `w${w}d1e1`, week: w, day: day1, name: "Back squat",
      sets: "4", reps: "5", load: "100", rpe: "RPE 7", tempo: "", rest: "2-3 min",
      logHint: "", focus: "", progression: "" })) });
  app.openDate("2026-06-01"); app.applyClaim(1, day1);
  const log = (load, reps) => { const k = logCardNode(); const i = setInputs(k);
    type(i[0], load); type(i[1], reps);
    actionBtn(k, /^Log set|^Log final/).onclick(); };
  log("100", "5"); log("105", "5");
  app.openDate("2026-06-08"); app.applyClaim(1, day1);
  const lt = () => { const k = logCardNode();
    return k.findAll(n => n.classList.contains("lasttime"))[0]; };
  const line = lt();
  assert(!!line, "the logger shows what was lifted last time");
  assert(/Set 1 last time/.test(line.text), "matched to the set about to be logged");
  assert(/100/.test(line.text), "with that set's actual load");
  assert(/days ago|yesterday|weeks ago/.test(line.text), "and how long ago it was");
  /* Not a target: it must not borrow the colour that means "logged". */
  const value = line.findAll(n => n.classList.contains("lt-value"))[0];
  assert(!!value && !/good|accent/.test(String(value.className)),
    "and it is not coloured as a target — it is a fact about the past");
  /* Set 2 of this session reads set 2 of last time. */
  log("100", "5");
  assert(/Set 2 last time/.test(lt().text), "the second set reads the second set last time");
  assert(/105/.test(lt().text), "…with the load that set actually carried");
  /* Past the end of last time's sets, it falls back to the top set. */
  log("100", "5"); log("100", "5");
  assert(/Top set last time/.test(lt().text),
    "past the end of last time's sets it falls back to the top set");
  assert(/105/.test(lt().text), "which is the heaviest one, not the last one");
  /* Silent rather than empty when there is nothing to compare against. */
  app.openDate("2026-05-01"); app.applyClaim(1, day1);
  is(lt(), undefined, "an exercise with nothing before it prints no row at all");
  is(app.agoWords(0), "today", "…");
  is([app.agoWords(1), app.agoWords(6), app.agoWords(21), app.agoWords(120)],
    ["yesterday", "6 days ago", "3 weeks ago", "4 months ago"],
    "how long ago is worded at the scale it matters");

  /* ---- "last time" prefers the same day last week, and opens every set ---- */
  /* One lift on three days, so "most recent" and "same day last week" disagree. */
  const dA = "Day 1 (Mon) - A", dB = "Day 2 (Thu) - B", dC = "Day 3 (Sat) - C";
  const twice = { meta: { schema: "tp-program-2", block: "Twice", athlete: "Sample",
    athleteId: "sample", weeks: 2, days: [dA, dB, dC] },
    exercises: [1, 2].flatMap(w => [dA, dB, dC].map((d, i) => ({
      id: `w${w}d${i + 1}e1`, week: w, day: d, name: "Back squat", sets: "3", reps: "5",
      load: w === 1 ? "100" : "105", rpe: "RPE 7", tempo: "", rest: "2 min", logHint: "",
      focus: "", progression: "" }))) };
  store.clear(); app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  app.loadProgram(twice);
  app.openDate("2026-06-01"); app.applyClaim(1, dA); log("100", "5"); log("102", "4");
  app.openDate("2026-06-04"); app.applyClaim(1, dB); log("90", "8");
  app.openDate("2026-06-08"); app.applyClaim(2, dA); log("105", "5");
  app.openDate("2026-06-11"); app.applyClaim(2, dB);
  const sq = app.dayExercises()[0];
  is(app.previousFor(sq, "2026-06-11").date, "2026-06-04",
    "the same day last week beats a more recent session on another day");
  assert(/90/.test(lt().text), "and the rail shows that session, not the most recent one");
  app.openDate("2026-06-13"); app.applyClaim(2, dC);
  is(app.previousFor(app.dayExercises()[0], "2026-06-13").date, "2026-06-08",
    "with no same-day session last week it falls back to the most recent");

  /* The popup: every set, read-only, prescription from THEN, closable. */
  app.openDate("2026-06-08"); app.applyClaim(2, dA);
  app.sheetClose();
  lt().onclick();
  const body = stubFor("#sheetBody");
  is(stubFor("#sheetTitle").text, "Back squat", "tapping 'last time' opens a popup for that exercise");
  assert(/Week 1/.test(stubFor("#sheetCopy").text), "saying which week it came from");
  assert(!/Day 1 \(Mon\)/.test(stubFor("#sheetCopy").text),
    "…and not repeating the day when it is the day being trained");
  const cells = body.findAll(n => n.classList.contains("pg-c")).map(n => n.text);
  assert(cells.includes("100") && cells.includes("102") && cells.includes("4"),
    "every set of that session is listed, not just the matching one");
  assert(/Prescribed then: 3 × 5 · 100/.test(body.text),
    "the prescription is the one that week carried, not today's");
  is(body.findAll(n => /^(INPUT|TEXTAREA|SELECT)$/.test(n.tagName)).length, 0,
    "the popup is read-only — nothing in it can be typed into");
  assert(body.findAll(n => n.classList.contains("pg-h")).some(n => /Knee|Pain/.test(n.text)),
    "a tracked pain field gets a column");
  assert(!!sheetButton(/^Close$/), "and it has a Close button within thumb reach");
  sheetButton(/^Close$/).onclick();
  app.SETTINGS.painPerExercise = false; app.renderMain && app.renderMain();
  lt().onclick();
  assert(!stubFor("#sheetBody").findAll(n => n.classList.contains("pg-h")).some(n => /Knee|Pain/.test(n.text)),
    "a field that is switched off renders nowhere — not even as a column");
  app.sheetClose(); app.SETTINGS.painPerExercise = true;

  /* ---- the interval timer ---- */
  const P = (reps, rest, name) => app.parseInterval({ reps, rest, name: name || "X" });
  is(P("2", "EMOM / 90 sec"), { kind: "emom", phases: [{ label: "Go", sec: 90, work: true }] },
    "an EMOM period is read from the rest column");
  is(P("2", "-", "Push jerk (EMOM every 90s)").phases[0].sec, 90, "…or from the name");
  is(P("45 sec hard / 75 sec easy", "Included").phases.map(p => [p.label, p.sec, p.work]),
    [["Hard", 45, true], ["Easy", 75, false]], "a work/rest pair is read from reps, with its own words");
  is(P("2 min hard / 1 min easy", "1 min easy between").phases.map(p => p.sec), [120, 60],
    "minutes too");
  is([P("20-30 sec / direction", "30-45 sec"), P("6/side", "60-90 sec"), P("5", "2 min"),
      P("5 TnG power cleans + 15/12 cal bike", "~90 sec between rounds"), P("45 sec", "45-60 sec")],
    [null, null, null, null, null], "anything that is not a stated interval gets no timer, not a guess");
  ["program.sample.json", "program.v2.sample.json"].forEach(f => {
    const rows = JSON.parse(fs.readFileSync(path.join(ROOT, "samples", f), "utf8")).exercises;
    is(rows.filter(r => app.parseInterval(r)).map(r => r.name).filter((n, i, a) => a.indexOf(n) === i).sort(),
      ["Air bike intervals", "Hang power clean (EMOM every 90s)"], `${f}: exactly the interval rows get a timer`);
  });
  const emom = app.intervalSpec({ sets: "3", reps: "2", rest: "EMOM / 90 sec" }, {});
  is([emom.rounds, emom.total, emom.title], [3, 270, "EMOM 3 × 1:30"], "rounds come from the set plan");
  is(app.intervalSpec({ sets: "3", reps: "2", rest: "EMOM / 90 sec" }, { setTarget: 5 }).rounds, 5,
    "…as the athlete adjusted it, not only as prescribed");
  const at = n => { const a = app.intervalAt(emom, n); return [a.state, a.round, a.left]; };
  is([at(0), at(9), at(10), at(99), at(100), at(279), at(280)],
    [["lead", 1, 10], ["lead", 1, 1], ["run", 1, 90], ["run", 1, 1], ["run", 2, 90], ["run", 3, 1], ["done", 3, 0]],
    "a lead-in to get set, then each round counts down its period, then done");
  const hiit = app.intervalSpec({ sets: "2", reps: "45 sec hard / 75 sec easy" }, {});
  is([app.intervalAt(hiit, 54).label, app.intervalAt(hiit, 55).label, app.intervalAt(hiit, 55).left,
      app.intervalAt(hiit, 130).round], ["Hard", "Easy", 75, 2], "work and rest alternate inside a round");

  /* In the logger: it takes the rest clock's place, and starting it is one tap. */
  const iday = "Day 1 (Mon) - EMOM";
  store.clear(); app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  app.loadProgram({ meta: { schema: "tp-program-2", block: "Intervals", athlete: "Sample",
    athleteId: "sample", weeks: 1, days: [iday] },
    exercises: [{ id: "w1d1e1", week: 1, day: iday, name: "Hang power clean (EMOM every 90s)",
      sets: "7", reps: "2", load: "60", rpe: "", tempo: "", rest: "EMOM / 90 sec",
      logHint: "", focus: "", progression: "" }] });
  app.openDate("2026-06-01"); app.applyClaim(1, iday);
  const locks = { req: 0, rel: 0 };
  app.navigator.wakeLock = { request: () => { locks.req++;
    return { then: ok => ok({ release(){ locks.rel++; }, addEventListener(){} }) }; } };
  const timer = () => logCardNode().findAll(n => n.classList.contains("itimer"))[0];
  assert(!!timer(), "an interval exercise shows a timer on the rail");
  is(logCardNode().findAll(n => n.classList.contains("restclock") && !n.classList.contains("itimer")).length, 0,
    "…instead of the rest clock, which means nothing inside an EMOM");
  assert(/start EMOM 7 × 1:30/.test(timer().text), "idle, it says what it will run");
  is(locks.req, 0, "and an idle timer never holds the screen");
  timer().onclick();
  const ent = () => app.getSession().entries.w1d1e1;
  assert(/^\d{4}-/.test(ent().timer.startedAt), "one tap starts it — the only state is when");
  assert(/get set/.test(timer().text), "it opens with a lead-in to get set");
  is(locks.req, 1, "a running timer holds the screen awake");
  is(ent().sets.length, 0, "and it never logs a round by itself");
  const exported = JSON.stringify(app.buildSessionExport());
  assert(!/timer|startedAt/.test(exported), "the timer never reaches an export");
  /* Restart and Stop live behind a tap on the running timer. */
  const s0 = app.getSession(); s0.entries.w1d1e1.timer.startedAt = new Date(Date.now() - 200000).toISOString();
  app.saveSession(s0); app.renderMain();
  assert(/round 3\/7 · Go/.test(timer().text), "derived from the start time: 200 s in is round 3");
  timer().onclick();
  assert(!!sheetButton(/^Restart$/) && !!sheetButton(/^Stop timer$/),
    "tapping a running timer offers Restart and Stop — there is no pause");
  const startedBefore = ent().timer.startedAt;
  sheetButton(/^Restart$/).onclick();
  assert(ent().timer.startedAt > startedBefore, "Restart starts it fresh");
  timer().onclick(); sheetButton(/^Stop timer$/).onclick();
  is(ent().timer, null, "Stop clears it");
  assert(locks.rel >= 1, "and lets the screen sleep again");
  /* A request still in flight when the timer stops must not leave the screen held. */
  let resolveLock = null; const late = { released: 0 };
  app.navigator.wakeLock = { request: () => ({ then: ok => { resolveLock = ok; } }) };
  app.holdScreen(true); app.holdScreen(false);
  resolveLock({ release(){ late.released++; }, addEventListener(){} });
  is(late.released, 1, "a lock that resolves after Stop is released at once, not kept");
  app.holdScreen(false);
  delete app.navigator.wakeLock;

  /* ---- a typed-but-unlogged set waits for a tap, wherever the athlete goes ---- */
  /* Two exercises, so Next has somewhere to go. */
  const twoDay = "Day 1 (Mon) - Two lifts";
  const twoProgram = { meta: { schema: "tp-program-2", block: "Flush", athlete: "Sample",
    athleteId: "sample", weeks: 2, days: [twoDay] },
    exercises: [1, 2].flatMap(w => ["Back squat", "Strict press"].map((name, i) => ({
      id: `w${w}d1e${i + 1}`, week: w, day: twoDay, name, sets: "4", reps: "5",
      load: "100", rpe: "RPE 7", tempo: "", rest: "2 min", logHint: "", focus: "",
      progression: "" }))) };
  const paths = {};
  const setup = () => {
    store.clear(); app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
    app.loadProgram(twoProgram);
    app.openDate("2026-07-06"); app.applyClaim(1, twoDay);
    const k = logCardNode(); const i = setInputs(k);
    type(i[0], "123"); type(i[1], "7");
    return k;
  };
  const loads = () => [app.buildSessionExport().entries[0].sets.map(r => r.load),
    app.getSession().entries[app.dayExercises()[0].id].draft.load];
  setup(); endExercise(exCards()[0]);
  paths.finish = loads();
  setup(); app.stepFocus(1);
  paths.next = loads();
  setup(); app.openDate("2026-07-07");
  app.openDate("2026-07-06"); app.applyClaim(1, twoDay);
  paths.dateChange = loads();
  setup(); app.applyClaim(2, twoDay); app.applyClaim(1, twoDay);
  paths.weekChange = loads();
  setup(); app.setView("list");
  paths.viewChange = loads();
  const kept = [[], "123"];
  is(paths, { finish: [["123"], "123"], next: kept, dateChange: kept, weekChange: kept, viewChange: kept },
    "End logs a typed set; Next, a date change, a week change and a view change keep it typed and unlogged");
}

console.log("\nall five kinds of circuit are still read");
{
  const kinds = {
    rounds: app.circuitOf({ sets: "4 rounds" }),
    amrap: app.circuitOf({ sets: "12 min AMRAP" }),
    emom: app.circuitOf({ sets: "10 min EMOM" }),
    fortime: app.circuitOf({ sets: "For time" }),
    ladder: app.circuitOf({ sets: "21-15-9" })
  };
  is(Object.keys(kinds).filter(k => kinds[k] && kinds[k].kind).length, 5,
    "all five circuit kinds are still recognised");
  is(kinds.rounds.kind, "rounds", "…rounds");
  is(kinds.amrap.kind, "amrap", "…AMRAP");
  is(kinds.emom.kind, "emom", "…EMOM");
  is(kinds.fortime.kind, "fortime", "…for time");
  const roundsForTime = app.circuitOf({ sets: "3 rounds for time" });
  is([roundsForTime.kind, roundsForTime.defaultMode, roundsForTime.target],
    ["rounds", "quick", 3], "…and rounds-for-time is rounds, tapped off");
  is(kinds.ladder.kind, "ladder", "…and a ladder");

  loadSynthetic([{ name: "MetCon", sets: "4 rounds",
    reps: "5 TnG power cleans + 15/12 cal bike", logHint: "Round splits" }]);
  assert(!logCardNode().findAll(n => n.classList.contains("setgrid")).length,
    "a round asks for none of a strength set's fields");
  buttonOf(logCardNode(), /^Round 1 of 4 done/).onclick();
  /* The rest clock is just as useful between rounds as between sets. */
  assert(!!exCards()[0].findAll(n => n.classList.contains("restclock"))[0],
    "a circuit still has the rest clock");
  assert(/^\d{4}/.test(app.getSession().lastSetAt), "which a completed round stamps");
}

console.log("\ntwo settings scopes: what follows the account, and what stays on the phone");
{
  /* Which optional fields you track and what you call them are about WHO YOU ARE, so
     they follow the account. Appearance is about WHERE YOU ARE STANDING, so it does not.
     Getting a key into the wrong scope is the quiet failure this guards. */
  is(app.ACCOUNT_KEYS.slice().sort(),
    ["bodyweight", "hrvNote", "painLabel", "painOnWaking", "painPerExercise", "plateConfig", "sleep"],
    "the tracked fields, the pain label and the plate calculator's equipment follow the account");
  is(app.DEVICE_KEYS.slice().sort(), ["accent", "mode", "palette", "restCue", "sv"],
    "appearance, which view the app opens on, and whether the rest clock beeps stay on the device");
  app.DEVICE_KEYS.forEach(key =>
    assert(!app.accountScoped(key), `${key} is device-scoped`));
  app.ACCOUNT_KEYS.forEach(key =>
    assert(app.accountScoped(key), `${key} is account-scoped`));

  store.clear();
  app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  app.ACCOUNT_SETTINGS = { values: {}, at: {} };

  /* A device write goes to the device record only, with no timestamp — there is nothing
     to resolve, because it never leaves this phone. */
  app.setSetting("palette", "b");
  is(JSON.parse(store.get("tp_settings_v1")).palette, "b", "a device setting is stored locally");
  assert(!("palette" in JSON.parse(store.get("tp_account_settings_v1") || '{"values":{}}').values),
    "and never reaches the account record");

  /* An account write is stamped, because the conflict rule is per-field last-write-wins. */
  app.setSetting("painOnWaking", false);
  const account = JSON.parse(store.get("tp_account_settings_v1"));
  is(account.values.painOnWaking, false, "an account setting is stored in the account record");
  assert(/^\d{4}-\d{2}-\d{2}T/.test(account.at.painOnWaking),
    "with the timestamp last-write-wins needs");
  assert(!("painOnWaking" in JSON.parse(store.get("tp_settings_v1"))),
    "and is stripped from the device record, so a stale copy cannot confuse a reader");

  /* A reload rebuilds the one read model from both halves. */
  app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  app.loadSettings();
  is(app.SETTINGS.palette, "b", "a reload restores the device half");
  is(app.SETTINGS.painOnWaking, false, "…and the account half");
  is(app.SETTINGS.readiness, true, "with defaults for anything never set");

  /* An install that predates the split has its tracked fields in the DEVICE record.
     They move across with the athlete's real values rather than reverting to defaults. */
  store.clear();
  store.set("tp_settings_v1", JSON.stringify({ palette: "b", mode: "light", view: "focus",
    sv: 1, painOnWaking: false, painLabel: "Achilles", sleep: false }));
  app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  app.ACCOUNT_SETTINGS = { values: {}, at: {} };
  app.loadSettings();
  is([app.SETTINGS.painOnWaking, app.SETTINGS.painLabel, app.SETTINGS.sleep],
    [false, "Achilles", false], "an older install keeps its tracked-field choices");
  const moved = JSON.parse(store.get("tp_account_settings_v1"));
  is(moved.values.painLabel, "Achilles", "…by being moved into the account record");
  assert(/^\d{4}-\d{2}-\d{2}T/.test(moved.at.painLabel),
    "and stamped, because a migration is a write like any other");
  is([app.SETTINGS.palette, app.SETTINGS.mode], ["b", "light"],
    "while appearance stays exactly where it was");

  /* A merged record arriving from another device is adopted, not ignored. */
  app.adoptAccountSettings({ values: { painOnWaking: true, painLabel: "Knee" },
    at: { painOnWaking: "2030-01-01T00:00:00.000Z", painLabel: "2030-01-01T00:00:00.000Z" } });
  is([app.SETTINGS.painOnWaking, app.SETTINGS.painLabel], [true, "Knee"],
    "a record from another device reaches the read model");
  is(app.SETTINGS.palette, "b", "without disturbing this device's appearance");
  /* A field the incoming record does not mention falls back to its default rather than
     keeping a stale value from the record it replaced. */
  app.adoptAccountSettings({ values: {}, at: {} });
  is(app.SETTINGS.painLabel, app.SET_DEFAULTS.painLabel,
    "and a field the account has never set reads as its default");

  store.clear(); app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  app.ACCOUNT_SETTINGS = { values: {}, at: {} };
}

console.log("\nthe plate calculator");
{
  /* Pure arithmetic first: largest plate first, and a shortfall is shown rather than
     rounded away or fabricated as a plate that isn't there. */
  const olympic = [25, 20, 15, 10, 5, 2.5, 1.25];
  is(app.greedyPlateBreakdown(40, olympic), { used: [25, 15], shortfall: 0 },
    "40kg a side comes off two plates exactly");
  const short = app.greedyPlateBreakdown(41, olympic);
  is(short.used, [25, 15], "the greedy pass still prefers the largest plates it can use");
  is(short.shortfall, 1,
    "and the 1kg that can't be made from 1.25kg-and-up plates is shown, not rounded away");
  is(app.greedyPlateBreakdown(0, olympic), { used: [], shortfall: 0 }, "zero a side needs no plates");

  /* The Plates button: on every exercise, whatever it is and whatever has been typed. */
  const plates = c => c.findAll(n => n.tagName === "BUTTON" && n.text === "Plates");
  const weightBox = () => stubFor("#sheetBody").findAll(n => n.tagName === "INPUT")[0];
  const sheetSays = () => stubFor("#sheetBody").text;
  const chipsShown = () => stubFor("#sheetBody").findAll(n => n.classList.contains("platechip")).map(n => n.text);
  const bars = () => stubFor("#sheetBody").findAll(n => n.tagName === "BUTTON" && /bar$/.test(n.text));
  const pressed = () => bars().filter(b => b.getAttribute("aria-pressed") === "true").map(b => b.text);
  const openPlates = c => { const b = plates(c)[0]; assert(!!b, "a Plates button is there to tap"); if(b) b.onclick(); return !!b; };
  /* Everything a sheet could disturb: what is stored, and what is in memory. */
  const logState = () => JSON.stringify([[...store.entries()], app.getSession(), app.STATE]);

  for(const fixture of ["program.v2.sample.json", "program.sample.json"]){
    loadFixture(fixture); app.VIEW = "focus";
    app.dayExercises().forEach((ex, i) => {
      app.STATE.focus = i; app.STATE.setEdit = null;
      const found = plates(logCardNode());
      is([found.length, found[0] && !!found[0].hidden, found[0] && !!found[0].disabled], [1, false, false],
        `${fixture}: one Plates button on "${ex.name}" with nothing typed`);
    });
  }

  loadFixture("program.v2.sample.json");
  app.STATE.week = 1; app.STATE.focus = 0; app.STATE.setEdit = null;
  let C = logCardNode();
  const plateBtn = plates(C)[0], loadInp = setInputs(C)[0], repsInp = setInputs(C)[1];
  type(loadInp, "heavy");
  assert(plates(C)[0] === plateBtn && !plateBtn.hidden, "typing words leaves the same button in place");

  /* From empty, and from words: a blank box that works by itself. */
  openPlates(C);
  is(stubFor("#sheetTitle").text, "Plates", "tapping it opens the Plates sheet");
  is(weightBox().value, "", "a load that is not a number starts the box empty");
  assert(/Type a weight/.test(sheetSays()), "and the sheet asks for a weight");
  assert(/never changes your log/.test(sheetSays()), "and says it never changes the log");
  type(weightBox(), "100");
  is(chipsShown(), ["25kg", "15kg"], "a weight typed in the sheet is worked out as it is typed");
  assert(/40kg each side/.test(sheetSays()), "with the weight that goes on each side");
  type(weightBox(), "62,5");
  assert(/62\.5kg on a 20kg bar/.test(sheetSays()) && /21\.25kg each side/.test(sheetSays()),
    "a comma is a decimal in the sheet too");
  type(weightBox(), "lots");
  assert(/Type a weight/.test(sheetSays()) && !chipsShown().length, "nonsense asks again and shows no plates");
  type(weightBox(), "15");
  assert(/Lighter than the 20kg bar/.test(sheetSays()) && !chipsShown().length, "a weight under the bar says so");
  type(weightBox(), "20");
  is(chipsShown(), ["Bar only"], "the bar's own weight needs no plates");
  type(weightBox(), "102");
  is(chipsShown(), ["25kg", "15kg"], "a weight the plates cannot make shows the nearest below");
  assert(/2kg can’t be made up/.test(sheetSays()), "and the whole difference, both sides together");
  type(weightBox(), "99999999");
  assert(/too heavy/i.test(sheetSays()) && !chipsShown().length,
    "a slipped thumb is not turned into thousands of plates");
  app.sheetClose();

  /* The two buttons beside the box, for a thumb that does not want the keyboard. */
  type(loadInp, "");
  openPlates(C);
  const up = () => sheetButton(/^\+$/), down = () => sheetButton(/^−$/);
  up().onclick();
  is(weightBox().value, "20", "from empty, plus starts at the bar");
  up().onclick(); is(weightBox().value, "22.5", "then goes up by the smallest usual pair");
  is(chipsShown(), ["1.25kg"], "and the plates follow");
  type(weightBox(), "1,5"); down().onclick();
  is(weightBox().value, "0", "and minus never goes below nothing");
  app.sheetClose();

  /* The bar: the athlete's own first, the two common ones beside it, for this sheet only. */
  openPlates(C);
  is([bars().map(b => b.text), pressed()], [["20kg bar", "15kg bar"], ["20kg bar"]], "it starts on the athlete's own bar");
  type(weightBox(), "60");
  bars().find(b => /^15/.test(b.text)).onclick();
  is(pressed(), ["15kg bar"], "another bar is one tap");
  assert(/60kg on a 15kg bar/.test(sheetSays()) && /22\.5kg each side/.test(sheetSays()), "and the sum follows it");
  is(app.plateConfigOf().barKg, 20, "which leaves the saved bar alone");
  assert(!store.has("tp_account_settings_v1"), "and writes no setting at all");
  app.sheetClose(); openPlates(C);
  is(pressed(), ["20kg bar"], "so the next time it is the athlete's own bar again");
  app.sheetClose();
  app.setSetting("plateConfig", { barKg: 7.5, plates: [10, 5] });
  openPlates(C);
  is([bars().map(b => b.text), pressed()], [["20kg bar", "15kg bar", "7.5kg bar"], ["7.5kg bar"]],
    "a saved bar of another weight is offered, and is the one it starts on");
  type(weightBox(), "37,5"); is(chipsShown(), ["10kg", "5kg"], "with the plates the athlete owns");
  app.sheetClose();
  app.setSetting("plateConfig", { barKg: 20, plates: olympic });

  /* It never writes. A copied draft is the case that would hurt: one that starts counting
     as typed is a set that never happened. */
  type(loadInp, "62,5"); type(repsInp, "5");
  buttonOf(C, /Log set|Log final set/).onclick();
  app.STATE.focus = 1; app.STATE.setEdit = null; C = logCardNode();
  type(setInputs(C)[0], "80"); type(setInputs(C)[1], "45");
  buttonOf(C, /Log set 1/).onclick();
  const useSheet = () => {
    type(weightBox(), "140"); up().onclick(); down().onclick();
    bars().find(b => /^15/.test(b.text)).onclick(); app.sheetClose();
  };
  const copied = logState();
  is(app.draftDirty(app.getSession().entries.w1d1e2), false, "a copied draft is not typed");
  openPlates(C); is(weightBox().value, "80", "the sheet starts from the load on screen");
  useSheet();
  is(logState(), copied, "using it writes nothing: no load, no draft, no autosave, no place moved");
  /* The card holds its own copy of the entry, so save from the card before looking. */
  const draftOf = () => JSON.stringify(app.getSession().entries.w1d1e2.draft), draftWas = draftOf();
  buttonOf(C, /^Adjust sets$/).onclick(); up().onclick(); app.sheetClose();
  is([draftOf(), app.draftDirty(app.getSession().entries.w1d1e2)], [draftWas, false],
    "and at the next save the copied draft still is not typed");

  /* Typed and unlogged, then closed: the same set, the same fields, the same text. */
  const typedLoad = setInputs(C)[0], typedReps = setInputs(C)[1];
  type(typedLoad, "82,5"); type(typedReps, "40");
  const typed = logState(), label = setLabel(C);
  openPlates(C); is(weightBox().value, "82.5", "a comma load is carried in");
  useSheet();
  is(logState(), typed, "closing it leaves a typed set exactly as it was");
  app.openPlateSheet(app.dayExercises()[1], "135 lb"); is(weightBox().value, "", "pounds are never shown as kilos"); app.sheetClose();
  is([setLabel(C), setInputs(C)[0] === typedLoad, typedLoad.value, typedReps.value], [label, true, "82,5", "40"],
    "on the same set, in the same fields, with the same text");

  /* Editing a logged set: the box starts from what is being edited, and the edit is kept. */
  chipsOf(C)[0].onclick();
  type(setInputs(C)[0], "85");
  const editing = logState();
  openPlates(C); is(weightBox().value, "85", "an open edit is the current load");
  useSheet();
  is([logState(), app.STATE.setEdit], [editing, 0], "and is still open and unsaved afterwards");
  buttonOf(C, /^Cancel$/).onclick();

  /* Finished: no fields on screen, so it starts from what was logged. */
  app.STATE.focus = 0; app.STATE.setEdit = null; C = logCardNode();
  assert(!!buttonOf(C, /^Next: /), "the first exercise is finished");
  openPlates(C); is(weightBox().value, "62.5", "a finished exercise starts from the load it was logged at");
  useSheet();
  assert(app.getSession().entries.w1d1e1.done, "and stays finished");
  chipsOf(C)[0].onclick(); C = logCardNode(); type(setInputs(C)[0], "65");
  openPlates(C); is(weightBox().value, "65", "a set opened to correct it starts from the correction");
  app.sheetClose(); buttonOf(C, /^Cancel$/).onclick();

  /* Conditioning, in every way it can be logged. */
  loadSynthetic([{ name: "Rounds", sets: "4 rounds", reps: "5 cleans + 15 cal bike", load: "60 kg" },
    { name: "For time", sets: "For time", reps: "21-15-9 thrusters" },
    { name: "AMRAP", sets: "12 min AMRAP", reps: "5 cleans" },
    { name: "EMOM", sets: "10 min EMOM", reps: "3 snatches" },
    { name: "Ladder", sets: "21-15-9", reps: "Deadlift" }]);
  app.VIEW = "focus";
  app.dayExercises().forEach((ex, i) => {
    app.STATE.focus = i; app.STATE.setEdit = null; C = logCardNode();
    is(plates(C).length, 1, `${ex.name}: a Plates button with no load typed`);
    if(!openPlates(C)) return;
    is(weightBox().value, "", `${ex.name}: which opens empty`);
    app.sheetClose();
    if(i === 0){ buttonOf(C, /^Round 1 of 4/).onclick(); buttonOf(C, /Round done/).onclick(); }
    else buttonOf(C, /load or note/).onclick();
    const loadField = C.findAll(n => n.tagName === "INPUT")
      .find(n => n.getAttribute("aria-label") === "Load, if changed");
    type(loadField, "52,5");
    const before = logState();
    openPlates(C); is(weightBox().value, "52.5", `${ex.name}: starts from the changed load`);
    useSheet();
    is([logState(), loadField.value], [before, "52,5"], `${ex.name}: and writes nothing back`);
  });

  loadFixture("program.v2.sample.json");

  /* The setting itself: account-scoped, like painLabel, and never exported. */
  assert(app.accountScoped("plateConfig"), "plateConfig follows the account, like painLabel");
  app.setSetting("plateConfig", { barKg: 15, plates: [20, 10, 1] });
  is(JSON.parse(store.get("tp_account_settings_v1")).values.plateConfig, { barKg: 15, plates: [20, 10, 1] },
    "a changed bar/plates set is stored in the account record");
  is(app.SETTINGS.plateConfig, { barKg: 15, plates: [20, 10, 1] }, "and reflected in the read model");
  const out = app.buildSessionExport();
  assert(!("plateConfig" in out.tracking), "the equipment never reaches the session export");
  assert(!out.entries.some(x => "plateConfig" in x || "setTarget" in x),
    "nor does it ride along on any logged entry");

  /* The Account sub-screen: edit the bar weight, add a plate, remove one. */
  const body = new El("div");
  app.renderPlates(body);
  const barInput = body.findAll(n => n.getAttribute && n.getAttribute("aria-label") === "Bar weight, kg")[0];
  is(barInput.value, "15", "shows the current bar weight");
  type(barInput, "20");
  is(app.SETTINGS.plateConfig.barKg, 20, "editing the bar weight updates the setting");
  const addInput = body.findAll(n => n.getAttribute && n.getAttribute("aria-label") === "Add a plate weight, kg")[0];
  addInput.value = "1.25";
  buttonOf(body, /Add plate/).onclick();
  assert(app.SETTINGS.plateConfig.plates.includes(1.25), "adding a plate weight stores it");
  const findChip = w => body.findAll(n => n.classList.contains("platechip"))
    .find(n => n.getAttribute("aria-label") === `Remove ${w}kg plate`);
  assert(!!findChip(1.25), "the added plate shows as a removable chip");
  findChip(1.25).onclick();
  assert(!app.SETTINGS.plateConfig.plates.includes(1.25), "tapping a plate removes it");
  addInput.value = "1,25";
  buttonOf(body, /Add plate/).onclick();
  assert(app.SETTINGS.plateConfig.plates.includes(1.25), "a plate typed with a comma is the same plate");
  type(barInput, "7,5");
  is(app.SETTINGS.plateConfig.barKg, 7.5, "and so is a bar weight");

  store.clear(); app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  app.ACCOUNT_SETTINGS = { values: {}, at: {} };
}

console.log("\nhealth fields need consent; readiness never does");
{
  const C = sandbox.TPConsent;
  const today = app.todayISO();
  const day = `Day 1 (${app.weekdayShort(app.weekdayOf(today))}) - Consent day`;
  store.clear(); app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  app.ACCOUNT_SETTINGS = { values: { sleep: false }, at: { sleep: "2026-10-01T06:00:00.000Z" } };
  app.loadProgram({ meta: { schema: "tp-program-2", block: "Consent", athlete: "Sample",
    athleteId: "sample", weeks: 1, days: [day] },
    exercises: [{ id: "w1d1e1", week: 1, day, name: "Back squat", sets: "2", reps: "5",
      load: "100", rpe: "RPE 7", tempo: "", rest: "2 min", logHint: "Top load",
      focus: "", progression: "" }] });
  app.applyClaim(1, day);
  const health = ["painPerExercise", "painOnWaking", "sleep", "bodyweight", "hrvNote"];
  const logged = app.getSession(); logged.session.amPainOnWaking = "3"; app.saveSession(logged);
  app.setView("list");

  C.decision = null;
  app.applyAccountSettings();
  is(health.map(k => app.SETTINGS[k]), [false, false, false, false, false],
    "with no decision, every health field is off");
  is(app.SETTINGS.readiness, true, "readiness is still tracked");
  const ci = checkinCard();
  is(labelsIn(ci).some(l => /pain|sleep|bodyweight|hrv/i.test(l)), false,
    "and the check-in shows no health input");
  assert(labelsIn(ci).some(l => /readiness/i.test(l)), "but keeps readiness");
  is(exCards()[0].findAll(n => n.tagName === "INPUT" && n.getAttribute("placeholder") === "0").length, 0,
    "and no exercise asks for pain");
  const tracking = app.buildSessionPayload(app.getSession(), app.dateProgram()).tracking;
  is([tracking.painPerExercise, tracking.sleep, tracking.readiness], [false, false, true],
    "an export says the health fields were not tracked, so silence is not read as a clean week");
  is(app.ACCOUNT_SETTINGS.values.painPerExercise, undefined,
    "and the athlete's own switches are never rewritten by it");

  /* Signed out, nothing leaves the phone and nobody is asked. */
  const access = sandbox.TPAuth.canAccessCached;
  sandbox.TPAuth.canAccessCached = () => false;
  app.applyAccountSettings();
  is(app.SETTINGS.painPerExercise, true, "a signed-out install keeps its health fields");
  sandbox.TPAuth.canAccessCached = access;

  /* The prompt: once, never over the date view, and only once the store has answered. */
  stubFor("#sheetWrap").classList.remove("in"); stubFor("#sheetTitle").textContent = "";
  app.CONSENT_ASKED = false; C.status = "loading"; app.APP.route = "home";
  app.maybeAskConsent();
  is(stubFor("#sheetTitle").text, "", "it waits for the account, so a second phone does not ask again");
  C.status = "ready"; app.APP.route = "date";
  app.maybeAskConsent();
  is(stubFor("#sheetTitle").text, "", "it never opens over the date view");
  app.APP.route = "home";
  app.maybeAskConsent();
  is(stubFor("#sheetTitle").text, "Your health data", "on the hub, it asks");
  assert(stubFor("#sheetBody").findAll(n => n.tagName === "A")
    .some(a => a.href === "./privacy.html"), "linking the privacy notice");
  assert(/reasons for stopping a programme or missing sessions/.test(stubFor("#sheetCopy").text), "and naming the reasons it covers");

  sheetButton(/Not now/).onclick();
  is(C.decided.slice(-1)[0], "declined", "Not now is recorded as a decision");
  stubFor("#sheetTitle").textContent = ""; app.CONSENT_ASKED = false;
  app.maybeAskConsent();
  is(stubFor("#sheetTitle").text, "", "so it does not come back");
  is(app.SETTINGS.sleep, false, "and the health fields stay off");

  /* Account: the switches keep the athlete's choice, read-only, until consent. */
  app.APP.route = "account";
  const fields = new El("div");
  app.renderFields(fields);
  const sw = name => fields.findAll(n => n.getAttribute && n.getAttribute("aria-label") === name)[0];
  assert(!sw("Readiness"), "readiness has no switch");
  is([sw("Sleep score").disabled, sw("Sleep score").getAttribute("aria-checked")], [true, "false"],
    "a health switch is locked and shows the athlete's own choice");
  is(sw("Bodyweight").getAttribute("aria-checked"), "true", "including the ones they left on");

  const panel = new El("div");
  app.renderConsent(panel);
  assert(/Not consented/.test(panel.text), "Account says consent is not given");
  buttonOf(panel, /Give consent/).onclick();
  sheetButton(/I consent/).onclick();
  is(C.decided.slice(-1)[0], "given", "giving consent from Account is recorded");
  is(health.map(k => app.SETTINGS[k]), [true, true, false, true, true],
    "and brings back exactly the fields the athlete had on");

  app.renderConsent(panel);
  assert(/Consented /.test(panel.text), "Account says when consent was given");
  const confirm = sandbox.window.confirm;
  sandbox.window.confirm = () => false;
  buttonOf(panel, /Withdraw consent/).onclick();
  is(C.decided.slice(-1)[0], "given", "withdrawal asks first, and a cancel changes nothing");
  sandbox.window.confirm = () => true;
  buttonOf(panel, /Withdraw consent/).onclick();
  sandbox.window.confirm = confirm;
  is(C.decided.slice(-1)[0], "withdrawn", "a confirmed withdrawal is recorded");
  is(app.SETTINGS.painPerExercise, false, "and the health fields go off again");
  is(JSON.parse(store.get(app.LS.sess(app.STATE.date, app.STATE.day))).session.amPainOnWaking, "3",
    "while a reading already logged on this device is kept");

  /* One given to version 1 stands. */
  C.decision = { action: "given", version: 1, decidedAt: "2026-10-28T07:00:00.000Z" };
  app.CONSENT_ASKED = false; app.APP.route = "home"; stubFor("#sheetTitle").textContent = "";
  app.maybeAskConsent();
  is([stubFor("#sheetTitle").text, app.reasonAllowed()], ["", true], "consent already given is not asked for again, and covers the reasons");

  /* A consent version bump asks again. */
  C.decision = { action: "given", version: 0, decidedAt: "2026-01-01T00:00:00.000Z" };
  app.applyAccountSettings();
  is(app.SETTINGS.painPerExercise, false, "consent under older terms is not in force");
  app.CONSENT_ASKED = false; app.APP.route = "home"; stubFor("#sheetTitle").textContent = "";
  app.sheetClose(); app.maybeAskConsent();
  is(stubFor("#sheetTitle").text, "Your health data", "and the athlete is asked again");
  app.sheetClose();

  C.decision = { action: "given", version: 1, decidedAt: "2026-10-01T06:00:00.000Z" };
  C.status = "ready"; app.APP.route = "date";
  store.clear(); app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  app.ACCOUNT_SETTINGS = { values: {}, at: {} };
}

console.log("\nnothing renders a tracked field that is switched off");
{
  const today = app.todayISO();
  const wd = app.weekdayOf(today);
  const day = `Day 1 (${app.weekdayShort(wd)}) - Squat day`;
  store.clear(); app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  app.ACCOUNT_SETTINGS = { values: {}, at: {} };
  app.loadProgram({ meta: { schema: "tp-program-2", block: "Fields", athlete: "Sample",
    athleteId: "sample", weeks: 1, days: [day] },
    exercises: [{ id: "w1d1e1", week: 1, day, name: "Back squat", sets: "2", reps: "5",
      load: "100", rpe: "RPE 7", tempo: "", rest: "2 min",
      logHint: "Top load; knee pain during", focus: "", progression: "" }] });
  app.applyClaim(1, day);
  const s = app.getSession();
  s.session.amPainOnWaking = "5";
  app.saveSession(s);

  /* On: the check-in column, the logger's own 0–10 row, the calendar mark and its legend
     entry all exist, and every one of them uses the athlete's word for it. */
  app.setSetting("painLabel", "Achilles");
  /* The check-in only renders on the date view, so ask for it there — logCardNode()
     below switches to the logger. */
  app.setView("list");
  assert(labelsIn(checkinCard()).some(t => /Achilles pain on waking/.test(t)),
    "the check-in uses the athlete's own label");
  actionBtn(logCardNode(), /^Log set/).onclick(); chipsOf(logCardNode())[0].onclick();
  assert(labelsIn(logCardNode()).includes("Achilles"),
    "so does the logger's per-set row");
  assert(/achilles pain/.test(app.statusLine({}, { done: true, painDuring: "2",
    sets: [{ load: "100", reps: "5", rpe: "7", painDuring: "2", note: "" }] })),
    "and the Overview summary line");
  assert(/achilles/i.test(app.calendarLegend().text), "and the calendar legend");
  is(app.calendarPain(today), 5, "with a mark on the date it was read");

  /* Off: no column, no row, no mark, no legend entry — not a greyed one. */
  app.setSetting("painOnWaking", false);
  app.setView("list");
  assert(!labelsIn(checkinCard()).some(t => /on waking/.test(t)),
    "switching it off removes the check-in column entirely");
  is(app.calendarPain(today), 0, "and the calendar mark");
  assert(!/on waking/i.test(app.calendarLegend().text), "and its legend entry");
  is(app.getSession().session.amPainOnWaking, "5",
    "…while the reading already logged is never deleted");

  app.setSetting("painPerExercise", false);
  assert(!labelsIn(logCardNode()).includes("Achilles"),
    "switching off per-exercise pain removes the logger's row");
  const out = app.buildSessionExport();
  is([out.tracking.painOnWaking, out.tracking.painPerExercise], [false, false],
    "and the export says which fields this athlete does not collect");
  is(out.tracking.painLabel, "Achilles", "along with what they call them");

  app.setSetting("painOnWaking", true);
  app.setSetting("painPerExercise", true);
  app.setSetting("painLabel", "Knee");
}

console.log("\na new block: earlier blocks keep their dates and their own programme");
{
  /* Exercise ids are positional, so two blocks both have a "w1d1e1". Read against the
     wrong programme, last block's sets turn up under this block's exercise names. */
  const day = "Day 1 (Mon) - Lower";
  const block = (name, weeks, lift, version) => ({ meta: { schema: "tp-program-2", block: name,
    athlete: "Sample", athleteId: "sample", weeks, version: version || 1, days: [day] },
    exercises: Array.from({ length: weeks }, (_, i) => ({ id: `w${i + 1}d1e1`, week: i + 1, day,
      name: lift, sets: "1", reps: "5", load: "100", rpe: "RPE 7", tempo: "", rest: "",
      logHint: "", focus: "", progression: "" })) });
  const A = block("Strength A", 3, "Back squat"), B = block("Hypertrophy B", 2, "Leg press");
  const thisMonday = app.mondayOf(app.todayISO());
  const startA = app.addDays(thisMonday, -14);   /* this week is A's last */
  store.clear(); ACTIVE_ELEMENT = null; app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  app.loadProgram(A);
  app.setAnchorMonday(startA);
  app.gotoDate(startA, "calendar");
  app.startSession();
  const c = logCardNode();
  type(setInputs(c)[0], "100"); type(setInputs(c)[1], "5");
  actionBtn(c, /^Log set|^Log final/).onclick();
  app.sealSession();
  /* A record from before blocks existed carries no programKey — only the block's name. */
  const legacyDate = app.addDays(startA, 7);
  store.set(`tp_sess_v1::${legacyDate}::${day}`, JSON.stringify({ block: "Strength A",
    athlete: "Sample", week: 2, day, date: legacyDate, status: "sealed", session: {},
    entries: { w2d1e1: { done: true, sets: [{ set: 1, load: "105", reps: "5" }] } } }));

  app.loadProgram(B);
  const archived = JSON.parse(store.get("tp_blocks_v1") || "[]");
  is(archived.map(b => b.program.meta.block), ["Strength A"],
    "importing a different block archives the trained one it replaces");
  is(app.SCHEDULE.anchorMonday, app.addDays(thisMonday, 7),
    "and the new block starts the Monday after the old one ends, not on the import week");
  is(app.scheduleForDate(thisMonday), { week: 3, day },
    "this week is still the old block's last week on the schedule");
  is(app.blocks().map(b => b.program.meta.block), ["Strength A", "Hypertrophy B"],
    "the timeline holds both blocks, oldest first");

  app.gotoDate(startA, "calendar");
  is(app.dayExercises().map(e => e.name), ["Back squat"],
    "an old date shows the exercises it was trained off, not the new block's");
  app.setView("list"); app.renderHeader();
  is(stubFor("#ctxLine").text, "Strength A", "and names its own block in the header");
  const out = app.buildSessionExport();
  is([out.block, out.entries[0].exercise, out.entries[0].sets.length], ["Strength A", "Back squat", 1],
    "and exports against that block");
  is(app.progressWords(app.recordProgress(app.sessionsOn(startA)[0])), "1 of 1 done",
    "the hub and calendar count it against its own programme");
  app.gotoDate(legacyDate, "calendar");
  is([app.STATE.block, app.dayExercises()[0].name], [app.programKeyOf(A), "Back squat"],
    "a session saved before blocks existed is placed by its block name");
  app.gotoDate(app.addDays(thisMonday, 7), "home");
  is([app.STATE.block, app.dayExercises()[0].name], [app.programKeyOf(B), "Leg press"],
    "and a date in the new block reads the new programme");

  /* Starting early: the old block is cut short at the new anchor, its logged dates are not. */
  app.setAnchorMonday(thisMonday);
  is(app.SCHEDULE.anchorMonday, thisMonday, "the new block can start this week instead");
  is(app.blockForDate(thisMonday).program.meta.block, "Hypertrophy B", "which then owns this week");
  is(app.blockForDate(startA).program.meta.block, "Strength A", "while the old block keeps its earlier weeks");
  is(app.setAnchorMonday(startA), "", "two blocks can never start on the same Monday");

  /* Typed under the old block, on a date the new one has since taken over. */
  const early = date => store.set(`tp_early_v1::${date}::${day}::${app.programKeyOf(A)}`, JSON.stringify({ programKey: app.programKeyOf(A),
    week: 2, day, date, session: {}, entries: { w2d1e1: { draft: { load: "90", dirty: true } } } }));
  early(thisMonday); early(app.addDays(startA, 1));
  is(app.dateStateOf(thisMonday).block, app.programKeyOf(B), "text typed under an old block does not take a date from the new one");
  is([app.dateStateOf(app.addDays(startA, 1)).block, app.dateStateOf(app.addDays(startA, 1)).week], [app.programKeyOf(A), 2],
    "…but still opens a date that is the old block's own");

  /* A revision keeps its key: no archive entry, no moved anchor. */
  app.loadProgram(block("Hypertrophy B", 2, "Leg press", 2));
  is([JSON.parse(store.get("tp_blocks_v1")).length, app.SCHEDULE.anchorMonday], [1, thisMonday],
    "a revised version of the same block is not a new block");
  /* An untrained block is simply replaced — a mis-import must not push the next start back. */
  app.loadProgram(block("Wrong file", 2, "Curl"));
  is(JSON.parse(store.get("tp_blocks_v1")).map(b => b.program.meta.block), ["Strength A"],
    "a block nobody trained is replaced, not archived");
  /* Re-activating an archived block brings back its own anchor. */
  app.loadProgram(A);
  is([app.SCHEDULE.anchorMonday, JSON.parse(store.get("tp_blocks_v1")).length], [startA, 0],
    "re-activating an archived block restores its anchor and leaves the archive");

  /* A phone that replaced a block before archiving existed: the library puts it back. */
  store.delete("tp_blocks_v1"); app.invalidateSessionIndex();
  app.loadProgram(B);
  store.delete("tp_blocks_v1"); app.refreshSchedule();
  is(app.blocks().length, 1, "(the old block is lost from the device)");
  sandbox.TPPrograms = sandbox.window.TPPrograms = { resolveSessionProgram: s => s.block === "Strength A" ? { id: "row-a", payload: A } : null,
    getActiveIdentity: () => null };
  is(app.recoverBlocks(), 1, "the library's copy of the old block is recovered");
  is(app.blocks().map(b => [b.program.meta.block, b.sched.anchorMonday])[0], ["Strength A", startA],
    "anchored where its sessions say week 1 began");
  is(app.recoverBlocks(), 0, "and recovering again finds nothing new");
  delete sandbox.TPPrograms; delete sandbox.window.TPPrograms;
}

console.log("\nthe date view: the check-in is one row, and Overview has no bar");
{
  const prog = loadFixture("program.v2.sample.json");
  app.setView("list");
  let ci = checkinCard();
  is(ci.tagName, "DETAILS", "the check-in is a disclosure");
  is(ci.open, false, "closed until tapped, so the exercise list is on screen before Start");
  is(ci.getAttribute("data-filled"), "false", "and its row says it is not filled");
  assert(/Not filled/.test(ci.text), "in words");
  ci.open = true; ci.ontoggle();
  is(checkinCard().open, true, "opened, it stays open through a re-render of the same date");
  const s = app.getSession();
  s.session.readiness = "Green";
  app.saveSession(s);
  is(stubFor("#checkinBox").getAttribute("data-filled"), "true", "a typed value repaints the row as filled");
  app.openDate(app.addDays(app.STATE.date, 7));
  app.applyClaim(1, prog.meta.days[1]);
  is(checkinCard().open, false, "and another date starts closed again");
  is(stubFor("#footerBar").hidden, true, "Overview has no bottom bar");
  app.setView("focus");
  is(stubFor("#footerBar").hidden, false, "Log keeps Prev / Next");
  app.setView("list");
}

console.log("\nAccount is a menu of values, and its sub-screens have a way back");
{
  loadFixture("program.v2.sample.json");
  app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  const opened = [];
  const authUI = sandbox.TPAuthUI.open;
  sandbox.TPAuthUI.open = mode => opened.push(mode);
  const profileUI = sandbox.TPProfileUI;
  sandbox.TPProfileUI = sandbox.window.TPProfileUI = {
    init(){}, render(){}, offDeviceCount: () => 0,
    renderAccount(host){ host.append(textNode("test@example.invalid")); },
    renderAccountData(host){ host.append(textNode("Save a copy of everything")); },
    signOut(){ opened.push("signed-out"); }
  };
  app.showRoute("account");
  const page = stubFor("#pageBody");
  const rows = () => page.findAll(n => n.classList.contains("mrow"));
  const row = label => rows().find(r => r.find(n => n.classList.contains("mrow-l")).text === label);
  const value = label => row(label).find(n => n.classList.contains("mrow-v")).text;
  is(rows().map(r => r.find(n => n.classList.contains("mrow-l")).text),
    ["Health data", "Tracked fields", "Appearance", "Rest clock", "Plate calculator", "Password", "Your data"],
    "one row per setting, in the agreed order");
  is([value("Health data"), value("Tracked fields"), value("Appearance"), value("Rest clock"), value("Plate calculator")],
    ["Consented", "6 on", "Mono · Auto", "Off", "20kg bar · 7 plates"], "each showing its current value");
  assert(!page.findAll(n => n.classList.contains("page-copy") || n.classList.contains("dnote"))
    .some(n => n.text.length > 40), "and no explanation on the menu itself");
  is(stubFor("#pageBack").hidden, true, "the menu has no back arrow — the tab bar is the way back");
  const foot = page.find(n => n.classList.contains("acct-foot"));
  assert(page.children.indexOf(foot) > page.children.indexOf(page.find(n => n.classList.contains("mrows"))) &&
    foot.find(n => n.classList.contains("quietaction")).text === "Sign out",
    "a quiet Sign out and the build sit below the rows");
  buttonOf(page, /^Sign out$/).onclick();
  row("Password").onclick();
  is(opened, ["signed-out", "set-password"], "Password opens the set-password flow, Sign out signs out");

  const subs = { "Health data": "health", "Tracked fields": "fields", "Appearance": "appearance",
    "Rest clock": "rest", "Plate calculator": "plates", "Your data": "data" };
  Object.keys(subs).forEach(label => {
    app.showRoute("account");
    row(label).onclick();
    is([app.APP.route, app.APP.sub], ["account", subs[label]], `${label} opens its sub-screen`);
    is(stubFor("#pageBack").hidden, false, "…with a back arrow");
    const title = stubFor("#pageTitle");
    assert(title.text.startsWith(label), "…titled for itself");
    const info = title.find(n => n.classList.contains("infobtn"));
    info.onclick({ preventDefault(){}, stopPropagation(){} });
    assert(/^(Follows your account|Stays on this phone)/.test(stubFor("#sheetCopy").text),
      "…whose info button says whether it follows the account or stays on this phone");
    app.sheetClose();
  });
  assert(/Save a copy of everything/.test(page.text), "Your data holds the account copy");
  stubFor("#pageBack").onclick();
  is([app.APP.route, app.APP.sub, stubFor("#pageBack").hidden], ["account", null, true],
    "back returns to the menu");
  app.showRoute("account", "fields");
  stubFor("#tabAccount").onclick();
  is(app.APP.sub, null, "and so does the Account tab, from any sub-screen");
  app.showRoute("calendar", "fields");
  is([app.APP.sub, stubFor("#pageBack").hidden], [null, true], "a sub-screen belongs to Account alone");
  app.showRoute("account", "health");
  assert(/Consented /.test(page.text) && buttonOf(page, /Withdraw consent/),
    "the consent screen keeps its full wording and the withdraw action");
  app.showRoute("account", "rest");
  page.findAll(n => n.getAttribute("role") === "switch")[0].onclick();
  app.showRoute("account");
  is(value("Rest clock"), "Beep on", "a changed setting shows on the menu");
  app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus";
  sandbox.TPAuthUI.open = authUI;
  sandbox.TPProfileUI = sandbox.window.TPProfileUI = profileUI;
  app.showRoute("home");
}

console.log("\nthe session reminder is a switch in Account, off until it is tapped");
{
  const P = sandbox.TPPush, page = stubFor("#pageBody");
  const show = (next, sub) => { P.state = { support: "ready", on: false, busy: false, error: null, ...next };
    app.showRoute("account", sub); return page; };
  const row = () => page.findAll(n => n.classList.contains("mrow"))
    .find(r => r.find(n => n.classList.contains("mrow-l")).text === "Session reminder");
  const value = () => row().find(n => n.classList.contains("mrow-v")).text;
  const sw = () => page.findAll(n => n.getAttribute("role") === "switch")[0];
  show({ support: "off" });
  is(row(), undefined, "no row at all while the app has no key to send with");
  show({});
  is(value(), "Off", "off by default");
  row().onclick();
  is([app.APP.sub, sw().getAttribute("aria-checked"), P.tapped], ["reminder", "false", []],
    "opening its screen asks for nothing");
  assert(/two hours/.test(page.text) && /21:00/.test(page.text) && /saved to your account/.test(page.text),
    "which says when it comes and what it depends on");
  sw().onclick();
  is(P.tapped, ["on"], "only the switch turns it on");
  show({ on: true, busy: true }, "reminder");
  is([sw().disabled, sw().getAttribute("aria-checked")], [true, "true"], "it waits while the phone answers");
  show({ on: true }, "reminder"); sw().onclick();
  is(P.tapped, ["on", "off"], "and the same switch turns it off");
  show({ on: true });
  is(value(), "On", "the menu follows");
  show({ error: { message: "You appear to be offline." } }, "reminder");
  assert(/You appear to be offline/.test(page.text), "a failure is said on the screen");
  show({ support: "home-screen" }, "reminder");
  is(sw(), undefined, "an iPhone browser tab gets no switch");
  assert(/Home Screen/.test(page.text) && /Share/.test(page.text), "it is told how to add the app to the Home Screen");
  show({ support: "blocked" }, "reminder");
  is(sw(), undefined, "nor does a phone that blocks notifications");
  assert(/settings/.test(page.text), "which is sent to the phone's settings");
  show({ support: "unsupported" }, "reminder");
  assert(!sw() && /can’t show/.test(page.text), "nor a browser that has none");
  show({ on: true, support: "blocked" }, "reminder");
  P.state = { support: "ready", on: false, busy: false, error: null };
  P.listener(P.state);
  assert(!!sw(), "the screen follows the phone when that changes");

  /* What the store reads to work out the time. */
  loadFixture("program.v2.sample.json");
  const latest = P.options.latestSet;
  is(latest(), null, "no session, nothing to remind about");
  const put = (day, at, status) => store.set(`tp_sess_v1::2026-07-${day}::Day`,
    JSON.stringify({ date: `2026-07-${day}`, day: "Day", status, lastSetAt: at, entries: {} }));
  put("13", "2026-07-13T17:00:00.000Z", "sealed"); put("14", "2026-07-14T17:00:00.000Z", "open"); put("15", "", "open");
  is(latest(), { key: "tp_sess_v1::2026-07-14::Day", lastSetAt: "2026-07-14T17:00:00.000Z", open: true },
    "the session with the latest logged set, wherever its date is");
  put("16", "2026-07-16T17:00:00.000Z", "sealed");
  is(latest().open, false, "a finished one says so");
  store.set("tp_demo_sess_v1::2026-07-17::Day", JSON.stringify({ lastSetAt: "2026-07-17T17:00:00.000Z" }));
  is(latest().key, "tp_sess_v1::2026-07-16::Day", "and the sample never counts");

  /* The time of the last set is not in the file a coach reads. */
  const prog = loadFixture("program.v2.sample.json");
  const s = app.getSession(); app.stampLastSet(s);
  assert(!/lastSet|remind/i.test(JSON.stringify(app.buildSessionPayload(s, prog))), "nothing about it reaches a session file");
  P.state = { support: "off", on: false, busy: false, error: null }; P.tapped = [];
  app.showRoute("home");
}

console.log("\nprogramme updates have a switch of their own in Account");
{
  const P = sandbox.TPPush, page = stubFor("#pageBody"), BASE = { support: "ready", on: false, busy: false, error: null };
  const show = (updates, sub, rest) => { P.state = { ...BASE, updates, ...rest }; app.showRoute("account", sub); return page; };
  const row = label => page.findAll(n => n.classList.contains("mrow"))
    .find(r => r.find(n => n.classList.contains("mrow-l")).text === label);
  const value = label => row(label).find(n => n.classList.contains("mrow-v")).text;
  const sw = () => page.findAll(n => n.getAttribute("role") === "switch")[0];
  const READY = { available: true, on: false }, ON = { available: true, on: true };
  const turn = { on: P.turnOn, off: P.turnOff };
  P.tapped = [];
  P.turnOn = which => { P.tapped.push("on " + which); }; P.turnOff = which => { P.tapped.push("off " + which); };
  show(undefined);
  is([!!row("Session reminder"), row("Programme updates")], [true, undefined], "no row while the account cannot send them");
  show({ available: false, on: false });
  is(row("Programme updates"), undefined, "nor when the account has said so");
  show({ available: false, on: false }, "updates");
  assert(!sw() && /Not available yet/.test(page.text), "and its screen says so plainly");
  show(READY, undefined, { support: "off" });
  is(row("Programme updates"), undefined, "nor while the app has no key");
  show(READY);
  is([value("Programme updates"), value("Session reminder")], ["Off", "Off"], "off by default");
  show(ON);
  is([value("Programme updates"), value("Session reminder")], ["On", "Off"], "on without the reminder");
  show(READY, undefined, { on: true });
  is([value("Programme updates"), value("Session reminder")], ["Off", "On"], "and the other way round");
  show(READY); row("Programme updates").onclick();
  is([app.APP.sub, P.tapped], ["updates", []], "opening its screen asks for nothing");
  is([sw().getAttribute("aria-label"), sw().getAttribute("aria-checked")], ["Programme updates", "false"], "the switch says what it is");
  assert(/ten minutes/.test(page.text) && /until you choose/.test(page.text) && /never says what changed/.test(page.text),
    "the screen says when it comes and that nothing changes by itself");
  sw().onclick(); show(ON, "updates"); sw().onclick();
  show(ON, "reminder"); is(sw().getAttribute("aria-checked"), "false", "the reminder's switch is not the same one"); sw().onclick();
  is(P.tapped, ["on updates", "off updates", "on reminder"], "each switch turns only its own");
  const failed = { error: { which: "updates", message: "You appear to be offline." } };
  show(READY, "updates", failed); assert(/appear to be offline/.test(page.text), "a failure is said on its own screen");
  show(READY, "reminder", failed); assert(!/appear to be offline/.test(page.text), "and not on the other");
  show(READY, "updates", { support: "home-screen" });
  assert(!sw() && /Home Screen/.test(page.text), "an iPhone browser tab is told how to get it");
  P.turnOn = turn.on; P.turnOff = turn.off; P.tapped = [];
  P.state = { support: "off", on: false, busy: false, error: null };
}

console.log("\ntapping the programme notification opens the programme and changes nothing");
{
  const A = sandbox.TPAuth, up = () => stubFor("#sheetWrap").classList.contains("in");
  const dump = () => JSON.stringify([...store.entries()].sort());
  const programs = sandbox.TPPrograms, access = A.canAccessCached;
  let refreshed = 0, activated = 0;
  sandbox.TPPrograms = sandbox.window.TPPrograms = { getState: () => ({ status: "ready", items: [], activeId: "" }),
    refresh(){ refreshed++; }, activate(){ activated++; }, subscribe(){ return () => {}; }, init(){} };
  const prog = loadFixture("program.v2.sample.json");
  app.sheetClose(); app.APP.source = "personal"; store.set("tp_program_v1", JSON.stringify(prog));
  app.showRoute("home"); const before = dump();
  app.openFromNotice();
  is([app.APP.route, app.APP.sub, up(), refreshed], ["programme", null, false, 1], "from another screen it opens at once, and looks for the change");
  is([dump() === before, activated], [true, 0], "with nothing stored or taken");
  app.showRoute("date"); app.openFromNotice();
  is([app.APP.route, up()], ["programme", false], "a date with nothing logged has nothing to keep");

  /* Mid-workout, with a set typed and not logged. */
  const ex = app.dayExercises()[0];
  app.showRoute("date"); app.startSession();
  const s = app.getSession(), e = s.entries[ex.id] = { ...app.blankEntry(), ...(s.entries[ex.id] || {}) };
  e.draft.load = "61.5"; e.draft.dirty = true; e.draft.edited = { load: true }; app.saveSession(s); app.setView("focus");
  const typed = () => app.getSession().entries[ex.id].draft.load;
  const where = () => [app.APP.route, app.VIEW, app.STATE.date, app.STATE.day, app.STATE.week];
  const at = where(), kept = dump();
  app.openFromNotice();
  is([where(), up()], [at, true], "mid-workout the screen stays, and it asks");
  assert(/typed sets included/.test(stubFor("#sheetCopy").text), "saying what happens to what is typed");
  sheetButton(/Stay here/).onclick();
  is([where(), up(), app.APP.notice, dump() === kept, typed()], [at, false, false, true, "61.5"], "staying leaves everything as it was");
  app.openFromNotice(); sheetButton(/See it/).onclick();
  is([app.APP.route, up(), dump() === kept], ["programme", false, true], "going opens the programme and touches no set");
  app.showRoute("date");
  is([typed(), app.getSession().entries[ex.id].sets.length], ["61.5", 0], "and the typed set is there on coming back, still not logged");

  /* A sheet in front is finished with first. */
  app.sheetOpen("How hard was it?", "", null); app.openFromNotice();
  is([stubFor("#sheetTitle").text, app.APP.notice, app.APP.route], ["How hard was it?", true, "date"], "an open sheet is not replaced");
  stubFor("#sheetWrap").classList.remove("in"); app.followNotice();
  is(stubFor("#sheetTitle").text, "Your coach has updated your programme", "the tap is followed once it closes");
  sheetButton(/Stay here/).onclick();

  /* Signed out, then in again. */
  A.canAccessCached = () => false; app.forgetProgram(); app.showRoute("entry"); refreshed = 0;
  app.openFromNotice();
  is([app.APP.route, refreshed, app.APP.notice], ["entry", 0, true], "signed out it waits at sign-in, and asks the account for nothing");
  A.canAccessCached = () => true; app.bootSurface();
  is([app.APP.route, app.APP.notice, refreshed], ["programme", false, 1], "and opens the programme after signing in");
  app.bootSurface();
  is(app.APP.route, "home", "only once");

  store.delete("tp_program_v1"); app.forgetProgram(); app.APP.notice = true; app.bootSurface();
  is(app.APP.route, "programme", "an athlete with no programme on the phone yet still gets to the library");
  store.set("tp_program_v1", JSON.stringify(prog)); app.PROGRAM = { ...prog, meta: { ...prog.meta, block: "The sample" } };
  app.APP.source = "sample"; app.showRoute("account"); app.openFromNotice();
  is([app.APP.route, app.APP.source, app.PROGRAM.meta.block], ["programme", "personal", prog.meta.block], "from the sample it opens their own");

  A.canAccessCached = access; sandbox.TPPrograms = sandbox.window.TPPrograms = programs;
  loadFixture("program.v2.sample.json"); app.showRoute("home");
}

console.log("\nthe Programme tab: Now, Next and Past, from what the phone and the account hold");
{
  /* 2026-07-15 is a Wednesday in week 3 of a programme that starts on 2026-06-29. */
  const realToday = app.todayISO, wed = "2026-07-15";
  const on = iso => { app.todayISO = () => iso; };
  const MON = "Day 1 (Mon) - Lower", WED = "Day 2 (Wed) - Upper", FRI = "Day 3 (Fri) - Engine";
  const program = (name, days, weeks, extra) => ({ meta: { schema: "tp-program-2", block: name,
    athlete: "Sample", athleteId: "sample", weeks, version: 2, days, ...extra },
    exercises: Array.from({ length: weeks }, (_, w) => days.map((day, i) => ({ id: `w${w + 1}d${i + 1}e1`,
      week: w + 1, day, name: `${name} lift ${i + 1}`, sets: "2", reps: "5", load: `${100 + w} kg`, rpe: "RPE 7",
      tempo: "", rest: "", logHint: "", focus: "", progression: "" }))).flat() });
  const page = stubFor("#pageBody"), title = stubFor("#pageTitle"), ui = sandbox.TPProgrammeUI;
  const says = n => n.getAttribute("aria-label") || n.text;
  const cells = () => page.findAll(n => n.classList.contains("pt-day"));
  const cell = (week, re) => cells().find(n => says(n).startsWith(`Week ${week}, `) && re.test(says(n)));
  const state = (week, re) => says(cell(week, re)).split(": ").pop();
  const btn = re => buttonOf(page, re);
  const row = re => page.findAll(n => n.classList.contains("mrow")).find(n => re.test(n.text));
  const pressed = () => page.findAll(n => n.getAttribute("aria-pressed") === "true").map(n => n.text);
  const sessions = () => [...store.entries()].filter(([k]) => /^tp_(sess|early)_v1/.test(k)).sort().join("\n");
  const train = (iso, week, day, finish) => {
    app.gotoDate(iso, "calendar"); app.applyClaim(week, day); app.startSession();
    if(finish == null) return;
    const s = app.getSession(), ex = app.dayExercises()[0], e = app.entryFor(s, ex);
    e.sets.push({ set: 1, load: "100", reps: "5", rpe: "", painDuring: "", note: "" }); app.applyDerivedSummary(e);
    e.done = finish; app.saveSession(s);
    if(finish) app.sealSession();
  };
  const alone = () => ["TPPrograms", "TPSessions"].forEach(k => { delete sandbox[k]; delete sandbox.window[k]; });
  const fresh = (prog, anchor, today = wed) => { alone(); store.clear(); ACTIVE_ELEMENT = null; sandbox.window.scrollY = 0;
    app.SETTINGS = { ...app.SET_DEFAULTS }; app.VIEW = "focus"; app.ACCOUNT_SETTINGS = { values: {}, at: {} };
    app.forgetProgram(); app.APP.source = "personal"; app.PROGRAM = null; app.refreshSchedule(); on(today);
    if(prog) app.loadProgram(prog); if(anchor) app.setAnchorMonday(anchor); app.sheetClose(); };
  const block = () => fresh(program("Strength", [MON, WED, FRI], 12), "2026-06-29");
  const open = (week, re) => { app.openProgrammePage(); cell(week, re).onclick(); };
  /* The account: its programmes, and its sessions as the phone lists them. */
  const account = (rows, active, more) => {
    const held = { rows, active, used: [], removed: [], current: true, note: "", ...more };
    sandbox.TPPrograms = sandbox.window.TPPrograms = { library: () => held.rows, isListed: () => true,
      getActiveIdentity: () => held.active ? { id: held.active } : null,
      getState: () => ({ status: held.status || "ready", activeId: held.active,
        items: held.rows.map(r => ({ id: r.id, title: r.payload.meta.block, current: r.id !== held.active || held.current, changeNote: held.note })) }),
      activate: id => { held.used.push(id); if(held.fails) return { ok: false, error: { message: "Programme unavailable" } };
        held.active = id; held.current = true; app.loadProgram(held.rows.find(r => r.id === id).payload); return { ok: true }; },
      remove: async id => { held.removed.push(id); held.rows = held.rows.filter(r => r.id !== id); return { ok: true }; } };
    return held;
  };
  const inRow = (id, payload, createdAt) => ({ id, payload, createdAt: createdAt || "2026-06-01T00:00:00Z", updatedAt: "2026-06-01T00:00:00Z" });
  const logged = items => { sandbox.TPSessions = sandbox.window.TPSessions = { stage(){}, outline: async () => [],
    getPayload: () => ({ finishedAt: "2026-07-13T09:00:00.000Z", entries: [{ done: true }] }),
    getState: () => ({ status: "ready", items, hasMore: false }) }; };

  /* 1. Now: the programme and its grid. */
  block();
  train("2026-06-29", 1, MON, true); train("2026-07-02", 1, WED, false); train("2026-07-13", 3, MON);
  app.openProgrammePage();
  is([pressed(), title.text], [["Now"], "Programme"], "the tab opens on Now");
  assert(/Strength/.test(page.text) && /Week 3 of 12 · ends Sun 20 Sep/.test(page.text), "which says the programme, the week and the end");
  assert(/1 of 36 sessions/.test(page.text) && !/v2/.test(page.text), "one count of sessions done, and no version number");
  is(cells().length, 36, "every day of every week is in the grid");
  is([state(1, /Lower/), state(1, /Upper/), state(1, /Engine/), state(3, /Lower/)], ["Done", "Part done", "Missed", "Planned"],
    "each says how it went, and one only opened is not called done");
  assert(/Mon 29 Jun/.test(says(cell(1, /Lower/))) && /Wed 1 Jul/.test(says(cell(1, /Upper/))), "on the day it was planned for, wherever it was logged");
  assert(/today/.test(says(cell(3, /Upper/))) && cells().filter(n => /today/.test(says(n))).length === 1, "with today marked");
  assert(!page.findAll(n => n.tagName === "INPUT").length && !/Manage|Import|Library|Block/.test(page.text), "no inputs, and no Manage");
  assert(!btn(/^Remove/) && !btn(/Use on this device/), "nothing is offered that this phone cannot do");

  /* 2. A day opens its session, and reading changes nothing. */
  let was = sessions(), held = JSON.stringify(app.STATE);
  sandbox.window.scrollY = 240; cell(5, /Upper/).onclick();
  is([app.APP.route, app.APP.sub, title.text], ["programme", "session", "Week 5 · Wed"], "tapping a day opens it on its own screen");
  assert(/Strength lift 2/.test(page.text) && /104 kg/.test(page.text), "with that week's exercises as prescribed");
  stubFor("#pageBack").onclick();
  is([app.APP.sub, sandbox.window.scrollY, pressed()], [null, 240, ["Now"]], "back returns to the grid, where it was left");
  cell(1, /Lower/).onclick();
  assert(/100 · 5/.test(page.text), "a logged one shows what was logged");
  is([sessions() === was, JSON.stringify(app.STATE)], [true, held], "and reading writes nothing and moves nothing");
  app.renderProgrammePage();
  is(app.APP.sub, "session", "a refresh leaves it open");

  /* 3. Do this today. */
  open(4, /Engine/);
  btn(/^Do this today$/).onclick();
  is([app.APP.route, app.viewMode(), app.STATE.date, app.STATE.week, app.STATE.day], ["date", "list", wed, 4, FRI], "Do this today opens its list on today's date");
  is(app.sessionsOn(wed).map(r => [r.week, r.day, r.status]), [[4, FRI, "open"]], "and starts it there");
  assert(was.split("\n").every(line => sessions().includes(line)), "leaving every other session alone");
  app.backFromDate();
  is([app.APP.route, app.APP.sub], ["programme", "session"], "back goes to where it was started from");
  assert(btn(/^Resume$/) && !btn(/today$/), "which now offers to carry on, not to start again");
  btn(/^Resume$/).onclick();
  is([app.APP.route, app.viewMode(), app.STATE.day], ["date", "focus", FRI], "and goes back into the same session");

  /* Another day already on today: both are kept. */
  open(3, /Upper/);
  assert(/Today already has/.test(page.text), "it says when today already has another session");
  btn(/^Do this today$/).onclick();
  is(app.sessionsOn(wed).map(r => [r.week, r.day]).sort(), [[3, WED], [4, FRI]], "and starting this one keeps that one");
  open(4, /Engine/); btn(/^Resume$/).onclick();
  is([app.STATE.week, app.STATE.day], [4, FRI], "with two on one date, each opens its own");

  /* The same day of another week is on today: one date holds one of them. */
  block(); train(wed, 2, WED, false); was = sessions();
  open(3, /Upper/); btn(/^Do this today$/).onclick();
  assert(/Today already has/.test(stubFor("#sheetTitle").text), "the same day from another week stops, and says why");
  is([sessions() === was, app.APP.route], [true, "programme"], "with its logged sets left in their own week");
  sheetButton(/^Open today/).onclick();
  is([app.STATE.week, app.STATE.day, sessions() === was], [2, WED, true], "and offers the one that is there");

  /* Already logged on another date: shown, and never started twice without asking. */
  block(); train("2026-07-13", 3, MON, true); was = sessions();
  open(3, /Lower/);
  assert(!btn(/^Do this today$/) && /Finished/.test(page.text), "one already logged shows what is there");
  btn(new RegExp("^Open " + app.fmtDateLong("2026-07-13"))).onclick();
  is([app.STATE.date, app.STATE.day, sessions() === was], ["2026-07-13", MON, true], "and opens it on its own date");
  app.backFromDate(); btn(/^Do it again today$/).onclick();
  is(sessions(), was, "doing it again asks first");
  sheetButton(/^Cancel$/).onclick(); is(sessions(), was, "and can be left");
  btn(/^Do it again today$/).onclick(); sheetButton(/^Start today$/).onclick();
  is([app.sessionsOn(wed).map(r => [r.week, r.day, r.status]), app.sessionsOn("2026-07-13").map(r => r.status)],
    [[[3, MON, "open"]], ["sealed"]], "a yes starts a second one and leaves the first as it was");

  /* Text typed for another week goes through the usual question before anything is dropped. */
  const odd = program("Strength", [MON, WED, FRI], 12);
  odd.exercises.find(e => e.id === "w4d2e1").name = "Something else";
  fresh(odd, "2026-06-29"); app.gotoDate(wed, "home");
  const typed = app.getSession(), draft = app.entryFor(typed, app.dayExercises()[0]).draft;
  Object.assign(draft, { load: "90", dirty: true, edited: { load: true } }); app.saveSession(typed); was = sessions();
  open(4, /Upper/); btn(/^Do this today$/).onclick();
  assert(/can't move to Week 4/.test(stubFor("#sheetTitle").text), "typed text that has no place in it is asked about");
  is([sessions() === was, app.STATE.week, app.STATE.day], [true, 3, WED], "and nothing starts or is lost meanwhile");
  app.sheetClose();

  /* On another device only. */
  block(); logged([{ id: "s1", block: "Strength", athlete: "Sample", date: "2026-07-13", day: MON, week: 3 }]);
  app.openProgrammePage();
  is(state(3, /Lower/), "Done", "one logged on another phone counts here too");
  cell(3, /Lower/).onclick();
  assert(/Finished .*on another device/.test(page.text), "and says where it is");
  assert(!btn(/^Open/) && !btn(/^Do this today$/) && btn(/^Do it again today$/), "nor is it silently started again");

  /* Left open past midnight, "Resume" means yesterday: the page is redrawn before anything opens. */
  block(); train("2026-07-14", 2, WED, false); app.gotoDate("2026-07-14", "home"); on("2026-07-14");
  app.applyClaim(3, MON); app.startSession(); was = sessions();
  open(3, /Lower/); app.adoptDate("2026-07-17"); held = JSON.stringify(app.STATE);
  on(wed); btn(/^Resume$/).onclick();
  is([app.APP.route, JSON.stringify(app.STATE) === held, sessions() === was], ["programme", true, true],
    "a page left open past midnight redraws and claims nothing");
  assert(btn(/^Open /) && !btn(/^Resume$/), "and then offers that session on its own date");

  /* 4. A tp-program-1 programme: every week is the same rows. */
  fresh({ meta: { block: "Old", athlete: "Sample", weeks: 3, days: [MON, WED] },
    exercises: [MON, WED].map((day, i) => ({ id: "e" + i, day, name: "Lift " + i, sets: "3", reps: "8" })) }, "2026-07-06");
  train("2026-07-06", 1, MON, true); app.openProgrammePage();
  is([cells().length, state(1, /Lower/), state(2, /Lower/)], [6, "Done", "Planned"], "a tp-program-1 programme has a grid for every week");
  assert(/Week 2 of 3/.test(page.text) && /1 of 6 sessions/.test(page.text), "with the same words and count");
  cell(2, /Upper/).onclick();
  assert(/Lift 1/.test(page.text) && /apply the progression rule/.test(page.text), "and its sessions read, with their banner");

  /* 5. A programme that runs in order has no dates to give. */
  fresh(program("Any day", ["Day 1 - Lower", "Day 2 - Upper"], 4));
  train("2026-07-14", 2, "Day 2 - Upper", true); app.openProgrammePage();
  is([says(cell(1, /Lower/)), state(2, /Upper/)], ["Week 1, Day 1 · Lower: Planned", "Done"], "in order, no date is guessed");
  assert(/Week 2 of 4/.test(page.text) && !/ends/.test(page.text), "and the week is the one being trained");

  /* 6. Start date and Run in order, at the bottom of the programme's own page. */
  const date = () => stubFor("#sheetBody").find(n => n.tagName === "INPUT" && n.type === "date");
  block(); train("2026-06-29", 1, MON, true); was = sessions(); app.openProgrammePage();
  assert(/Start date, Mon 29 Jun/.test(says(btn(/29 Jun/))) && !/Run in order/.test(page.text), "Start date is there; a programme with weekdays has no switch");
  btn(/29 Jun/).onclick();
  is([stubFor("#sheetTitle").text, date().value], ["Start date", "2026-06-29"], "a tap opens it with the date it has");
  date().value = "2026-07-08"; sheetButton(/^Change start date$/).onclick();
  is([app.SCHEDULE.anchorMonday, sessions() === was], ["2026-07-06", true], "a new one is kept as its Monday, and no session moves");
  assert(/Week 2 of 12/.test(page.text), "with the page redrawn");
  btn(/6 Jul/).onclick(); date().value = "2026-08-03"; sheetButton(/^Change start date$/).onclick();
  is([pressed(), /Starts Mon 3 Aug/.test(page.text)], [["Next · 1"], true], "moved to a later week it is waiting, and the screen follows it there");
  fresh(program("Any day", ["Day 1 - Lower", "Day 2 - Upper"], 4)); app.openProgrammePage();
  const order = () => page.find(n => n.getAttribute("role") === "switch");
  is([order().getAttribute("aria-checked"), app.SCHEDULE.inOrder], ["true", true], "one with no weekdays has the switch");
  order().onclick();
  is([order().getAttribute("aria-checked"), app.SCHEDULE.inOrder], ["false", false], "which puts it on fixed days");

  /* 7. Past: newest first, with dates, a count and an early stop, each read off its own programme. */
  fresh(program("Base", [MON, WED], 2), "2026-04-06"); train("2026-04-06", 1, MON, true);
  app.loadProgram(program("Cut", [MON, WED], 8)); app.setAnchorMonday("2026-05-25"); app.sheetClose(); train("2026-06-08", 3, MON, true);
  app.loadProgram(program("Strength", [MON, WED, FRI], 4)); app.setAnchorMonday("2026-07-06"); app.sheetClose();
  was = sessions(); app.openProgrammePage(); btn(/^Past/).onclick();
  const list = page.findAll(n => n.classList.contains("mrow") || n.classList.contains("pt-gap")).map(n => n.text.replace("›", ""));
  is(list, ["Cut25 May to 5 Jul · stopped early in week 61 of 12 sessions", "5 weeks between", "Base6 Apr to 19 Apr1 of 4 sessions"],
    "Past lists the newest first, with its dates, one count, an early stop and the gap between");
  sandbox.window.scrollY = 130; row(/^Base/).onclick();
  is([state(1, /Lower/), state(2, /Upper/), sandbox.window.scrollY], ["Done", "Missed", 0], "a tap opens its grid, at the top");
  cell(1, /Lower/).onclick();
  assert(/Base lift 1/.test(page.text) && !/Strength lift/.test(page.text), "and a day reads against its own programme");
  assert(!btn(/today$/) && btn(/^Open /), "to read, not to start");

  /* The phone's own Back takes the same steps, one at a time. */
  is(app.backDepth(), 3, "session, programme and tab are a step each");
  app.stepBack(); is([app.APP.sub, ui.place().key !== ""], [null, true], "Back closes the session, then");
  app.stepBack(); is([app.APP.route, ui.place(), sandbox.window.scrollY], ["programme", { tab: "past", key: "" }, 130], "the programme, to the list where it was left");
  is(app.backDepth(), 1, "and the next one leaves the screen");
  is(sessions(), was, "none of it touching a session");

  /* A refresh comes back to the same programme. */
  row(/^Base/).onclick(); const at = ui.place();
  app.syncBack(); app.PROGRAM = null; app.invalidateSessionIndex(); ui.show("now");
  Object.assign(app.APP, { route: "entry", sub: null, source: null, plan: { at: null, scroll: 0, list: 0 } });
  app.HELD = app.readPlace(); app.bootSurface();
  is([app.APP.route, ui.place()], ["programme", at], "a refresh keeps the programme that was open");
  assert(/Base/.test(page.text) && !/Strength/.test(page.text), "and draws it");
  app.openProgrammePage();
  is(pressed(), ["Now"], "while the tab itself always opens on Now");

  /* 8. Next: what waits in the account, by planned date. */
  const mine = program("Strength", [MON, WED, FRI], 4), soon = program("Power", [MON, WED], 4, { startDate: "2026-08-03" }),
    later = program("Peak", [MON, WED], 4, { startDate: "2026-09-07" });
  fresh(mine, "2026-07-06"); let acc = account([inRow("p", later), inRow("s", soon), inRow("m", mine)], "m");
  train("2026-07-06", 1, MON, true); was = sessions();
  app.openProgrammePage(); btn(/^Next/).onclick();
  is([pressed(), page.findAll(n => n.classList.contains("mrow")).map(n => n.text.replace("›", ""))],
    [["Next · 2"], ["PowerPlanned for Mon 3 Aug · 4 weeks", "PeakPlanned for Mon 7 Sep · 4 weeks"]], "several are listed by planned date");
  row(/^Power/).onclick();
  is([cells().length, state(1, /Lower/)], [8, "Planned"], "one opens with its own grid");
  assert(/3 Aug/.test(page.text) && !btn(/3 Aug/), "its date is shown, and is not this phone's to change yet");
  cell(1, /Lower/).onclick();
  assert(/Power lift 1/.test(page.text) && !btn(/today/), "and its sessions, to read");
  stubFor("#pageBack").onclick();

  /* Started this week: it goes on this phone, and the screen follows it. */
  const begin = () => { btn(/^Start$/).onclick(); sheetButton(/this week/).onclick(); sheetButton(/^Start now$/).onclick(); };
  const kept = store.get("tp_programme_records_v1");
  acc.fails = true; begin();
  is([app.PROGRAM.meta.block, pressed(), app.programmePlaces().now.program.meta.block], ["Strength", ["Next · 2"], "Strength"],
    "one that cannot be used changes nothing");
  is(Object.values(JSON.parse(store.get("tp_programme_records_v1")).records).filter(r => r.startDate).length,
    Object.values(JSON.parse(kept).records).filter(r => r.startDate).length, "and leaves no start behind");
  acc.fails = false; begin();
  is([acc.used, app.PROGRAM.meta.block, sessions() === was], [["s", "s"], "Power", true], "Start puts it on the phone and writes no session");
  assert(/Power/.test(page.text) && !btn(/^Start$/), "where it is shown, and not offered again");
  is([pressed(), ui.place().key, app.backDepth()], [["Now"], "", 1], "in Now, one step from leaving the screen");

  /* With nothing planned after it, one waiting is the whole of Next. */
  fresh(mine, "2026-07-06"); acc = account([inRow("s", soon), inRow("m", mine)], "m");
  app.openProgrammePage(); btn(/^Next/).onclick();
  assert(/Planned for Mon 3 Aug/.test(page.text) && cells().length === 8 && !btn(/All waiting/), "a single one is shown in full");

  /* A day dated by the plan, when the one in use is a waiting programme brought forward. */
  fresh(program("Base", [MON, WED], 4), "2026-06-29"); train("2026-06-29", 1, MON, true);
  app.loadProgram(mine); app.setAnchorMonday("2026-07-20"); app.sheetClose();
  app.openProgrammePage(); assert(/Base/.test(page.text), "until the new one starts, the one being trained is Now");
  btn(/^Next/).onclick(); cell(1, /Lower/).onclick(); btn(/^Do this today$/).onclick();
  is([app.STATE.block, app.dayExercises()[0].name], [app.programKeyOf(app.PROGRAM), "Strength lift 1"],
    "and starting the next one early starts its own session, not the running programme's");

  /* 9. The coach's update. */
  const sent = program("Strength", [MON, WED, FRI], 4, { version: 3 });
  fresh(mine, "2026-07-06"); acc = account([inRow("m", sent)], "m", { current: false, note: "Lighter squats while the knee settles" });
  train("2026-07-06", 1, MON, true);
  const typing = app.getSession(); app.entryFor(typing, app.dayExercises()[0]).draft.load = "62,5"; app.saveSession(typing);
  was = sessions(); app.openProgrammePage();
  assert(/Your coach updated thisLighter squats while the knee settles/.test(page.text), "an update says so, with the coach's reason");
  assert(!/v3|version/i.test(page.text), "and no version");
  is(page.findAll(n => /^Use the update/.test(n.text)).length, 1, "with one button");
  btn(/^Use the update$/).onclick();
  is([acc.used, app.PROGRAM.meta.version, app.SCHEDULE.anchorMonday], [["m"], 3, "2026-07-06"], "which takes it, and keeps the start");
  is([sessions() === was, /updated this/.test(page.text)], [true, false], "with every session and typed set as it was");

  /* 10. Remove. */
  const agreed = sandbox.window.confirm; let asked = [], yes = false;
  sandbox.window.confirm = words => { asked.push(words); return yes; };
  fresh(mine, "2026-07-06"); acc = account([inRow("m", mine), inRow("s", soon), inRow("s2", soon)], "m");
  app.openProgrammePage(); btn(/^Next/).onclick(); btn(/^Remove programme$/).onclick();
  is([asked.length, acc.removed], [1, []], "Remove asks first, and no is no");
  assert(/Power/.test(asked[0]) && /is kept/.test(asked[0]), "naming the programme, and what is kept");

  /* 11. Trained from another phone: this one has no copy, and the grid is drawn all the same. */
  const away = program("Travel", [MON, WED], 4, { startDate: "2026-07-06" });
  fresh(); logged([{ id: "t1", programId: "a", block: "Travel", athlete: "Sample", date: "2026-07-07", day: MON, week: 1 }]);
  acc = account([inRow("a", away)], "");
  app.openProgrammePage();
  assert(/Travel/.test(page.text) && /Week 2 of 4/.test(page.text), "a programme running on another phone is Now here too");
  is([says(cell(1, /Lower/)), cells().length], ["Week 1, Lower, Mon 6 Jul: Done", 8], "with its grid, dated by the plan");
  assert(!btn(/6 Jul/) && !!btn(/^Use on this device$/), "its start is not this phone's to move, and it can be used here");
  cell(2, /Upper/).onclick(); assert(/Travel lift 2/.test(page.text) && !btn(/today/), "a day reads, and starts nothing");
  stubFor("#pageBack").onclick(); btn(/^Use on this device$/).onclick(); app.sheetClose();
  is([app.PROGRAM.meta.block, pressed(), !!btn(/^Use on this device$/)], ["Travel", ["Now"], false], "using it here keeps it in Now");

  /* 12. Nothing to show. */
  fresh(); account([], "", { status: "loading" }); app.openProgrammePage();
  assert(/Checking your account/.test(page.text) && !/Nothing running/.test(page.text), "while the account is being read, it does not claim there is nothing");
  account([], ""); app.openProgrammePage();
  assert(/Nothing running/.test(page.text) && !!btn(/^Add a programme$/), "then it says so, with a way to add one");
  btn(/^Next/).onclick(); assert(/Nothing waiting/.test(page.text), "Next says so");
  btn(/^Past/).onclick(); assert(/will appear here/.test(page.text), "and Past");
  const may = sandbox.TPAuth.canImport; sandbox.TPAuth.canImport = () => false;
  app.openProgrammePage(); assert(!btn(/^Add a programme$/), "nobody is offered an import they may not do");
  sandbox.TPAuth.canImport = may;

  /* 13. An exercise of a planned day, to read. */
  const list13 = () => page.findAll(n => n.classList.contains("ov"));
  const openUp = (week, re, i) => { cell(week, re).onclick(); list13()[i || 0].onclick(); };
  const everything = () => JSON.stringify([...store.entries()].sort());
  const noted = (name, extra) => { const p = program(name, [MON, WED], 4, extra);
    p.exercises.forEach(e => Object.assign(e, { focus: `${name} cue ${e.id}`, progression: `${name} rule ${e.id}`, logHint: "Top load; knee pain" }));
    p.exercises.push({ ...p.exercises[0], id: "w1d1e2", name: "Bare lift", load: "", rpe: "", focus: "", progression: "", logHint: "" });
    return p; };
  fresh(noted("Base"), "2026-04-06"); train("2026-04-06", 1, MON, true);
  app.loadProgram(noted("Strength")); app.setAnchorMonday("2026-07-06"); app.sheetClose();
  app.adoptDate(wed); let all = everything(); held = JSON.stringify(app.STATE);
  app.openProgrammePage(); sandbox.window.scrollY = 90; cell(2, /Lower/).onclick();
  const first = list13()[0];
  is([first.getAttribute("role"), first.getAttribute("tabindex"), says(first)],
    ["button", "0", "Open Strength lift 1, 2 × 5 · 101 kg · RPE 7"], "a planned exercise is a button that says what it opens");
  assert(/›/.test(first.text), "and looks like one");
  tab.clear(); app.syncBack(); const tabKeys = [...tab.keys()];
  sandbox.window.scrollY = 310; first.onclick();
  is([app.APP.sub, title.text, sandbox.window.scrollY, app.backDepth()], ["exercise", "Week 2 · Mon", 0, 3], "a tap opens it at the top, one step deeper");
  assert(/Strength lift 1/.test(page.text) && /101 kg/.test(page.text) && /Strength cue w2d1e1/.test(page.text) &&
    /Strength rule w2d1e1/.test(page.text) && /Top load/.test(page.text), "with the prescription, the notes, the rule and what to capture");
  is(page.findAll(n => n.tagName === "DETAILS").map(n => n.open), [true, true], "already open to read");
  is(page.findAll(n => /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(n.tagName) || n.getAttribute("role") === "button").length, 0, "and nothing to type in or tap");
  is([everything() === all, JSON.stringify(app.STATE) === held, [...tab.keys()]], [true, true, tabKeys], "opening it stores nothing but the remembered place, and moves nothing");
  app.renderProgrammePage(); is(app.APP.sub, "exercise", "a redraw leaves it open");
  stubFor("#pageBack").onclick();
  is([app.APP.sub, sandbox.window.scrollY, app.backDepth()], ["session", 310, 2], "back goes to the day's list, where it was left");
  ["Enter", " "].forEach(key => { let stopped = false;
    list13()[0].onkeydown({ key, preventDefault(){ stopped = true; } });
    is([app.APP.sub, stopped], ["exercise", true], `${key === " " ? "Space" : key} opens it too`);
    app.stepBack(); });
  is([app.APP.sub, sandbox.window.scrollY], ["session", 310], "the phone's Back does the same");
  app.stepBack(); is([app.APP.sub, sandbox.window.scrollY], [null, 90], "then the grid, where that was left");

  openUp(1, /Lower/, 1);
  assert(/Bare lift/.test(page.text) && !/Capture|Coach notes|Progression/.test(page.text), "a field left empty is not shown");

  /* A refresh, and an exercise that has gone since. */
  const again = () => { app.PROGRAM = null; app.invalidateSessionIndex(); ui.show("now");
    Object.assign(app.APP, { route: "entry", sub: null, source: null, plan: { at: null, day: 0, scroll: 0, list: 0 } });
    app.HELD = app.readPlace(); app.bootSurface(); };
  app.syncBack(); again();
  is([app.APP.route, app.APP.sub, /Bare lift/.test(page.text)], ["programme", "exercise", true], "a refresh keeps the exercise open");
  app.syncBack();
  { const p = JSON.parse(tab.get("tp_place_v1")); p.plan.at.ex = "gone"; tab.set("tp_place_v1", JSON.stringify(p)); } again();
  is([app.APP.sub, list13().length], ["session", 2], "one that is no longer there falls back to its day");
  list13()[0].onclick(); app.APP.plan.at.ex = "gone"; app.renderProgrammePage();
  is([app.APP.sub, app.backDepth()], ["session", 2], "and so does one that goes while it is open");

  /* Past: its own programme's words, and what was logged. Both programmes use the same ids. */
  app.openProgrammePage(); btn(/^Past/).onclick(); row(/^Base/)?.onclick();
  cell(1, /Lower/).onclick();
  assert(/100 · 5/.test(list13()[0].text) && /100 · 5/.test(says(list13()[0])), "a logged day's card still says what was logged");
  list13()[0].onclick();
  assert(/Base cue w1d1e1/.test(page.text) && !/Strength/.test(page.text), "a past exercise reads from its own programme");
  assert(/100 · 5/.test(page.text), "with what was logged");
  is([everything() === all, JSON.stringify(app.STATE) === held], [true, true], "and still nothing is stored or moved");

  /* Next, and one this phone does not hold. */
  const there = noted("Travel", { startDate: "2026-07-06" }), ahead = noted("Power", { startDate: "2026-09-07" });
  fresh(); account([inRow("a", there), inRow("n", ahead)], "");
  logged([{ id: "t1", programId: "a", block: "Travel", athlete: "Sample", date: "2026-07-07", day: MON, week: 1 }]);
  app.openProgrammePage(); openUp(1, /Lower/);
  assert(/Travel cue w1d1e1/.test(page.text), "one running on another phone opens too");
  app.openProgrammePage(); btn(/^Next/).onclick(); openUp(3, /Upper/);
  assert(/Power cue w3d2e1/.test(page.text) && !app.PROGRAM, "and one still waiting, with no programme on this phone");

  /* The live exercise screen is the measure: the same words, for every exercise of a day. */
  const written = n => n.findAll(x => x.classList.contains("hintchips") || x.classList.contains("circuitplan") || x.classList.contains("rx") ||
    (x.tagName === "DETAILS" && /^(Coach notes|Progression rule)/.test(x.text))).map(x => x.text);
  ["program.v2.sample.json", "program.sample.json"].forEach(file => {
    const p = JSON.parse(fs.readFileSync(path.join(__dirname, file), "utf8")), day = p.meta.days[0];
    const row = { ...p.exercises.find(e => e.day === day) };
    p.exercises.push({ ...row, id: "amrap", name: "Finisher", sets: "12 min AMRAP", reps: "5 burpees + 10 swings", load: "24 kg" },
      { ...row, id: "rounds", name: "Circuit", sets: "3 rounds", reps: "200 m row; 10 push-ups" });
    fresh(p, "2026-07-13"); app.gotoDate(wed, "home"); app.applyClaim(1, day);
    const exs = app.dayExercises(), live = exs.map((ex, i) => { app.STATE.focus = i; return written(app.logCard(ex, app.getSession(), i)); });
    app.openPlanSub("session", { block: app.blocks()[0].key, week: 1, day });
    is(exs.map((ex, i) => { list13()[i].onclick(); const w = written(page); app.stepBack(); return w; }), live,
      `${file}: all ${exs.length} exercises read as they do in a session, circuits included`);
    if(/v2/.test(file)) return;
    app.openPlanSub("session", { block: app.blocks()[0].key, week: 2, day }); list13()[0].onclick();
    assert(/apply the progression rule/.test(page.text), "a later tp-program-1 week says its numbers are week 1's");
  });

  /* 14. Missed, not reached and extra: the grid, the day, Today and the sheets say one thing. */
  const v1 = (name, days, weeks) => ({ meta: { block: name, athlete: "Sample", weeks, days },
    exercises: days.map((day, i) => ({ id: "e" + i, day, name: "Lift " + i, sets: "3", reps: "8" })) });
  const count = () => page.find(n => n.classList.contains("pt-count")).text;
  const extras = () => page.findAll(n => n.classList.contains("pt-extras")).flatMap(n => n.findAll(x => x.classList.contains("pt-small"))).map(n => n.text);
  const grid = re => { app.openProgrammePage(); if(re){ btn(/^Past/).onclick(); row(re)?.onclick(); } return cells().map(n => says(n).split(": ").pop()).join(","); };
  const dayWords = (week, re) => { cell(week, re).onclick(); const w = page.find(n => n.classList.contains("pr-s")).text; stubFor("#pageBack").onclick(); return w; };
  const head14 = iso => { app.gotoDate(iso, "calendar"); return stubFor("#main").find(n => n.classList.contains("datehead")); };
  const home14 = () => { app.showRoute("home"); return stubFor("#homeBody").find(n => n.classList.contains("hometoday")); };
  const copy = () => stubFor("#sheetCopy").text + stubFor("#sheetBody").text, tapStop = () => { app.openProgrammePage(); btn(/^Stop here$/).onclick(); };
  const M = (n, w) => Array(n).fill(w).join(",");
  for(const [v, make] of [["v2: ", program], ["v1: ", v1]]){
    /* Dated. Weeks of Mon 29 Jun, 6, 13 and 20 July; today is Wed of the third. */
    const dated = () => { fresh(make("Count", [MON, WED], 4), "2026-06-29"); train("2026-06-29", 1, MON, true); train("2026-07-08", 2, WED, false); app.showRoute("home"); };
    dated(); let logs = sessions();
    is([grid(), count(), app.missedWeeksNow()], ["Done,Missed,Missed,Part done," + M(4, "Planned"), "1 of 8 sessions", { key: app.blocks()[0].key, weeks: [1, 2] }],
      v + "a session is missed once its week is over, and the count stays whole");
    is([dayWords(1, /Upper/), dayWords(3, /Lower/), dayWords(3, /Upper/)], ["Missed", "Planned " + app.fmtDateLong("2026-07-13"), "Today"], "its page says so too; one earlier this week is not missed yet");
    is([sessions() === logs, [...store.keys()].filter(k => /miss/i.test(k))], [true, []], "and nothing is stored for it");

    /* Logged late. */
    cell(1, /Upper/).onclick(); btn(/^Do this today$/).onclick();
    is([grid().split(",")[1], dayWords(1, /Upper/), app.missedWeeksNow().weeks], ["Missed", `Missed · started ${app.fmtDateLong(wed)} · nothing logged`, [1, 2]], "only opened, it is still missed");
    train(wed, 1, WED, true);
    is([grid().split(",")[1], count(), extras(), app.missedWeeksNow().weeks], ["Done", "2 of 8 sessions", [], [2]], "logged late, it is done, and no extra");
    is(head14("2026-07-01").find(n => n.classList.contains("dh-what")).text, "Done on " + app.fmtDateLong(wed), "the date it was planned for says where it is");
    assert(!buttonOf(stubFor("#main"), /late|^Start/), "and does not offer it again");

    /* A repeat. */
    dated(); grid(); cell(1, /Lower/).onclick(); logs = sessions(); btn(/^Do it again today$/).onclick();
    assert(/counts as an extra session/.test(copy()) && sessions() === logs, v + "doing a finished one again says it will be an extra, before it starts");
    sheetButton(/^Start today$/).onclick(); assert(!extras().length, "opened, it is not one yet"); train(wed, 1, MON, true);
    is([grid(), count(), extras()], ["Done,Missed,Missed,Part done," + M(4, "Planned"), "1 of 8 sessions · 1 extra", [`Extra · repeat of Week 1, Day 1 · Wed 15 Jul`]],
      "then it is listed, and changes neither the count nor the grid");
    assert(/^Finished .*29.* · 1 extra$/.test(dayWords(1, /Lower/)), "the day's page is about the planned one");
    assert(logs.split("\n").every(line => sessions().includes(line)), "and every earlier session is as it was");
    dated(); grid(); cell(2, /Upper/).onclick(); btn(/^Do it again today$/).onclick();
    assert(/this session counts as done/.test(copy())); sheetButton(/^Start today$/).onclick(); train(wed, 2, WED, true);
    is([grid().split(",")[3], count()], ["Done", "2 of 8 sessions · 1 extra"], "a part-done one done again is done");

    /* Done ahead of its day: that day does not offer it a second time. */
    dated(); on("2026-07-14"); train("2026-07-14", 3, WED, true); on(wed);
    const ahead = "Done on " + app.fmtDateLong("2026-07-14");
    is([home14().text.includes(ahead), !!buttonOf(stubFor("#homeBody"), /^Start session$/), head14(wed).text.includes(ahead), app.nextScheduled(wed).date],
      [true, false, true, "2026-07-20"], v + "a session done ahead is not offered on its own day");
    is([app.calendarMark(wed), app.calendarMark("2026-07-20")], ["none", "scheduled"], "and the calendar does not call it still to do");
    stubFor("#sheetBody").children = []; app.openClaimPicker(); assert(/already logged/.test(copy()) && !/rest day/.test(copy()), "nor suggested by the day picker");
    app.sheetClose(); app.applyClaim(3, WED);
    assert(/Doing it again counts as an extra/.test(stubFor("#main").text), "picked all the same, it says so above Start");
    dated(); train("2026-07-14", 3, MON, true); on("2026-07-14"); is(app.lastMissed("2026-07-14"), null, "one logged a day late is not offered late again");
    on(wed);

    /* Stopped, and finished. */
    dated(); logs = sessions(); tapStop();
    assert(/after the end date are marked as not reached, not missed/.test(copy()), v + "Stop says what becomes of the rest");
    sheetButton(/^Stop here$/).onclick();
    is([grid(/^Count/), count()], ["Done,Missed,Missed,Part done,Missed,Missed,Not reached,Not reached", "1 of 6 sessions"], "stopped: up to the end date missed, after it not reached and not counted");
    is(sessions(), logs, "with every session and typed set as it was");
    is([dayWords(3, /Lower/), dayWords(4, /Lower/), app.emptyWords("2026-07-13"), app.missedWeeksNow()], ["Missed", "Not reached", "Missed", { key: "", weeks: [] }], "on the day's page and its date as well");
    dated(); logs = sessions(); on("2026-08-03"); app.endProgramme(app.blocks()[0].key, "2026-07-26", "");
    is([grid(/^Count/), count(), sessions() === logs], ["Done,Missed,Missed,Part done," + M(4, "Missed"), "1 of 8 sessions", true], v + "finished: everything not logged is missed");

    /* In order. */
    const A1 = "Day 1 - Lower", B1 = "Day 2 - Upper", order = () => { fresh(make("Loose", [A1, B1], 3), "2026-06-01", "2026-06-01"); app.setRunInOrder(app.blocks()[0].key, true);
      on("2026-06-02"); train("2026-06-02", 1, A1, true); on("2026-06-04"); train("2026-06-04", 2, A1, true); on(wed); app.showRoute("home"); };
    order(); is([grid(), dayWords(1, /Upper/), app.missedWeeksNow().weeks], ["Done,Planned,Done," + M(3, "Planned"), "Planned", []], v + "in order, nothing is missed while it runs");
    tapStop(); assert(/after the last one you logged/.test(copy())); sheetButton(/^Stop here$/).onclick();
    is([grid(/^Loose/), count(), dayWords(1, /Upper/), dayWords(3, /Upper/)], ["Done,Missed,Done," + M(3, "Not reached"), "2 of 3 sessions", "Missed", "Not reached"], "stopped, what was skipped is missed and the rest not reached");
    order(); on("2026-06-20"); train("2026-06-20", 3, B1, true); on(wed); app.endProgramme(app.blocks()[0].key, wed, "");
    is([grid(/^Loose/), count()], ["Done,Missed,Done,Missed,Missed,Done", "3 of 6 sessions"], "finished, everything skipped is missed");
  }

  /* Sessions this phone has not read: nothing is called missed, and nothing an extra. */
  const thin = program("Count", [MON, WED], 4);
  fresh(thin, "2026-06-29"); train("2026-06-29", 1, MON, true); train(wed, 1, MON, true); account([inRow("t", thin)], "t");
  const only = state14 => { sandbox.TPSessions = sandbox.window.TPSessions = { stage(){}, outline: async () => [], getPayload: () => state14.payload, getState: () => ({ status: "ready", items: [], hasMore: false, ...state14 }) }; };
  const known = () => [/Missed|Not reached/.test(grid()), !!page.find(n => n.classList.contains("pt-count")), extras().length, app.missedWeeksNow().weeks.length];
  only({}); is(known(), [true, true, 1, 2], "with the whole account read, missed and extra sessions show");
  only({ hasMore: true }); is(known(), [false, false, 0, 0], "with more sessions than were read, none is called missed or extra");
  assert(!/Missed/.test(dayWords(1, /Upper/)), "nor on the day's page");
  only({ status: "loading" }); is(known(), [false, false, 0, 0], "nor before the account has answered");
  const unread = [{ id: "x", programId: "t", block: "Count", athlete: "Sample", date: "2026-07-02", day: WED, week: 1 }];
  only({ items: unread }); is(known(), [false, false, 0, 0], "nor while one is listed without what was logged in it");
  only({ items: unread, payload: { finishedAt: "2026-07-02T09:00:00.000Z", entries: [{ done: true }] } });
  is([known()[0], state(1, /Upper/)], [true, "Done"], "and once it is read, it counts");
  only({ items: [{ ...unread[0], date: "2026-07-20", day: MON, week: 4 }], payload: { finishedAt: "2026-07-20T09:00:00.000Z", entries: [{ done: true }] } }); on("2026-07-20");
  assert(/Done on .* on another device/.test(home14().text) && !buttonOf(stubFor("#homeBody"), /^Start session$/), "today's session done on another phone is not offered again here");
  on(wed); alone();

  /* A file that renames a day would cut its sessions off from the plan. */
  const named = (label, name) => { const p = program(name || "Count", [MON, WED], 4); p.meta.days = [MON, label]; p.exercises.forEach(e => { if(e.day === WED) e.day = label; }); return p; };
  fresh(thin, "2026-06-29"); train("2026-07-01", 1, WED, true); was = sessions(); let refused = "";
  try { app.acceptProgramImport(named("Day 2 (Wed) - Press")); } catch(e) { refused = e.message; }
  assert(/renames “Day 2 \(Wed\) - Upper”/.test(refused) && app.PROGRAM.meta.days[1] === WED && sessions() === was, "a file that renames a day with sessions in it is refused, and says which");
  fresh(thin, "2026-06-29"); train("2026-06-29", 1, MON, true); app.acceptProgramImport(named("Day 2 (Wed) - Press"));
  is(app.PROGRAM.meta.days[1], "Day 2 (Wed) - Press", "one that renames a day nobody has logged is not");

  sandbox.window.confirm = agreed; alone();
  app.todayISO = realToday; app.forgetProgram(); app.showRoute("home");
}

console.log("\nother activity");
{
  loadFixture("program.v2.sample.json");
  app.setView("list");
  const date = app.STATE.date;
  const mark0 = app.calendarMark(date);
  const sessKeys = () => [...store.keys()].filter(k => k.startsWith("tp_sess_v1::"));
  const before = sessKeys().length;
  is(app.activitiesOn(date), [], "a date starts with no activity");
  app.upsertActivity(date, { id: "a1", type: "Golf", mins: "240", effort: "hard", note: "", at: "t" });
  app.upsertActivity(date, { id: "a2", type: "Run", mins: "30", effort: "easy", note: "", at: "t" });
  is(app.activitiesOn(date).map(a => a.type), ["Golf", "Run"], "a date holds several, in order");
  app.upsertActivity(date, { id: "a1", type: "Hike", mins: "90", effort: "moderate", note: "", at: "t" });
  is(app.activitiesOn(date).map(a => a.type), ["Hike", "Run"], "saving an existing one edits it in place");
  assert(store.has("tp_act_v1::" + date), "stored under its own personal key");
  is(sessKeys().length, before, "and never writes a session");
  is(app.calendarMark(date), mark0, "it never changes what the date's state is");
  assert(app.calendarAct(date), "but the calendar knows it is there");
  assert(/other activity/.test(app.calLabel(date, mark0)), "and says so to a screen reader");
  assert(/other activity/.test(app.calendarLegend().text), "the legend explains the dot");
  assert(app.activityDates().includes(date), "the date is findable for the calendar range");
  assert(cards().some(n => /Hike/.test(n.text)), "the date view lists it");
  assert(/Add another activity/.test(cards()[0].text), "and offers another");
  app.startSession();
  assert(!/Hike|activity/i.test(JSON.stringify(app.buildSessionExport())), "an activity never reaches a session export");
  app.removeActivity(date, "a1"); app.removeActivity(date, "a2");
  is(app.activitiesOn(date), [], "removing the last one empties the date");
  assert(!store.has("tp_act_v1::" + date), "and drops its key");
  assert(!app.activityDates().includes(date), "so the date is no longer marked");
  store.set("tp_act_v1::2026-01-02", "{not json");
  is(app.activitiesOn("2026-01-02"), [], "a corrupt record reads as none rather than throwing");
  store.delete("tp_act_v1::2026-01-02");
}

console.log("\nClients: a coach reads a linked athlete's session as it happens, read-only");
{
  const fixture = name => JSON.parse(fs.readFileSync(path.join(__dirname, name), "utf8"));
  const today = app.todayISO();
  const live = { ...fixture("session.v3.sample.json"), date: today };
  const earlier = { ...fixture("session.v3.sample.json"), date: "2026-07-20", week: 1 };
  earlier.entries = earlier.entries.map(e => ({ ...e, done: true }));
  const programme = fixture("program.v2.sample.json");
  const watched = [];
  let coach = false;
  const data = {
    status: "ready", error: null, checkedAt: new Date().toISOString(),
    programs: [{ id: "p1", title: "Block", version: 3, payload: programme }],
    sessions: [
      { id: "s-live", programId: "p1", date: today, week: live.week, day: live.day, payload: live,
        updatedAt: new Date(Date.now() - 120000).toISOString() },
      { id: "s-old", programId: "p1", date: earlier.date, week: 1, day: earlier.day, payload: earlier,
        updatedAt: "2026-07-20T10:00:00Z" }]
  };
  sandbox.TPCoach = sandbox.window.TPCoach = {
    getState: () => ({ status: "ready", error: null, watching: null,
      clients: coach ? [{ id: "a1", email: "athlete@example.invalid" }] : [] }),
    isCoach: () => coach,
    athlete: () => data,
    watch(id){ watched.push("watch:" + id); return true; },
    unwatch(){ watched.push("unwatch"); }
  };
  app.showRoute("home");
  is(stubFor("#tabClients").hidden, true, "no Clients tab for an account that coaches no one");
  coach = true;
  app.paintTabs();
  is(stubFor("#tabClients").hidden, false, "a linked coach gets the Clients tab");

  stubFor("#tabClients").onclick();
  const page = stubFor("#pageBody");
  is([app.APP.route, app.APP.coach.athlete], ["clients", "a1"], "one client: the tab opens straight to them");
  is(watched.slice(-1), ["watch:a1"], "…and starts watching them");
  is(stubFor("#pageTitle").text, "Sample Athlete", "titled with the name from their own programme");
  is(stubFor("#pageBack").hidden, true, "with one client there is nowhere to go back to");
  is(page.findAll(n => ["INPUT", "TEXTAREA", "SELECT"].includes(n.tagName)).length, 0, "zero inputs");
  assert(/4 of 5 done · 1 in progress · last change 2 min ago/.test(page.text),
    "today's progress and how recently the athlete last logged");
  assert(/Readiness Green/.test(page.text) && /Knee on waking 4/.test(page.text), "the check-in is shown");
  assert(/100 × 4 · RPE 9 · knee 3/.test(page.text), "each logged set, load × reps, effort and pain");
  const cells = page.findAll(n => n.classList.contains("cal-cell"));
  is(cells.length, 8, "the block grid has a cell per week and day");
  is(cells.filter(c => c.getAttribute("data-state") === "sealed").length, 1, "a finished day is ticked");
  is(cells.filter(c => c.getAttribute("data-state") === "part").length, 1, "today's is in progress");
  assert(/Recent sessions/.test(page.text) && page.findAll(n => n.classList.contains("mrow")).length === 1,
    "earlier sessions are listed apart from today's");

  cells.find(c => c.getAttribute("data-state") === "sealed").onclick();
  is(app.APP.coach.session, "s-old", "a logged cell opens that session");
  is(stubFor("#pageBack").hidden, false, "…with a way back");
  stubFor("#pageBack").onclick();
  is([app.APP.coach.athlete, app.APP.coach.session], ["a1", null], "back returns to the client");
  page.findAll(n => n.classList.contains("cal-cell"))[7].onclick();
  is([app.APP.coach.week, app.APP.coach.day], [4, programme.meta.days[1]], "an empty cell opens what is planned");
  assert(page.findAll(n => n.classList.contains("ex-name")).length > 0 && /not logged/.test(page.text),
    "…as the programme prescribes it");

  const words = payload => app.coachFinishWords(payload);
  const localTime = app.fmtTime(live.finishedAt);
  for(const old of ["session.sample.json", "session.v2.sample.json"])
    is(words(fixture(old)), "Not known if finished", `${old} has no finish to report, and is not called unfinished`);
  is(words({ ...live, finishedAt: "" }), "Not finished", "an open session is said to be not finished");
  const own = app.isoOf(new Date(live.finishedAt));
  is(words({ ...live, date: own }), "Finished " + localTime, "a finished one says when");
  is(words({ ...live, date: "2026-07-20" }), `Finished ${app.fmtDateLong(own)} ${localTime}`,
    "…and names the day when it was finished on another one");
  for(const [value, expected] of [["", /Not finished/], [undefined, /Not known if finished/],
                                  [live.finishedAt, /Finished .*\d/]]){
    if(value === undefined)delete live.finishedAt; else live.finishedAt = value;
    app.openClient("a1");
    assert(expected.test(page.text), `the client's session on screen says ${expected}`);
  }
  /* The coach sees the day it was done too: 2026-07-22 is a Wednesday. */
  data.sessions[1].date = "2026-07-22"; data.sessions[1].day = "Day 1 (Mon) - Lower";
  data.programs[0].payload = { ...programme, meta: { ...programme.meta,
    days: ["Day 1 (Mon) - Lower", programme.meta.days[1]] } };
  app.openClient("a1");
  assert(/W1 · Wed · /.test(page.text) && !/W1 · Mon/.test(page.text), "a recent session is listed by the day it was done");
  assert(page.findAll(n => n.classList.contains("cal-cell"))
    .some(n => /^Week 1 Wed: /.test(n.getAttribute("aria-label"))), "and so is its cell in the block");
  app.openClientSession("s-old");
  is(page.find(n => n.classList.contains("cl-sub")).text, "Week 1 · Wed · Lower", "and its title");
  const todays = data.sessions.shift();
  app.openClient("a1");
  assert(/Last: .* · Week 1 · Wed · /.test(page.text), "and the link to their last session");
  data.sessions.unshift(todays); data.programs[0].payload = programme;

  live.tracking = { ...live.tracking, painPerExercise: false, painOnWaking: false };
  app.openClient("a1");
  assert(!/knee 3/.test(page.text) && !/on waking/.test(page.text),
    "health readings the athlete does not share are not shown");

  app.showRoute("home");
  is(watched.slice(-1), ["unwatch"], "leaving the screen stops the live poll");
  is(app.APP.coach.athlete, null, "and forgets where it was");
  /* A refresh shows the client before the account has said who the coach's clients are. */
  let list = [], watching = null, tell = null;
  Object.assign(sandbox.TPCoach, { init(){}, subscribe(fn){ tell = fn; return () => {}; },
    getState: () => ({ status: list.length ? "ready" : "loading", error: null, watching, clients: list }),
    watch(id){ if(!list.some(c => c.id === id)) return false; watching = id; tell(); return true; },
    unwatch(){ watching = null; } });
  app.APP.coach = { athlete: "a1", session: "s-old", week: 0, day: "" }; app.showRoute("clients");
  app.PROGRAM = programme; app.APP.route = "entry"; app.HELD = app.readPlace(); app.boot();
  is([app.APP.route, app.APP.coach.session, page.text], ["clients", "s-old", "Loading\u2026"], "after a refresh the client's session is waited for, not called unlinked");
  list = [{ id: "a1", email: "athlete@example.invalid" }]; tell();
  assert(watching === "a1" && /5 of 5 done/.test(page.text), "and once the list arrives it is shown and watched");
  app.HELD = null; tab.clear();
  delete sandbox.TPCoach; delete sandbox.window.TPCoach;
  app.paintTabs();
}

console.log("\nno sync wording in anything the app can say");
{
  /* Every sentence in the source rather than one screen at a time: most of these are
     toasts and errors no other test triggers. State names such as "local-only" are code
     and have no space in them. */
  const JARGON = /conflict cop|local[- ]only|\bcloud\b|\bsync(ed|ing|hroni\w+)?\b|\bqueued?\b|\bjson\b/i;
  const said = src => [...src.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, " ")
    .matchAll(/"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g)].map(m => m[0]).filter(s => /\s/.test(s));
  assert(JARGON.test(said('toast("Cloud backup queued")').join()), "the check sees a sentence");
  ["index.html", ...fs.readdirSync(path.join(ROOT, "js")).map(f => "js/" + f)].forEach(f => {
    const src = fs.readFileSync(path.join(ROOT, f), "utf8");
    is(said(src).filter(s => JARGON.test(s)), [], `${f} says none of it`);
  });
}

console.log("\nno file-format or folder wording on screen");
{
  /* Sync carries the files now, so JSON and athlete/ paths are words for the coaching
     side, not for the athlete. */
  const WORDS = /json|athlete\//i;
  const markup = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ");
  assert(!WORDS.test(markup), "the static markup never says JSON or names a folder");
  loadFixture("program.v2.sample.json");
  app.setView("list");
  assert(!WORDS.test(cards().map(n => n.text).join(" ")), "nor does the date view");
  app.renderHome();
  assert(!WORDS.test(stubFor("#homeBody").text), "nor the hub");
  app.renderProgrammePage();
  assert(!WORDS.test(stubFor("#pageBody").text), "nor the programme screen");
  ["", "health", "fields", "appearance", "rest", "reminder", "updates", "plates"].forEach(sub => {
    app.showRoute("account", sub);
    assert(!WORDS.test(stubFor("#pageBody").text), `nor Account${sub ? " · " + sub : ""}`);
  });
  app.sealSession();
  assert(!WORDS.test(cards().map(n => n.text).join(" ")), "nor a finished day");
  app.exportSession();
  assert(!WORDS.test(stubFor("#toast").text), "nor the toast after saving a copy");
}

console.log("\nevery control has a spoken name");
{
  /* The same walk a screen reader user takes. `check` reads whatever is on screen, so a
     control added to any of these screens is covered without being listed here. */
  const { spoken, problems, isControl } = require("./spoken.js");
  const make = (tag, text, attributes = {}) => Object.assign(new El(tag), { textContent: text, attributes });
  const bad = new El("div");
  bad.append(make("input", "", { placeholder: "90" }), make("button", ""), make("button", "×"),
    make("button", "", { role: "switch", "aria-label": "Sleep" }), make("button", "Mon 5 Jan", { "aria-label": "Change" }));
  is(problems(bad).length, 5, "the check sees a bare input, an empty button, a bare ×, a silent switch and a wrong name");

  let seen = 0;
  const all = {};
  const check = (name, ...roots) => {
    const found = roots.flatMap(problems);
    seen += roots.reduce((n, r) => n + r.findAll(isControl).length, 0);
    is([...new Set(found)], [], name);
  };
  const main = () => { const m = stubFor("#main"); m.children = []; app.renderMain(); return m; };
  const sheet = (name, open) => { stubFor("#sheetBody").children = []; open(); check(name, stubFor("#sheetBody")); app.sheetClose(); };
  const page = (name, go) => { go(); check(name, stubFor("#pageBody"), stubFor("#pageTitle")); };
  const names = root => root.findAll(isControl).map(spoken);

  /* What is in the markup itself, where only the source says what the name is. */
  const markup = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/g, "");
  const fixed = [...markup.matchAll(/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/g)];
  is(fixed.filter(m => !/aria-label="[^"]*[a-z]/i.test(m[2]) && !/[a-z]/i.test(m[3].replace(/<[^>]*>/g, ""))).map(m => m[0]), [],
    `the ${fixed.length} controls in the markup`);

  ["program.v2.sample.json", "program.sample.json"].forEach(file => {
    const v = /v2/.test(file) ? "v2" : "v1";
    loadFixture(file); app.APP.source = "personal";
    app.SETTINGS = { ...app.SET_DEFAULTS, painOnWaking: true, readiness: true, sleep: true, bodyweight: true,
      hrvNote: true, painPerExercise: true, painLabel: "Knee" };
    app.renderHome(); check(`${v}: Today`, stubFor("#homeBody"));
    app.VIEW = "list";
    check(`${v}: the exercise list`, main()); checkinCard(); check(`${v}: the check-in`, stubFor("#checkinHost"));
    sheet(`${v}: a different day`, () => app.openClaimPicker());
    app.startSession(); app.VIEW = "focus";
    app.dayExercises().forEach((ex, i) => {
      app.STATE.focus = i; app.STATE.setEdit = null;
      const walk = [main()];
      check(`${v}: exercise ${i + 1}`, walk[0], stubFor("#pips"));
      const inputs = setInputs(walk[0]); inputs.forEach(n => type(n, "5"));
      const log = actionBtn(walk[0], /^Log set|^Round|^Save/); if(log) log.onclick();
      check(`${v}: exercise ${i + 1}, once something is logged`, main());
      app.STATE.setEdit = 0;
      check(`${v}: exercise ${i + 1}, changing a set`, main());
      app.STATE.setEdit = null;
      const plates = buttonOf(main(), /^Plates$/);
      if(plates && !i) sheet(`${v}: plates`, () => plates.onclick());
    });
    sheet(`${v}: finishing`, () => app.confirmFinish());
    app.VIEW = "list"; app.sealSession(); check(`${v}: a finished day`, main());
  });

  [["45 sec hard / 75 sec easy", "6", "Bike intervals"], ["5 burpees + 10 swings", "3 rounds", "Circuit"],
   ["As many rounds as possible in 12 min: 5 burpees + 10 swings", "1", "AMRAP 12 min"],
   ["10 burpees + 20 swings", "1", "For time"], ["3", "5", "Clean EMOM every 90 sec"]].forEach(([reps, sets, name]) => {
    loadSynthetic([{ reps, sets, name }]); app.STATE.focus = 0;
    check(`conditioning: ${name}`, main());
    const go = buttonOf(stubFor("#main"), /^Round 1|^Log set/);
    if(go) { go.onclick(); check(`conditioning: ${name}, one in`, main()); app.STATE.setEdit = 0;
      check(`conditioning: ${name}, changing one`, main()); app.STATE.setEdit = null; }
  });

  loadFixture("program.v2.sample.json");
  const today = app.todayISO();
  sheet("RPE", () => app.openRpePicker("", "RPE 7", () => {}));
  sheet("another activity", () => app.openActivitySheet(today, null));
  sheet("removing a session", () => app.confirmRemoveSession());
  sheet("health data consent", () => app.openConsentSheet());
  {
    const v = { key: app.blocks()[0].key, title: "Sample", done: 1, planned: 4, status: "running" };
    sheet("starting a programme", () => app.openStart(v.key));
    sheet("stopping one", () => app.openStop(v));
    sheet("finishing one", () => app.openFinish(v));
  }
  page("the calendar", () => app.showRoute("calendar"));
  page("the programme", () => app.openProgrammePage());
  page("a planned session", () => app.openPlanSub("session", { block: app.blocks()[0].key, week: 1, day: app.PROGRAM.meta.days[0] }));
  page("a planned exercise", () => app.openPlanExercise(app.PROGRAM.exercises[0]));
  sheet("the start date", () => app.openStartDate());
  page("Account", () => app.showRoute("account"));
  const push = sandbox.TPPush.state; sandbox.TPPush.state = { support: "ok", on: true, busy: false, error: null };
  ["health", "fields", "appearance", "rest", "reminder", "plates"].forEach(sub => page(`Account · ${sub}`, () => app.showRoute("account", sub)));
  sandbox.TPPush.state = push;
  {
    const body = new El("div"), parts = { "#authBody": body };
    const ui = require("../js/auth-ui.js").createAuthUI(
      { ...app.document, querySelector: q => parts[q] || (parts[q] = new El("div")) },
      { getState: () => ({ status: "signed-out", user: null, owner: null, error: null }), subscribe: () => () => {}, signInWithGoogle(){} });
    ["sign-in", "recovery", "set-password"].forEach(mode => { ui.open(mode); check(`signing in · ${mode}`, body); });
  }
  assert(seen > 500, `${seen} controls read`);

  console.log("\na spoken name keeps up with its control");
  loadFixture("program.v2.sample.json");
  const ex = app.dayExercises()[0]; app.STATE.focus = 0; app.startSession();
  main(); app.renderHeader();
  const pip = pips()[0];
  is(spoken(pip), `Exercise 1: ${ex.name}, not started`, "an untouched exercise's number says so");
  assert(!pip.title, "and its name is not read a second time as a tooltip");
  const s = app.getSession();
  app.commitSet(Object.assign(app.entryFor(s, ex), { draft: { ...app.blankDraft(), load: "60", reps: "5", dirty: true } }), "", s);
  app.saveSession(s);
  is(spoken(pips()[0]), `Exercise 1: ${ex.name}, started`, "logging a set changes it");
  assert(pips()[0] === pip, "on the same button, which is never rebuilt");
  app.markDone(app.entryFor(s, ex)); app.saveSession(s);
  is(spoken(pip), `Exercise 1: ${ex.name}, finished`, "and so does finishing");
  assert(/^Week 1 · .*, .*\. Train a different week or day$/.test(attrOf("#ctxBtn")), "the header reads its own line, then what it does");

  app.VIEW = "list";
  const card = exCards()[1], rx = app.dayExercises()[1];
  assert(spoken(card).startsWith(`Open ${rx.name}, `) && spoken(card).includes(`${rx.sets} × ${rx.reps}`),
    "an exercise in the list says what is prescribed, not only its name");

  const waking = app.getSession(); waking.session.amPainOnWaking = "5"; app.saveSession(waking);
  app.SETTINGS.painOnWaking = true; app.SETTINGS.painLabel = "Knee";
  app.showRoute("calendar");
  const day = stubFor("#pageBody").findAll(n => n.getAttribute("aria-current") === "date");
  is(day.length, 1, "the calendar marks one day as today");
  assert(/knee pain on waking 5/.test(spoken(day[0])), "and a day with a pain mark says the score");

  const field = stubFor("#checkinHost"); app.VIEW = "list"; checkinCard();
  assert(names(field).includes("Knee pain on waking, 0 to 10"), "a score says its scale");

  sandbox.TPPrograms = sandbox.window.TPPrograms = { getState: () => ({ items: [{ id: "a", current: false }], activeId: "a" }), getActiveIdentity: () => ({ id: "a" }) };
  app.paintTabs(); is(attrOf("#tabProgramme"), "Programme, update available", "the dot on the Programme tab is spoken");
  sandbox.TPPrograms.getState = () => ({ items: [], activeId: "" });
  app.paintTabs(); is(attrOf("#tabProgramme"), "Programme", "and goes when the dot does");
  delete sandbox.TPPrograms; delete sandbox.window.TPPrograms;
  function attrOf(sel){ return stubFor(sel).getAttribute("aria-label"); }
}

console.log("\nwhen each programme started and ended: Now, Next and Past");
const placesTest = (async () => {
  const MON = "Day 1 (Mon) - Lower", TUE = "Day 2 (Tue) - Upper";
  const make = (name, weeks, more, schema) => ({ meta: { schema: schema || "tp-program-2", block: name, athlete: "Sample",
    athleteId: "sample", weeks, version: 1, days: [MON, TUE], ...more },
    exercises: [MON, TUE].flatMap((day, d) => Array.from({ length: schema ? 1 : weeks }, (_, i) => ({ id: `w${i + 1}d${d + 1}e1`,
      ...(schema ? {} : { week: i + 1 }), day, name: "Squat", sets: "1", reps: "5", load: "100", rpe: "RPE 7", tempo: "", rest: "",
      logHint: "", focus: "", progression: "" }))) });
  const monday = app.mondayOf(app.todayISO()), at = n => app.addDays(monday, n * 7);
  const old = make("Old v1 block", 4, {}, "tp-program-1"), cut = make("Cut short", 8), using = make("In use", 6);
  const logged = (program, week, day, date, more) => ["tp_sess_v1::" + date + "::" + day, JSON.stringify({ programKey: app.programKeyOf(program),
    block: program.meta.block, athlete: "Sample", week, day, date, status: "sealed", session: {},
    entries: { [`w${week}d1e1`]: { done: true, sets: [{ set: 1, load: "100", reps: "5" }] } }, ...more })];
  const row = (id, program, createdAt) => ({ id, payload: program, createdAt, updatedAt: createdAt });
  const names = list => list.map(p => p.program.meta.block);
  const brief = p => ({ now: p.now && p.now.program.meta.block, next: names(p.next), past: p.past.map(x => [x.program.meta.block, x.startDate, x.endDate, x.status]) });
  /* The account both phones share. */
  const coached = make("From the coach", 4, { startDate: at(5) }), stale = make("Never used", 4, { startDate: at(-30) }),
    undated = make("No date", 4), elsewhere = make("Trained elsewhere", 4);
  const account = { rows: new Map(), missing: false, library: [row("id-undated", undated, "2099-01-01T00:00:00Z"),
    row("id-coached", coached, "2026-01-01T00:00:00Z"), row("id-stale", stale, "2026-01-01T00:00:00Z"),
    row("id-using", using, "2026-02-01T00:00:00Z"), row("id-cut", cut, "2026-01-01T00:00:00Z"),
    row("id-old", old, "2026-01-01T00:00:00Z"), row("id-else", elsewhere, "2026-01-01T00:00:00Z")],
    sessions: [{ programId: "id-else", date: at(-40), week: 1 }, { programId: "id-old", date: at(-20), week: 1 },
      { programId: "id-cut", date: at(-10), week: 1 }, { programId: "id-using", date: at(-3), week: 1 }] };
  const gone = { error: { code: "PGRST205", message: "no table" } };
  const client = { from: () => ({
    select: async () => account.missing ? gone : { data: [...account.rows.values()].map(r => ({ ...r })), error: null },
    insert: rows => ({ select: async () => { if(account.missing) return gone; rows.forEach(r => account.rows.set(r.program_id, r)); return { data: rows, error: null }; } }),
    update: change => ({ eq: (_, id) => ({ lte: () => ({ select: async () => { Object.assign(account.rows.get(id), change); return { data: [], error: null }; } }) }) }) }) };
  const real = sandbox.TPProgrammeRecords;
  /* A phone: what is in its storage, and a store of its own. `boot` is a cold launch. */
  const phone = (cells, activeId) => {
    store.clear(); Object.entries(cells).forEach(([k, v]) => store.set(k, v));
    app.forgetProgram(); app.PROGRAM = null; app.APP.route = "home";
    const records = RECORDS.createRecordStore({ storage: sandbox.localStorage,
      auth: { getState: () => ({ status: "authenticated" }), _client: client } });
    records.arrange = RECORDS.arrange;
    records.init({ programmes: app.libraryRows, onMerged: app.recordsMerged });
    sandbox.TPProgrammeRecords = sandbox.window.TPProgrammeRecords = records;
    sandbox.TPPrograms = sandbox.window.TPPrograms = { library: () => account.library, isListed: () => true,
      getActiveIdentity: () => activeId ? { id: activeId } : null, getState: () => ({ status: "ready", items: [], activeId }) };
    sandbox.TPSessions = sandbox.window.TPSessions = { getState: () => ({ status: "ready", items: [], hasMore: true }),
      outline: async () => account.sessions, stage(){} };
    app.bootSurface();
    return records;
  };
  const offline = () => { sandbox.TPPrograms.library = () => []; sandbox.TPPrograms.isListed = () => false; };

  /* A phone as the live version leaves it. */
  const draftKey = `tp_early_v1::${app.addDays(monday, 1)}::${TUE}::${app.programKeyOf(using)}`;
  const phoneOne = Object.fromEntries([
    ["tp_program_v1", JSON.stringify(using)],
    ["tp_schedule_v1", JSON.stringify({ programKey: app.programKeyOf(using), anchorMonday: at(-3) })],
    ["tp_blocks_v1", JSON.stringify([{ anchorMonday: at(-20), program: old }, { anchorMonday: at(-10), program: cut }])],
    logged(old, 1, MON, at(-20), { programKey: undefined }), logged(cut, 1, MON, at(-10)), logged(using, 1, MON, at(-3)),
    logged(using, 4, MON, monday, { status: "open", entries: { w4d1e1: { sets: [{ set: 1, load: "100", reps: "5" }], draft: { load: "62,5", dirty: true } } } }),
    [draftKey, JSON.stringify({ programKey: app.programKeyOf(using), week: 4, day: TUE, entries: { w4d2e1: { draft: { load: "40", dirty: true } } } })]
  ]);
  const unchanged = () => Object.keys(phoneOne).filter(k => store.get(k) !== phoneOne[k]);
  const sorted = { now: "In use", next: ["From the coach", "No date"], past: [
    ["Cut short", at(-10), app.addDays(at(-3), -1), "stopped"], ["Old v1 block", at(-20), app.addDays(at(-16), -1), "ended"],
    ["Never used", "", "", "never-started"], ["Trained elsewhere", at(-40), app.addDays(at(-36), -1), "ended"]] };

  let one = phone(phoneOne, "id-using");
  offline();
  let p = app.programmePlaces();
  is(brief(p), { now: "In use", next: [], past: sorted.past.slice(0, 2) },
    "an upgraded phone with no signal sorts what it holds, a v1 programme included");
  is(Object.keys(p.now), ["key", "programId", "program", "startDate", "endDate", "plannedEnd", "stopReason", "status"],
    "a place carries the agreed fields");
  is([p.now.key, p.now.programId, p.now.startDate, p.now.endDate, p.now.plannedEnd, p.now.stopReason, p.now.status],
    [app.programKeyOf(using), "id-using", at(-3), "", app.addDays(at(3), -1), "", "running"], "with the one in use running");
  is(Object.keys(one.read().records).length, 3, "the records are stored without the network");
  is(unchanged(), [], "and no session, draft, programme or date on the phone was touched");

  one = phone(phoneOne, "id-using");
  await app.syncRecords(); await one.sync();
  p = app.programmePlaces();
  is([...p.past].map(x => x.program.meta.block).sort(), sorted.past.map(x => x[0]).sort(), "online, the whole account is sorted");
  is(brief({ ...p, past: p.past.filter(x => x.startDate) }), { ...sorted, past: sorted.past.filter(x => x[1]) }, "each where the ticket says");
  is([p.past.find(x => x.program.meta.block === "Never used").status, p.next[0].startDate, p.next[1].startDate], ["never-started", at(5), ""],
    "one never trained and planned for before is “never started”; a waiting one shows its planned date");
  is(unchanged(), [], "again without touching a session or a draft");
  is(account.rows.size, 5, "and everything but what is still waiting has a record in the account");
  const firstPhone = JSON.stringify(brief(p)), afterSort = Object.fromEntries(store);

  /* A new phone: signed in, nothing on it. */
  const two = phone({}, "");
  await app.syncRecords();
  is(JSON.stringify(brief(app.programmePlaces())), firstPhone, "a second phone agrees, with no programme of its own yet");
  app.sheetClose(); stubFor("#sheetBody").children = [];
  app.loadProgram(using);
  is([app.SCHEDULE.anchorMonday, stubFor("#sheetBody").children.length], [at(-3), 0],
    "using it there takes the start it already has, without asking");
  is(two.read().records[app.programKeyOf(using)], JSON.parse(afterSort.tp_programme_records_v1).records[app.programKeyOf(using)],
    "and changes nothing in the record");

  /* The start moves on the second phone. */
  sandbox.TPPrograms.getActiveIdentity = () => ({ id: "id-using" });
  app.setAnchorMonday(at(-2)); await two.sync();
  is(app.programmePlaces().past[0].endDate, app.addDays(at(-2), -1), "moving the start moves the end of the one it cut short");
  one = phone(afterSort, "id-using");
  await app.syncRecords();
  is([app.programmePlaces().now.startDate, app.SCHEDULE.anchorMonday, app.programmePlaces().past[0].endDate],
    [at(-2), at(-2), app.addDays(at(-2), -1)], "and the first phone follows, calendar included");
  is(Object.keys(phoneOne).filter(k => /^tp_(sess|early)/.test(k) && store.get(k) !== phoneOne[k]), [], "its sessions and draft as they were");

  /* An account whose database does not have the table. */
  account.missing = true; account.rows.clear();
  one = phone(phoneOne, "id-using");
  await app.syncRecords(); await one.sync();
  is([JSON.stringify(brief(app.programmePlaces())), one.getState().status], [firstPhone, "unavailable"],
    "an account without the new table is sorted the same, on the phone");
  account.missing = false;
  await one.sync();
  is(account.rows.size, 5, "and sends it all once the table is there");

  /* If the sessions cannot all be read, nothing is filed as never started. */
  account.rows.clear();
  one = phone(phoneOne, "id-using");
  sandbox.TPSessions.outline = async () => { throw new Error("Failed to fetch"); };
  await app.syncRecords();
  is([one.read().sorted, account.rows.size], [false, 0], "a sort that could not read every session waits for the next time");

  /* Programme actions as they are today. */
  one = phone(phoneOne, "id-using");
  await app.syncRecords();
  const wrong = make("Wrong file", 4), good = make("Next block", 4);
  sandbox.TPPrograms.getActiveIdentity = () => null;
  app.loadProgram(wrong); app.setAnchorMonday(monday);
  is([brief(app.programmePlaces()).now, app.programmePlaces().past[0].endDate], ["Wrong file", app.addDays(monday, -1)],
    "using another programme puts it in Now, and the one before ends the day before");
  is(app.undoStart(app.programKeyOf(wrong)), true, "a start with nothing logged in it can be undone");
  is([brief(app.programmePlaces()).now, app.programmePlaces().now.endDate, app.SCHEDULE.anchorMonday], ["In use", "", at(-3)],
    "which puts the first one back in Now, as it was");
  app.loadProgram(good); app.setAnchorMonday(at(1));
  p = app.programmePlaces();
  is([p.now.program.meta.block, p.now.endDate, p.next[0].program.meta.block, p.next[0].startDate], ["In use", "", "Next block", at(1)],
    "a future start leaves the current one in Now until then");
  app.setAnchorMonday(monday);
  is(brief(app.programmePlaces()).now, "Next block", "and bringing it forward starts it");
  app.clearCachedProgram();
  is([app.programmePlaces().now, app.programmePlaces().past[0].program.meta.block], [null, "In use"],
    "removing a programme leaves none in Now, and the trained one before it in Past");
  is(Object.keys(phoneOne).filter(k => /^tp_(sess|early)/.test(k) && store.get(k) !== phoneOne[k]), [], "and through all of it no session or draft changed");

  /* The sample is its own world. */
  one = phone(phoneOne, "id-using");
  await app.syncRecords();
  const kept = store.get("tp_programme_records_v1");
  app.SAMPLE_PROGRAM = make("Sample", 4); await app.openSampleWorkout();
  p = app.programmePlaces();
  is([p.now.program.meta.block, p.next.length, p.past.length, store.get("tp_programme_records_v1")], ["Sample", 0, 0, kept],
    "the sample shows only itself and never writes a record");

  app.SAMPLE_PROGRAM = null;
  ["TPPrograms", "TPSessions"].forEach(k => { delete sandbox[k]; delete sandbox.window[k]; });
  sandbox.TPProgrammeRecords = sandbox.window.TPProgrammeRecords = real;
  store.clear(); app.forgetProgram();
})();

const removeTest = placesTest.then(async () => {
  console.log("\nremoving a programme keeps what was logged in it");
  const MON = "Day 1 (Mon) - Lower", monday = app.mondayOf(app.todayISO()), page = stubFor("#pageBody");
  const make = (name, startDate) => ({ meta: { schema: "tp-program-2", block: name, athlete: "Sample", athleteId: "sample",
    weeks: 4, version: 1, days: [MON], startDate }, exercises: [1, 2, 3, 4].map(week => ({ id: `w${week}d1e1`, week, day: MON,
    name: "Squat", sets: "1", reps: "5", load: "100", rpe: "RPE 7", tempo: "", rest: "", logHint: "", focus: "", progression: "" })) });
  const using = make("In use"), next = make("Next one", app.addDays(monday, 70)), before = make("Before");
  const row = (id, payload) => ({ id, payload, createdAt: "2026-01-01T00:00:00Z" });
  let rows = [row("u", using), row("n1", next), row("n2", next), row("b", before)];
  sandbox.TPPrograms = sandbox.window.TPPrograms = { library: () => rows, isListed: () => true, getActiveIdentity: () => ({ id: "u" }),
    getState: () => ({ status: "ready", activeId: "u", items: [] }),
    remove: async id => { rows = rows.filter(r => r.id !== id); app.repaintProgrammes(); return { ok: true }; } };
  app.APP.source = "personal"; app.loadProgram(before); app.setAnchorMonday(app.addDays(monday, -42));
  app.applyClaim(1, MON); app.startSession();
  app.loadProgram(using); app.setAnchorMonday(monday); app.sheetClose();
  const sessions = () => JSON.stringify([...store.entries()].filter(([k]) => /^tp_(sess|early)_v1/.test(k))), was = sessions();
  const confirm = sandbox.window.confirm; sandbox.window.confirm = () => true;
  const tap = re => buttonOf(page, re).onclick();
  app.openProgrammePage(); tap(/^Next/); tap(/^Remove programme$/);
  for(let i = 0; i < 9; i++) await null;
  is(rows.map(r => r.id), ["u", "b"], "a programme imported twice goes in one tap");
  assert(/Nothing waiting/.test(page.text) && sessions() === was, "the screen follows, and no session is touched");
  tap(/^Past/); page.findAll(n => n.classList.contains("mrow"))[0].onclick();
  assert(/Before/.test(page.text) && !buttonOf(page, /^Remove/), "one trained on this phone stays, because its sessions read against it");
  sandbox.window.confirm = confirm;
  delete sandbox.TPPrograms; delete sandbox.window.TPPrograms; store.clear(); app.forgetProgram();
});

/* The real programme store and record store, over one account that several phones share. A phone
   is its storage: `boot` is a cold launch of it, with or without signal. */
const startTest = removeTest.then(async () => {
  console.log("\nstart, stop and finish a programme, and take it back");
  const { createProgramStore } = require("../js/program-store.js");
  const realToday = app.todayISO, realRecords = sandbox.TPProgrammeRecords, page = stubFor("#pageBody"), body = stubFor("#sheetBody");
  const on = iso => { app.todayISO = () => iso; };
  const settle = async () => { for(let i = 0; i < 60; i++) await null; };
  const MON = "Day 1 (Mon) - Lower", WED = "Day 2 (Wed) - Upper";
  const make = (name, weeks, more, days = [MON, WED]) => { const v1 = more && more.schema === "tp-program-1";
    return { meta: { schema: "tp-program-2", block: name, athlete: "Sample", athleteId: "sample", weeks, version: 1, days, ...more },
      exercises: Array.from({ length: v1 ? 1 : weeks }, (_, w) => days.map((day, d) => ({ id: `w${w + 1}d${d + 1}e1`, ...(v1 ? {} : { week: w + 1 }), day,
        name: name + " lift", sets: "1", reps: "5", load: "100", rpe: "RPE 7", tempo: "", rest: "", logHint: "", focus: "", progression: "" }))).flat() }; };
  const world = (programs, sessions = []) => ({ programs: programs.map(([id, payload], i) => ({ id, payload, revision: 1, title: payload.meta.block,
    created_at: `2026-01-0${i + 1}T00:00:00Z`, updated_at: `2026-01-0${i + 1}T00:00:00Z`, deleted_at: null })), records: new Map(), reasons: new Map(), reasonCalls: 0, sessions: [...sessions] });
  let net = true, account = null, programs = null, records = null, reasons = null;
  const clientOf = acc => {
    const down = { data: null, error: { code: "network_error", message: "Failed to fetch" } }, answer = f => async () => net ? f() : down;
    const noTable = { data: null, error: { code: "PGRST205", message: "no table" } }, kept = f => answer(() => acc.missing ? noTable : f());
    const copy = r => JSON.parse(JSON.stringify(r));
    return { from: table => {
      if(table === "missed_reasons"){
        const at = r => r.program_id + "#" + r.week, call = f => { acc.reasonCalls++; return acc.noReasons ? noTable : f(); };
        return { select: answer(() => call(() => ({ data: [...acc.reasons.values()].map(copy), error: null }))),
          insert: rows => ({ select: answer(() => call(() => { rows.forEach(r => acc.reasons.set(at(r), copy(r))); return { data: copy(rows), error: null }; })) }),
          update: change => { const q = {}; q.eq = (k, v) => { q[k] = v; return q; };
            q.lte = (_, when) => ({ select: answer(() => call(() => { const r = acc.reasons.get(at(q)); if(!r || r.changed_at > when) return { data: [], error: null };
              Object.assign(r, change); return { data: [copy(r)], error: null }; })) }); return q; } };
      }
      if(table === "programme_records") return {
        select: kept(() => ({ data: [...acc.records.values()].map(copy), error: null })),
        insert: rows => ({ select: kept(() => { rows.forEach(r => acc.records.set(r.program_id, copy(r))); return { data: copy(rows), error: null }; }) }),
        update: change => ({ eq: (_, id) => ({ lte: (_, at) => ({ select: kept(() => {
          const r = acc.records.get(id); if(!r || r.changed_at > at) return { data: [], error: null };
          Object.assign(r, change); return { data: [copy(r)], error: null }; }) }) }) }) };
      return { select: () => ({ is: () => ({ order: answer(() => ({ data: acc.programs.filter(r => !r.deleted_at).map(copy), error: null })) }) }),
        insert: value => ({ select: () => ({ single: answer(() => { const r = { ...copy(value), revision: 1, created_at: "2026-07-01T00:00:00Z",
          updated_at: "2026-07-01T00:00:00Z", deleted_at: null }; acc.programs.push(r); return { data: copy(r), error: null }; }) }) }),
        update: change => { const q = { eq: () => q, is: () => q, select: () => q, maybeSingle: answer(() => ({ data: null, error: null })) };
          q.eq = (k, v) => { if(k === "id") q.id = v; return q; };
          q.maybeSingle = answer(() => { const r = acc.programs.find(x => x.id === q.id); Object.assign(r, change); return { data: { id: r.id }, error: null }; });
          return q; } };
    } };
  };
  const save = () => Object.fromEntries(store);
  const boot = async (cells, day, signal = true) => {
    await settle(); on(day); net = signal; store.clear();   /* the last phone's own writes first: they share one storage */ Object.entries(cells).forEach(([k, v]) => store.set(k, v)); stubFor("#toast").textContent = "";
    const auth = { _client: clientOf(account), canAccessCached: () => true, subscribe(f){ this.tell = f; return () => {}; },
      getState: () => ({ status: net ? "authenticated" : "offline-owner" }) };
    ["TPPrograms", "TPSessions"].forEach(k => { delete sandbox[k]; delete sandbox.window[k]; });
    app.sheetClose(); body.children = []; app.forgetProgram(); app.PROGRAM = null; app.APP.source = null; app.APP.sub = null; app.APP.route = "home"; app.invalidateSessionIndex();
    app.SETTINGS = { ...app.SET_DEFAULTS }; app.ACCOUNT_SETTINGS = { values: {}, at: {} };
    records = RECORDS.createRecordStore({ storage: sandbox.localStorage, auth }); records.arrange = RECORDS.arrange;
    records.init({ programmes: app.libraryRows, onMerged: app.recordsMerged });
    sandbox.TPProgrammeRecords = sandbox.window.TPProgrammeRecords = records;
    reasons = REASONS.createReasonStore({ storage: sandbox.localStorage, auth }); reasons.init({ programmes: app.libraryRows, onMerged: app.paintReasons });
    sandbox.TPMissedReasons = sandbox.window.TPMissedReasons = reasons;
    sandbox.TPSessions = sandbox.window.TPSessions = { stage(){}, getState: () => ({ status: net ? "ready" : "offline", items: [], hasMore: false }),
      outline: async () => { if(!net) throw new Error("Failed to fetch"); return JSON.parse(JSON.stringify(account.sessions)); } };
    programs = createProgramStore({ auth, storage: sandbox.localStorage, randomUUID: () => "new-" + (account.programs.length + 1) });
    sandbox.TPPrograms = sandbox.window.TPPrograms = programs;
    programs.init({ getCachedProgram: app.cachedProgram, onActivate: app.loadProgram, onClearActive: app.clearCachedProgram });
    app.bootSurface();
    if(net){ await programs.refresh(); await app.syncRecords(); await records.sync(); await settle(); }
  };
  const sync = async () => { await app.syncRecords(); await records.sync(); await settle(); };
  const key = p => app.programKeyOf(p), name = p => p && p.program.meta.block;
  const now = () => name(app.programmePlaces().now), next = () => app.programmePlaces().next.map(name), past = () => app.programmePlaces().past.map(name);
  const place = p => app.placeOf(key(p)), held = () => app.PROGRAM && app.PROGRAM.meta.block;
  const btn = re => buttonOf(page, re), sheet = re => sheetButton(re), words = () => stubFor("#sheetTitle").text + " " + stubFor("#sheetCopy").text + " " + body.text;
  const tab = re => { app.openProgrammePage(); if(re) btn(re).onclick(); };
  const L = iso => app.fmtDateLong(iso);   /* the sheets follow the phone's locale */
  const choices = () => body.findAll(n => n.classList.contains("dayitem")).map(n => n.text);
  const logs = () => [...store.entries()].filter(([k]) => /^tp_(sess|early)_v1/.test(k)).sort().join("\n");
  const logged = (p, week, day, date, draft) => ["tp_sess_v1::" + date + "::" + day, JSON.stringify({ programKey: key(p), block: p.meta.block, athlete: "Sample",
    week, day, date, status: draft ? "open" : "sealed", session: {}, entries: { [`w${week}d${day === MON ? 1 : 2}e1`]: { done: !draft, sets: [{ set: 1, load: "100", reps: "5" }],
      ...(draft ? { draft: { load: "62,5", dirty: true } } : {}) } } })];
  /* Trained since Mon 1 June, last on Wed 1 July. Wed 8 July is in its week 6, with nothing logged that week. */
  const WEEK6 = "2026-07-06", TODAY = "2026-07-08";
  const phoneOf = (p, id = "a", logs = [logged(p, 1, MON, "2026-06-01"), logged(p, 5, WED, "2026-07-01", true)], anchor = "2026-06-01") => Object.fromEntries([
    ["tp_program_v1", JSON.stringify(p)], ["tp_schedule_v1", JSON.stringify({ programKey: key(p), anchorMonday: anchor })],
    ["tp_active_program_v1", JSON.stringify({ id, revision: 1, pending: false })], ...logs]);
  const trainedA = [{ programId: "a", date: "2026-06-01", week: 1 }, { programId: "a", date: "2026-07-01", week: 5 }];

  for(const schema of ["tp-program-2", "tp-program-1"]){
    const v = schema.slice(-1), A = make("Alpha", 10, { schema }), B = make("Bravo", 4, { schema, startDate: "2026-07-20" });
    const set = async (day = TODAY, signal = true) => { account = world([["a", A], ["b", B]], trainedA); await boot(phoneOf(A), day, signal); };

    /* A start picked for later. */
    await set(); let was = logs();
    tab(/^Next/); btn(/^Start$/).onclick();
    is(choices(), [L(WEEK6) + "this week", L("2026-07-13"), L("2026-07-20") + "your coach's date"], `v${v}: Start asks which Monday is week 1`);
    is(body.find(n => n.getAttribute("aria-pressed") === "true").text, L("2026-07-20") + "your coach's date", "with the coach's date already chosen");
    assert(words().includes("This ends “Alpha” early, on " + L("2026-07-19")), "and says it ends the current one early, and on which date");
    sheet(new RegExp("^Start on " + L("2026-07-20") + "$")).onclick();
    is([now(), next(), held()], ["Alpha", ["Bravo"], "Alpha"], "a future start leaves the current one in Now");
    assert(/Starts Mon 20 Jul/.test(page.text) && btn(/^Change start date$/), "the next one says when it starts");
    tab(); assert(/ends Sun 19 Jul/.test(page.text), "and the current one when it ends");
    is([app.scheduleForDate("2026-07-15"), app.blockForDate("2026-07-20").program.meta.block], [{ week: 7, day: WED }, "Bravo"],
      "the calendar has the old one until then, and the new one from that Monday");
    await sync(); const picked = save();

    await boot(picked, "2026-07-20", false);
    is([now(), held(), app.SCHEDULE.anchorMonday], ["Bravo", "Bravo", "2026-07-20"], "opened offline on that Monday, after days closed, it has started");
    is([place(A).endDate, place(A).status], ["2026-07-19", "stopped"], "and the one before ended the day before");
    is(logs(), was, "with every session and typed draft as it was");
    assert(/Bravo/.test(stubFor("#homeBody").text) && /Alpha lift/.test(JSON.stringify(app.blocks()[0].program)), "Today is the new one, and old dates still read their own");
    tab(); assert(!!btn(/^Undo start$/), "it can be undone there and then, still offline");
    btn(/^Undo start$/).onclick();
    is([now(), held(), next(), app.SCHEDULE.anchorMonday, place(A).endDate, logs() === was], ["Alpha", "Alpha", ["Bravo"], "2026-06-01", "", true],
      "which brings the old one back with its dates and sessions");
    app.showRoute("home"); is(now(), "Alpha", "and does not start the new one again by itself");

    /* The app is open across that midnight. */
    await boot(picked, "2026-07-19"); app.gotoDate("2026-07-19", "home"); is(held(), "Alpha", "the day before, nothing has changed");
    on("2026-07-20"); app.refreshToday(); is(held(), "Alpha", "a date left open over midnight is not disturbed");
    app.showRoute("home"); is([held(), now()], ["Bravo", "Bravo"], "the switch comes when it is left");

    /* Starting now, and undoing it. */
    await set(); was = logs(); const before = save();
    tab(/^Next/); btn(/^Start$/).onclick(); body.findAll(n => n.classList.contains("dayitem"))[0].onclick();
    assert(words().includes("This ends “Alpha” early, on " + L("2026-07-05")), "starting this week names the day the old one ends");
    is([now(), held()], ["Alpha", "Alpha"], "before it does anything");
    sheet(/^Start now$/).onclick(); await settle();
    is([now(), held(), place(A).endDate, logs() === was], ["Bravo", "Bravo", "2026-07-05", true], "then it starts, and ends the old one on that day");
    btn(/^Undo start$/).onclick(); await settle();
    is([now(), next(), held(), logs() === was], ["Alpha", ["Bravo"], "Alpha", true], "Undo puts both back");
    is(["tp_program_v1", "tp_schedule_v1", "tp_active_program_v1"].filter(k => store.get(k) !== before[k]), [], "exactly as the phone had them");

    /* Once a session is logged in it, it stays. */
    tab(/^Next/); btn(/^Start$/).onclick(); body.findAll(n => n.classList.contains("dayitem"))[0].onclick(); sheet(/^Start now$/).onclick();
    app.gotoDate(TODAY, "home"); app.applyClaim(1, WED); app.startSession(); app.showRoute("home"); tab();
    is([!!btn(/^Undo start$/), app.undoStart(key(B)), now()], [false, false, "Bravo"], "a start with a session logged in it cannot be undone");
  }

  const A = make("Alpha", 10), B = make("Bravo", 4, { startDate: "2026-07-20" });
  const set = async (day = TODAY, cells) => { account = world([["a", A], ["b", B]], trainedA); await boot(cells || phoneOf(A), day); };
  const start = (re, i) => { tab(re || /^Next/); btn(/^(Start|Change start date)$/).onclick();
    if(i != null) body.findAll(n => n.classList.contains("dayitem"))[i].onclick(); sheet(/^Start (now|on)/).onclick(); };

  /* The week check. */
  account = world([["a", A], ["b", B]], trainedA);
  await boot(phoneOf(A, "a", [logged(A, 6, MON, WEEK6)]), TODAY); tab(/^Next/); btn(/^Start$/).onclick();
  is(choices()[0], L("2026-07-13"), "a week with a session logged in the current one is not offered");
  is(app.startProgramme(key(B), WEEK6), false, "nor taken"); app.sheetClose();
  account = world([["a", A], ["b", B]], [...trainedA, { programId: "a", date: "2026-07-07", week: 6 }]);
  await boot(phoneOf(A), TODAY); const knows = save(); await boot(knows, TODAY, false);
  tab(/^Next/); btn(/^Start$/).onclick();
  is(choices()[0], L("2026-07-13"), "nor one logged on another phone, with no signal"); app.sheetClose();
  await set(); tab(/^Next/); btn(/^Start$/).onclick(); await settle(); body.findAll(n => n.classList.contains("dayitem"))[0].onclick();
  account.sessions.push({ programId: "a", date: TODAY, week: 6 }); await app.refreshOutline(true); sheet(/^Start now$/).onclick();
  is([now(), choices()[0]], ["Alpha", L("2026-07-13")], "one logged on another phone while the sheet was open stops it, and asks again"); app.sheetClose();
  await set(); app.gotoDate(TODAY, "home"); app.applyClaim(6, WED); app.startSession(); app.showRoute("home");
  app.loadProgram(B); app.openStartDate(); body.find(n => n.tagName === "INPUT").value = WEEK6; sheet(/^Change start date$/).onclick();
  is(app.SCHEDULE.anchorMonday, "2026-07-20", "and the Start date row cannot move it there either");

  /* Replacing one nobody has trained. */
  account = world([["a", A], ["b", B]], []); await boot(phoneOf(A, "a", []), TODAY); const clean = save();
  tab(/^Next/); btn(/^Start$/).onclick(); body.findAll(n => n.classList.contains("dayitem"))[0].onclick();
  assert(/This replaces “Alpha”, which has nothing logged in it/.test(words()), "one with nothing logged is replaced, not ended"); sheet(/^Start now$/).onclick();
  is([now(), past(), place(A).status], ["Bravo", ["Alpha"], "never-started"], "as one that never started"); await sync();
  const swapped = save(); await boot(clean, TODAY); tab();
  is([now(), !!btn(/^Undo start$/)], ["Bravo", false], "another phone does not know its dates, so cannot undo that");
  await boot(swapped, TODAY); tab(); btn(/^Undo start$/).onclick();
  is([now(), held(), next(), app.SCHEDULE.anchorMonday], ["Alpha", "Alpha", ["Bravo"], "2026-06-01"], "the phone it was done on puts it back with its start");

  /* Changing and cancelling a picked start, and replacing it with another. */
  const C = make("Charlie", 4);
  account = world([["a", A], ["b", B], ["c", C]], trainedA); await boot(phoneOf(A), TODAY);
  app.startProgramme(key(B), "2026-07-20"); app.openStart(key(B)); body.findAll(n => n.classList.contains("dayitem"))[1].onclick(); sheet(/^Start on/).onclick();
  is([place(B).startDate, app.blocks().map(b => b.sched.anchorMonday)], ["2026-07-13", ["2026-06-01", "2026-07-13"]], "a picked start can be changed");
  app.openStart(key(C)); body.findAll(n => n.classList.contains("dayitem"))[2].onclick();
  assert(words().includes("“Bravo” will no longer start on " + L("2026-07-13")), "starting a third one says what it replaces"); sheet(/^Start on/).onclick();
  is(app.blocks().map(b => b.program.meta.block), ["Alpha", "Charlie"], "and only one is ever picked");
  tab(); app.TPProgrammeUI.show("next", key(C)); app.repaintProgrammes(); btn(/^Cancel this start$/).onclick();
  is([app.blocks().length, next().length, now()], [1, 2, "Alpha"], "a picked start can be cancelled");
  app.startProgramme(key(C), "2026-07-13"); const agreed = sandbox.window.confirm; sandbox.window.confirm = () => true;
  await app.removeProgramme(key(C)); sandbox.window.confirm = agreed;
  is([app.blocks().length, next()], [1, ["Bravo"]], "and removing it takes it off the calendar too");

  await set(); app.startProgramme(key(B), "2026-07-13"); app.gotoDate("2026-07-13", "calendar"); app.startSession(); app.showRoute("home"); let was = logs();
  tab(); app.TPProgrammeUI.show("next", key(B)); app.repaintProgrammes(); btn(/^Cancel this start$/).onclick(); app.gotoDate("2026-07-13", "calendar");
  is([app.dayExercises()[0].name, logs() === was], ["Bravo lift", true], "a session logged ahead in one that is cancelled still reads its own programme");

  /* Stop here, with the health-data consent in force. */
  const consent = sandbox.TPConsent.decision, terms = more => { sandbox.TPConsent.decision = { ...consent, action: "given", version: 1, ...more }; }; terms();
  await set(); was = logs(); tab();
  assert(!btn(/^Finish programme$/), "before the last week there is no Finish");
  btn(/^Stop here$/).onclick(); const date = () => body.find(n => n.tagName === "INPUT");
  assert(/Stop “Alpha” here\?.*ends the programme early/.test(words()) && /Only you and your coach can see the reason/.test(words()), "Stop asks, says it ends early, and who sees the reason");
  is([date().value, date().getAttribute("min"), date().getAttribute("max")], [TODAY, "2026-07-01", "2026-08-09"], "today, between the last session and the planned end");
  for(const bad of ["2026-06-30", "2026-08-10", ""]){ date().value = bad; if(bad) sheet(/^Stop here$/).onclick(); is(now(), "Alpha", `an end on “${bad}” is refused`); }
  date().value = "2026-07-04"; sheet(/^Ill or hurt$/).onclick(); sheet(/^Stop here$/).onclick(); await settle();
  is([now(), past(), place(A).endDate, place(A).stopReason, logs() === was], [undefined, ["Alpha"], "2026-07-04", "Ill or hurt", true], "it goes to Past with its date and reason");
  is(account.records.get("a").stop_reason, "Ill or hurt", "saved to the account");
  app.showRoute("home"); assert(/Nothing running/.test(stubFor("#homeBody").text) && !/Start session|Week 6|Log .* late/.test(stubFor("#homeBody").text), "Today says nothing is running, and offers nothing from it");
  is([app.scheduleForDate("2026-07-13"), app.programmeNews().kind], [null, "none"], "nor does the calendar");
  const stopped = save(); await boot(stopped, "2026-07-13", false);
  is([now(), held()], [undefined, "Alpha"], "it stays stopped after a restart, with no signal");
  tab(/^Past/); btn(/^Undo, put it back in Now$/).onclick();
  is([now(), place(A).endDate, app.scheduleForDate("2026-07-13"), logs() === was], ["Alpha", "", { week: 7, day: MON }, true], "Undo under the row in Past puts it back as it was");
  await boot(stopped, TODAY); start(null, 0); await settle(); tab(/^Past/);
  is([now(), !!btn(/^Undo, put/), place(A).endDate, place(A).stopReason], ["Bravo", false, "2026-07-04", "Ill or hurt"], "once another has started, the stop stands");
  tab(); btn(/^Undo start$/).onclick();
  is([now(), past(), place(A).endDate, place(A).stopReason], [undefined, ["Alpha"], "2026-07-04", "Ill or hurt"], "and undoing that start leaves it stopped");

  /* An end still to come. */
  await set(); tab(); btn(/^Stop here$/).onclick(); date().value = "2026-07-12"; sheet(/^Stop here$/).onclick();
  assert(now() === "Alpha" && /ends Sun 12 Jul/.test(page.text) && btn(/^Keep going, don’t stop$/), "an end still to come leaves it in Now until then");
  const ending = save(); btn(/^Keep going/).onclick(); is(place(A).endDate, "", "and can be taken back");
  await boot(ending, "2026-07-13", false); is([now(), past()], [undefined, ["Alpha"]], "the day after, it is in Past by itself");

  /* The reason needs the health-data consent, which covers it as it stands. */
  const openPast = () => { tab(/^Past/); page.findAll(n => n.classList.contains("mrow"))[0].onclick(); };
  for(const [why, more] of [["consent declined", { action: "declined" }], ["consent withdrawn", { action: "withdrawn" }], ["no answer", null]]){
    await set(); if(more) terms(more); else sandbox.TPConsent.decision = null;
    tab(); btn(/^Stop here$/).onclick();
    assert(!sheet(/^(New programme needed|Ill or hurt|Travelling|Other)$/) && !/reason/i.test(words()), `with ${why} no reason is asked for`);
    sheet(/^Stop here$/).onclick(); await settle();
    is([now(), place(A).endDate, place(A).stopReason, account.records.get("a").stop_reason], [undefined, TODAY, "", ""], "and stopping works without one");
    account.records.set("a", { ...account.records.get("a"), stop_reason: "Ill or hurt", changed_at: "2099-01-01T00:00:00.000Z" }); await sync(); openPast();
    assert(!/hurt|reason/i.test(page.text), "one that arrives from the account is not shown");
  }
  terms(); app.repaintProgrammes(); assert(/Reason: Ill or hurt/.test(page.text), "with consent it is");
  const may = sandbox.TPAuth.canAccessCached; sandbox.TPAuth.canAccessCached = () => false; is(app.reasonAllowed(), false, "never signed out"); sandbox.TPAuth.canAccessCached = may;
  await set(); tab(); btn(/^Stop here$/).onclick(); sheet(/^Travelling$/).onclick(); terms({ action: "withdrawn" }); sheet(/^Stop here$/).onclick();
  is(place(A).stopReason, "", "nor is one stored if consent goes while the sheet is open");
  sandbox.TPConsent.decision = consent;

  /* All weeks done. */
  await set("2026-08-12"); tab(); was = logs();
  assert(now() === "Alpha" && /All weeks done/.test(page.text) && !btn(/^Stop here$/), "after its last week it stays in Now");
  btn(/^Finish programme$/).onclick(); assert(/You did 1 of 20 sessions/.test(words()), "Finish says what was done"); sheet(/^Finish programme$/).onclick();
  is([now(), place(A).endDate, place(A).status, logs() === was], [undefined, "2026-08-09", "ended", true], "and ends it on its last planned day");
  tab(/^Past/); page.findAll(n => n.classList.contains("mrow"))[0].onclick(); btn(/^Undo, put it back in Now$/).onclick();
  is([now(), place(A).endDate], ["Alpha", ""], "Undo is on its own page too");
  tab(/^Next/); btn(/^Start$/).onclick(); assert(/“Alpha” moves to Past now/.test(words()) && !/early/.test(words()), "starting the next one then ends nothing early"); app.sheetClose();

  /* A programme in order has no planned end: it is over when nothing is left. */
  const O = make("Any day", 1, {}, ["Day 1 - Lower", "Day 2 - Upper"]);
  account = world([["o", O]], []); await boot(phoneOf(O, "o", [logged(O, 1, "Day 1 - Lower", "2026-07-06")], WEEK6), TODAY); app.setRunInOrder(key(O), true); tab();
  btn(/^Stop here$/).onclick(); is([date().getAttribute("min"), date().getAttribute("max")], ["2026-07-06", TODAY], "in order, today is the latest end"); app.sheetClose();
  app.gotoDate(TODAY, "home"); app.applyClaim(1, "Day 2 - Upper"); app.startSession(); app.showRoute("home"); tab();
  btn(/^Finish programme$/).onclick(); sheet(/^Finish programme$/).onclick();
  is([now(), place(O).endDate, place(O).status], [undefined, TODAY, "ended"], "and with every session done it can be finished");

  /* Two phones. */
  await set(); const one = phoneOf(A); let first = save(); await boot(one, TODAY); start(null, 0); await sync(); first = save();
  await boot(one, TODAY); let second = save();
  is([now(), held(), place(A).endDate], ["Bravo", "Alpha", "2026-07-05"], "a start on one phone is in Now on the other");
  tab(); assert(!!btn(/^Use on this device$/) && btn(/^Undo start$/), "which offers to use it there, or to undo it");
  app.showRoute("home"); assert(/running on another device/.test(stubFor("#homeBody").text) || !/Alpha lift/.test(stubFor("#homeBody").text), "and Today does not offer the ended one");
  tab(); btn(/^Undo start$/).onclick(); await sync();
  is([now(), held(), place(A).endDate], ["Alpha", "Alpha", ""], "undone there, the old one is back");
  await boot(first, TODAY); is([now(), held(), next()], ["Alpha", "Alpha", ["Bravo"]], "and the first phone follows, without a tap");
  await boot(one, TODAY); start(null, 0); await sync(); first = save(); await boot(second, TODAY); tab(); btn(/^Use on this device$/).onclick();
  is([held(), app.SCHEDULE.anchorMonday, place(A).endDate], ["Bravo", WEEK6, "2026-07-05"], "used on the second phone, it has the start it was given");
  account.sessions.push({ programId: "b", date: TODAY, week: 1 }); await boot(first, TODAY); tab();
  is(!!btn(/^Undo start$/), false, "a session logged on one phone ends the undo on the other");
  const told = save(); await boot(told, TODAY, false); tab(); is(!!btn(/^Undo start$/), false, "with no signal as well");

  await set(); start(); await sync(); await boot(one, TODAY); second = save();
  is([next(), held()], [["Bravo"], "Alpha"], "a start picked on one phone is waiting on the other"); await boot(second, "2026-07-20", false);
  is([held(), now()], ["Bravo", "Bravo"], "and arrives there too, offline");
  await set(); tab(); btn(/^Stop here$/).onclick(); sheet(/^Stop here$/).onclick(); await sync(); await boot(one, TODAY); tab(/^Past/);
  is([now(), !!btn(/^Undo, put/)], [undefined, true], "a stop reaches the other phone, which can undo it");

  /* A coach's update is not a start. */
  await set(); app.startProgramme(key(B), "2026-07-20"); await sync(); const dates = store.get("tp_programme_records_v1");
  [[A, "a"], [B, "b"]].forEach(([p, id]) => Object.assign(account.programs.find(r => r.id === id), { revision: 2, payload: { ...p, meta: { ...p.meta, version: 2, startDate: "2026-07-27" } } }));
  await programs.refresh(); await sync(); tab(); btn(/^Use the update$/).onclick(); await settle();
  is([app.PROGRAM.meta.version, now(), store.get("tp_programme_records_v1") === dates, app.SCHEDULE.anchorMonday], [2, "Alpha", true, "2026-06-01"], "taking a coach's update ends nothing and moves no date");
  is(app.blocks().find(b => b.waiting).program.meta.version, 2, "the one waiting is kept up to date for its first day");
  const updated = save(); await boot(updated, "2026-07-20", false); is([app.PROGRAM.meta.version, app.SCHEDULE.anchorMonday], [2, "2026-07-20"], "and starts on the day the athlete picked");

  /* An untaken update survives an undo. */
  await set(); account.programs[0].revision = 2; account.programs[0].payload = { ...A, meta: { ...A.meta, version: 2 } }; await programs.refresh(); await sync();
  start(null, 0); btn(/^Undo start$/).onclick(); tab();
  is([app.PROGRAM.meta.version, !!btn(/^Use the update$/)], [1, true], "undoing a start does not take an update the athlete had not");

  /* Never started, and nothing running. */
  const N = make("Never", 4, { startDate: "2026-03-02" });
  account = world([["a", A], ["n", N]], trainedA); await boot(phoneOf(A), TODAY);
  is(place(N).status, "never-started", "(one planned long ago and never trained)");
  tab(/^Past/); page.findAll(n => n.classList.contains("mrow")).find(n => /Never/.test(n.text)).onclick(); btn(/^Start$/).onclick();
  assert(!choices().some(c => c.includes(L("2026-03-02"))), "a coach's date that has passed is not offered"); sheet(/^Start now$/).onclick();
  is([now(), held()], ["Never", "Never"], "a Past one marked never started can be started"); btn(/^Undo start$/).onclick();
  is([now(), place(N).status], ["Alpha", "never-started"], "and undone, back to where it was");
  await set(); await boot(stopped, TODAY); tab(/^Past/); page.findAll(n => n.classList.contains("mrow")).find(n => /Alpha/.test(n.text)).onclick(); assert(!btn(/^Start$/), "one that was trained cannot be started again");

  account = world([], []); await boot({}, TODAY); const added = app.acceptProgramImport(B, true); await added;
  is([now(), next(), held()], [undefined, ["Bravo"], null], "an imported programme waits in Next");
  app.showRoute("home"); assert(/Start your next programme/.test(stubFor("#homeBody").text), "which Today says");
  start(); is([held(), app.nextScheduled(TODAY) && app.nextScheduled(TODAY).date], ["Bravo", "2026-07-20"], "a first one picked for later is on the phone at once");
  app.showRoute("home"); assert(stubFor("#homeBody").text.includes("Nothing running“Bravo” starts " + L("2026-07-20")), "with its first day on Today");
  account = world([], []); await boot({}, TODAY, false); await app.acceptProgramImport(B, true); start(null, 0); const unsent = save();
  is([now(), held()], ["Bravo", "Bravo"], "added and started with no signal"); await boot(unsent, TODAY);
  is([account.programs.length, account.records.size, now()], [1, 1, "Bravo"], "it reaches the account once there is one");

  /* The account has no table for the records yet: all of it works, kept on the phone alone. */
  {
    account = world([["a", A], ["b", B]], trainedA); account.missing = true; await boot(phoneOf(A), TODAY); was = logs();
    const again = async (day = TODAY, signal = true) => { await sync(); await boot(save(), day, signal); tab(); };
    const quiet = () => records.getState().status === "unavailable" && !records.getState().error && !/could not|failed|error|account/i.test(page.text + stubFor("#toast").textContent);
    tab(); btn(/^Stop here$/).onclick(); assert(!/account/i.test(words()), "with no table, the sheet does not say the account has it");
    sheet(/^Stop here$/).onclick(); await again();
    is([now(), place(A).endDate, place(A).stopReason, quiet()], [undefined, TODAY, "", true], "a stop holds over a restart, with no error shown");
    tab(/^Past/); btn(/^Undo, put/).onclick(); await again(); is([now(), place(A).endDate, held(), quiet()], ["Alpha", "", "Alpha", true], "and so does undoing it");
    start(null, 0); await again(); is([now(), held(), place(A).endDate, quiet()], ["Bravo", "Bravo", "2026-07-05", true], "a start holds");
    btn(/^Undo start$/).onclick(); await again(); is([now(), held(), next(), app.SCHEDULE.anchorMonday, place(A).endDate, quiet()], ["Alpha", "Alpha", ["Bravo"], "2026-06-01", "", true], "and so does undoing it");
    start(); await again("2026-07-20", false); is([now(), held()], ["Bravo", "Bravo"], "a picked start arrives");
    btn(/^Undo start$/).onclick(); await again("2026-08-12"); btn(/^Finish programme$/).onclick(); sheet(/^Finish programme$/).onclick(); await again("2026-08-12");
    is([now(), place(A).endDate, place(A).status, quiet()], [undefined, "2026-08-09", "ended", true], "a finish holds");
    tab(/^Past/); btn(/^Undo, put/).onclick(); await again("2026-08-12"); is([now(), place(A).endDate, logs() === was], ["Alpha", "", true], "and so does undoing it, with every session as it was");
    is(account.records.size, 0, "nothing reached the account"); account.missing = false; await sync();
    is([account.records.size > 0, now()], [true, "Alpha"], "until the table is there, when it is sent");
  }

  /* The account is deleted from this phone while its dates are still being read. */
  {
    const D = require("../js/account-data.js"), auth = sandbox.TPAuth, state = auth.getState, may = auth.canAccessCached;
    let who = "one", answer; auth.getState = () => ({ status: "authenticated", owner: who && { userId: who } }); auth.canAccessCached = () => !!who;
    sandbox.TPSessions.outline = () => new Promise(done => { answer = done; });
    for(const next of ["", "two"]){
      who = "one"; const read = app.refreshOutline(true);
      const list = { get length(){ return store.size; }, key: i => [...store.keys()][i], removeItem: k => store.delete(k) };
      D.clearPersonalDeviceState(list); who = next; app.forgetProgram(); answer(trainedA);
      is([await read, app.OUTLINE, store.get("tp_outline_v1")], [false, null, undefined], next ? "nor for the next person to sign in" : "a late answer leaves no session dates behind");
    }
    auth.getState = state; auth.canAccessCached = may;
  }

  /* A phone with no room left. */
  await set(); was = logs(); const full = sandbox.localStorage.setItem;
  sandbox.localStorage.setItem = (k, value) => { if(k === "tp_programme_records_v1") throw new Error("QuotaExceededError"); return full.call(sandbox.localStorage, k, value); };
  start(null, 0); is([now(), held()], ["Alpha", "Alpha"], "a start that cannot be saved does not happen");
  sandbox.localStorage.setItem = (k, value) => { if(k === "tp_program_v1") throw new Error("QuotaExceededError"); return full.call(sandbox.localStorage, k, value); };
  start(null, 0); sandbox.localStorage.setItem = full;
  is([now(), held(), place(A).endDate, logs() === was], ["Alpha", "Alpha", "", true], "nor one whose programme does not fit");


  /* ---- Today, Calendar and the date view say what the Programme tab says ---- */
  console.log("\nToday, Calendar and the notification match the Programme tab");
  app.sheetClose(); account = null;
  const home = () => { app.showRoute("home"); return stubFor("#homeBody"); }, main = () => stubFor("#main"), top = () => home().find(n => n.classList.contains("home-kicker")).text;
  const buttons = host => host.findAll(n => n.tagName === "BUTTON" && /^(primary|ghost|quietaction)$/.test(n.className)).map(b => b.text + ":" + b.className);
  const today = () => home().find(n => n.classList.contains("hometoday"));
  const dated = iso => { app.gotoDate(iso, "calendar"); return main().find(n => n.classList.contains("datehead")); };
  const ctx = () => stubFor("#ctxLine").textContent + "|" + stubFor("#ctxSub").textContent;
  const sheetUp = () => stubFor("#sheetWrap").classList.contains("in"), toast = () => stubFor("#toast").textContent;
  const NEXT = "Start your next programme when you’re ready.", COACH = "Your coach will send your next programme.", CLAIM = /Doing a different day/;
  const calendar = () => { app.showRoute("calendar"); const out = []; page.find(n => n.classList.contains("cal")).children.forEach(n => {
    if(n.classList.contains("cal-block")) out.push("# " + n.text);
    else if(n.classList.contains("cal-week")) out.push([n.text, ""]);
    else if(n.classList.contains("cal-cell")) out[out.length - 1][1] += { scheduled: "s", sealed: "✓", part: "◐", claimed: "○", none: "." }[n.getAttribute("data-state")]; });
    return out.map(x => Array.isArray(x) ? x.join(" ") : x); };
  const ALPHA_ROWS = ["· .......", "# Alpha", "W1 ✓.s....", "W2 s.s....", "W3 s.s....", "W4 s.s....", "W5 s.◐...."];

  for(const schema of ["tp-program-2", "tp-program-1"]){
    const v = "v" + schema.slice(-1) + ": ", A = make("Alpha", 10, { schema }), B = make("Bravo", 4, { schema, startDate: "2026-07-20" });
    /* A v1 programme has one week of rows, and its logs name those. */
    const done = [logged(A, 1, MON, "2026-06-01"), logged(A, 5, WED, "2026-07-01", true)].map(([k, x]) => [k, schema === "tp-program-1" ? x.replace(/w\d(d\de1)/g, "w1$1") : x]);
    const set = async (day, withNext = true) => { account = world(withNext ? [["a", A], ["b", B]] : [["a", A]], trainedA); await boot(phoneOf(A, "a", done), day); };
    const finish = () => { buttonOf(today(), /^Finish programme$/).onclick(); sheet(/^Finish programme$/).onclick(); };
    const stop = () => { tab(); btn(/^Stop here$/).onclick(); sheet(/^Stop here$/).onclick(); };

    await set(TODAY);
    is([top(), buttons(today()), app.programmeNews()], ["Alpha", ["Start session:primary"], null], v + "running, Today offers the day's session");

    /* All weeks done. Its last planned day is Sun 9 August. */
    await set("2026-08-09"); assert(/Rest day/.test(today().text), v + "its last Sunday is still a rest day");
    await set("2026-08-11"); let was = logs();
    is([top(), buttons(today())], ["Alpha", ["See what’s next:primary", "Finish programme:quietaction"]], v + "after the last week Today leads to the next one and to Finish");
    assert(today().text.includes("All weeks doneAlpha · 1 of 20 sessions" + NEXT) && !buttonOf(home(), /late$/) && !/block/i.test(home().text), "says all weeks are done, and offers no late session");
    assert(/All weeks done/.test(dated("2026-08-11").text) && !/Start session|block/i.test(main().text), "as the date does");
    assert(!!buttonOf(dated("2026-07-06"), /^Log it late$/), "a missed day can still be logged from its own date while it is in Now");
    finish(); await settle();
    is([now(), place(A).status, logs() === was, app.APP.route], [undefined, "ended", true, "home"], "Finish works from Today, and no session changes");
    is([top(), today().text.includes("Nothing running" + NEXT), buttons(today())], ["Training Tracker", true, ["See what’s next:primary"]], "then nothing is running, and the old one is not named on top");
    buttonOf(today(), /^See what’s next$/).onclick(); is([app.APP.route, app.TPProgrammeUI.place().tab, /Bravo/.test(page.text)], ["programme", "next", true], "and Today leads to Next");
    await set("2026-08-11", false); is(buttons(today()), ["Finish programme:primary"], "with none waiting, Finish is the main button"); finish();
    is([today().text.includes("Nothing running" + COACH), buttons(today())], [true, ["Open Programme:ghost"]], "and after it there is only the coach to wait for");

    /* Stopped: nothing new in it, and what was started can be finished. */
    await set(TODAY); stop(); was = logs();
    is([top(), today().text.includes("Nothing running" + NEXT), !!buttonOf(home(), /late$|^Start/)], ["Training Tracker", true, false], v + "stopped, Today says nothing is running");
    for(const [iso, says] of [[TODAY, "Nothing running"], ["2026-07-15", "Nothing running"], ["2026-07-06", "Missed“Alpha” has ended."], ["2026-07-07", "Rest day — nothing scheduled"]]){
      const head = dated(iso); assert(head.text.includes(says) && !CLAIM.test(head.text) && !/Start session|Log it late|Next session/.test(head.text), `${iso} says “${says}” and can start nothing`);
      app.openClaimPicker(); assert(!sheetUp() && /“Alpha” has ended/.test(toast()), "nor can the header's own way in"); stubFor("#toast").textContent = "";
      const state = JSON.stringify(app.STATE); app.applyClaim(6, MON); is([JSON.stringify(app.STATE), logs() === was], [state, true], "nor a claim made some other way"); }
    dated(TODAY); is(ctx(), "Training Tracker|Nothing running", "the date's own top line does not name it either"); assert(!/progression rule/.test(main().text), "nor does a banner talk about its numbers");
    dated("2026-07-06"); assert(/^Alpha\|/.test(ctx()), "but a day it ran on does");
    const open = dated("2026-07-01"); assert(!!buttonOf(open, /^Resume logging$/) && !CLAIM.test(open.text), "a session already started can be resumed, as the session it is");
    is(app.getSession().entries[app.dayExercises()[0].id].draft.load, "62,5", "with the typed set still there");
    was = logs(); app.applyClaim(4, WED); is([app.STATE.week, logs() === was], [5, true], "it cannot be moved to another week");
    app.confirmFinish(); sheet(/^(Log|Discard|Save)/) && sheet(/^Log/).onclick(); await settle(); if(sheet(/^Finish session$/)) sheet(/^Finish session$/).onclick(); await settle();
    is(app.sealed(app.getSession()), true, "and it can be finished");

    /* Calendar: each from its start to its real end, and the gap between them plain. */
    await set(TODAY); stop(); app.startProgramme(key(B), "2026-07-20");
    is(calendar(), [...ALPHA_ROWS, "W6 s......", "· .......", "# Bravo", "W1 s.s....", "W2 s.s....", "W3 s.s....", "W4 s.s....", "· ......."], v + "Calendar ends a stopped programme on its day, leaves the gap plain and starts the next");
    assert(today().text.includes(`Nothing running“Bravo” starts ${L("2026-07-20")}.`) && /No programme|Nothing running/.test(dated("2026-07-14").text), "Today says when the picked one starts");
    assert(/Rest day/.test(dated("2026-07-21").text) && CLAIM.test(dated("2026-07-20").text), "and its own days are days of a programme");
    await set("2026-07-07"); stop(); on("2026-07-09"); is(calendar().slice(6, 8), ["W6 s......", "· ......."], "a programme stopped on a Tuesday has no Wednesday");

    /* Over, with the next one picked. */
    await set("2026-08-11"); app.startProgramme(key(B), "2026-08-17");
    is([today().text.includes("All weeks done") && today().text.includes(`“Bravo” starts ${L("2026-08-17")}.`), buttons(today())], [true, ["See what’s next:primary"]], v + "all weeks done and a start picked: Today names it, with nothing to finish by hand");
    const held2 = save(); await boot(held2, "2026-08-17", false); is([top(), buttons(today())], ["Bravo", ["Start session:primary"]], "and that Monday, offline, its first session is there");
  }

  /* Words: nobody reads "block" on these screens. */
  for(const day of [TODAY, "2026-08-11"]){ await set(day); const said = [home().text, (app.showRoute("calendar"), page.text), ...["2026-05-20", "2026-06-02", day, "2026-09-01"].map(d => dated(d).text + ctx())];
    dated(day); app.openClaimPicker(); said.push(words()); app.sheetClose(); assert(!said.some(t => /\bblocks?\b/i.test(t)), `no screen says “block” on ${day}`); }
  await boot({}, TODAY); account = world([], []); await boot({}, TODAY); app.showRoute("calendar"); assert(/Start a programme and its dates appear here/.test(page.text), "nor does an empty calendar");

  /* Nothing at all, and nothing on the phone with one waiting. */
  is([top(), today().text.includes("No programme loaded"), buttons(today())], ["Training Tracker", true, ["Import a programme:primary"]], "with nothing at all, Today asks for a programme");
  account = world([["b", B]], []); await boot({}, TODAY); is([today().text.includes("Nothing running" + NEXT), buttons(today())], [true, ["See what’s next:primary"]], "with one waiting, it leads there");

  /* In order. */
  const order = make("Any day", 1, {}, ["Day 1 - Lower", "Day 2 - Upper"]), D1 = "Day 1 - Lower", D2 = "Day 2 - Upper";
  const setOrder = async (days, day) => { account = world([["o", order], ["b", B]], []); await boot(phoneOf(order, "o", days.map(([d, iso]) => logged(order, 1, d, iso)), WEEK6), day); app.setRunInOrder(key(order), true); };
  await setOrder([[D1, "2026-07-06"]], TODAY); is([app.programmeNews(), buttons(today())], [null, ["Start session:primary"]], "in order, a session left is offered");
  await setOrder([[D1, "2026-07-06"], [D2, "2026-07-07"]], TODAY);
  is([today().text.includes("All weeks doneAny day · 2 of 2 sessions"), buttons(today())], [true, ["See what’s next:primary", "Finish programme:quietaction"]], "in order, all weeks are done when nothing is left");
  buttonOf(today(), /^Finish programme$/).onclick(); sheet(/^Finish programme$/).onclick();
  is([today().text.includes("Nothing running"), calendar()], [true, ["· .......", "W1 ✓✓.....", "· ......."]], "and once finished its days end there");
  assert(!CLAIM.test(dated("2026-07-08").text) && !CLAIM.test(dated("2026-07-07").text), "with no other day to claim");

  /* Today's own session comes first, and the news is under it. */
  await set(TODAY); app.gotoDate(TODAY, "home"); app.startSession(); app.sealSession(); tab(); btn(/^Stop here$/).onclick(); sheet(/^Stop here$/).onclick();
  is([!!buttonOf(today(), /^Review$/), buttons(home()).slice(0, 2), /Nothing running/.test(home().text)], [true, ["Review:ghost", "See what’s next:quietaction"], true], "stopped after training today, both are there, the session first");

  /* Every session done before the last day. */
  const S = make("Short", 1); account = world([["a", S]], []); await boot(phoneOf(S, "a", [logged(S, 1, MON, WEEK6), logged(S, 1, WED, "2026-07-07")], WEEK6), TODAY);
  is([/All weeks done/.test(today().text), buttons(today())], [true, ["Finish programme:primary"]], "every session done early: Today agrees with the Programme tab instead of offering one again");

  /* Typed and not started, in one that is then stopped. */
  await set(TODAY); dated("2026-07-06"); { const s = app.getSession(); app.entryFor(s, app.dayExercises()[0]).draft = { load: "77", reps: "", rpe: "", painDuring: "", note: "", dirty: true, edited: { load: true } }; app.saveSession(s); }
  was = logs(); tab(); btn(/^Stop here$/).onclick(); sheet(/^Stop here$/).onclick(); dated("2026-07-06");
  is([app.STATE.day, app.getSession().entries[app.dayExercises()[0].id].draft.load, logs() === was], [MON, "77", true], "a typed set in it is still on its date");

  /* It ends on another phone while the picker is open. */
  await set(TODAY); dated("2026-07-07"); app.openClaimPicker(); assert(sheetUp(), "(the picker is open)");
  records.put(key(A), { endDate: TODAY, stopReason: "" }); app.recordsMerged(); was = logs(); body.find(n => /^Train Week/.test(n.text) && n.tagName === "BUTTON").onclick();
  is([/has ended/.test(toast()), logs() === was, app.sessionStored()], [true, true, false], "the tap then claims nothing and says why");

  /* No table in the account: nothing here says otherwise. */
  account = world([["a", A], ["b", B]], trainedA); account.missing = true; await boot(phoneOf(A), "2026-08-11"); buttonOf(today(), /^Finish programme$/).onclick(); sheet(/^Finish programme$/).onclick(); await sync();
  await boot(save(), "2026-08-11", false); is([today().text.includes("Nothing running" + NEXT), /account|error/i.test(home().text)], [true, false], "kept on the phone alone, a finish holds over a restart and no account is mentioned");

  /* Running on another phone, with another waiting. */
  account = world([["a", A], ["b", B], ["c", make("Charlie", 4)]], trainedA); await boot(phoneOf(A), TODAY); const other = save(); app.startProgramme(key(B), WEEK6); await sync(); await boot(other, TODAY);
  is([top(), today().text.includes("Running on another device“Bravo”"), buttons(today())], ["Bravo", true, ["Open Programme:primary"]], "one running on another phone is named, and Today leads to it in Now");

  /* The dot. */
  const dot = () => { app.paintTabs(); return !stubFor("#tabDot").hidden; }, revise = (id, p, at) => Object.assign(account.programs.find(r => r.id === id), { revision: 2, updated_at: at, payload: { ...p, meta: { ...p.meta, version: 2 } } });
  await set(); is(dot(), false, "one waiting in Next is no dot by itself"); revise("a", A, "2026-07-08T09:00:00Z"); await programs.refresh(); await sync();
  is(dot(), true, "an update to take is"); tab(); btn(/^Stop here$/).onclick(); sheet(/^Stop here$/).onclick();
  is([dot(), stubFor("#tabProgramme").getAttribute("aria-label"), !!btn(/^Use the update$/)], [false, "Programme", false], "and it goes with the button, once the programme is in Past");
  await set("2026-08-11"); account.programs.pop(); revise("a", A, "2026-08-11T09:00:00Z"); await programs.refresh(); await sync();
  is([buttons(today()), dot(), today().text.includes("Your coach updated this programme.")], [["Open Programme:primary", "Finish programme:quietaction"], true, true], "an update to one with all weeks done is on Today too");

  /* The notification. One message for both, so the account says which. */
  const live = async make => { await make(); home(); programs.subscribe(st => { if(st.status === "ready") Promise.resolve().then(app.libraryRead); }); await settle(); };
  const tapNotice = async () => { app.openFromNotice(); await settle(); return [app.APP.route, app.TPProgrammeUI.place().tab]; };
  const fresh = (id, p, at) => account.programs.push({ id, payload: p, revision: 1, title: p.meta.block, created_at: at, updated_at: at, deleted_at: null });
  const C2 = make("Charlie", 4);
  await live(set); revise("a", A, "2026-07-08T09:00:00Z");
  is(await tapNotice(), ["programme", "now"], "an update opens Now"); assert(!!btn(/^Use the update$/) && app.PROGRAM.meta.version === 1, "where it waits for a tap");
  await live(set); fresh("c", C2, "2026-07-08T09:00:00Z"); is(await tapNotice(), ["programme", "next"], "a new programme opens Next, read after the tap"); app.repaintProgrammes(); assert(/Charlie/.test(page.text), "where it is");
  await live(set); revise("b", B, "2026-07-08T09:00:00Z"); is(await tapNotice(), ["programme", "next"], "an update to one waiting opens Next, where that one is");
  await live(set); revise("a", A, "2026-07-07T09:00:00Z"); fresh("c", C2, "2026-07-08T09:00:00Z"); is(await tapNotice(), ["programme", "next"], "with both, the later one");
  await live(set); fresh("c", C2, "2026-07-07T09:00:00Z"); revise("a", A, "2026-07-08T09:00:00Z"); is(await tapNotice(), ["programme", "now"], "either way round");
  await live(set); app.APP.notice = true; fresh("c", C2, "2026-07-08T09:00:00Z"); app.bootSurface(); await programs.refresh(); await settle();
  is([app.APP.route, app.TPProgrammeUI.place().tab], ["programme", "next"], "and when the tap had to open the app");
  await set(); const offline = save(); await live(() => boot(offline, TODAY, false)); is(await tapNotice(), ["programme", "now"], "with no signal and one running, Now");
  await live(set); fresh("c", C2, "2026-07-08T09:00:00Z"); app.openFromNotice(); btn(/^Past/).onclick(); await settle();
  is(app.TPProgrammeUI.place().tab, "past", "a tab the athlete picks meanwhile stays");
  await live(set); fresh("c", C2, "2026-07-08T09:00:00Z"); app.openFromNotice(); app.gotoDate(TODAY, "home"); await settle(); is(app.APP.route, "date", "and a session they open is not left");
  await live(() => boot(stopped, TODAY)); is(await tapNotice(), ["programme", "next"], "with nothing running and one waiting, Next");

  /* A refresh comes back to the same tab. */
  const refresh = async (day = TODAY, signal = true) => { app.HELD = null; app.syncBack(); const cells = save(); await settle(); app.HELD = app.readPlace(); await boot(cells, day, signal); return [app.APP.route, app.TPProgrammeUI.place().tab, app.TPProgrammeUI.place().key]; };
  for(const signal of [true, false]){
    const how = signal ? "" : ", with no signal";
    account = world([["a", A], ["b", B], ["c", C2]], trainedA); await boot(stopped, TODAY); app.startProgramme(key(B), WEEK6); await sync(); home();
    for(const t of ["now", "next", "past"]){ app.openProgrammeTab(t); is(await refresh(TODAY, signal), ["programme", t, ""], `a refresh on ${t} stays on ${t}${how}`); }
    app.openProgrammeTab("past"); app.TPProgrammeUI.show("past", key(A)); app.showRoute("programme"); is(await refresh(TODAY, signal), ["programme", "past", key(A)], `so does an open programme${how}`);
    assert(/Alpha/.test(page.text) && !!btn(/All past/), "with its page drawn");
    account = world([["b", B], ["c", C2]], []); await boot({}, TODAY); app.openProgrammeTab("next"); app.TPProgrammeUI.show("next", key(C2)); app.showRoute("programme");
    is(await refresh(TODAY, signal), ["programme", "next", key(C2)], `and with nothing in use on the phone${how}`);
    app.TPProgrammeUI.show("past"); app.showRoute("entry"); is(await refresh(TODAY, signal), ["entry", "past", ""], `on the first screen too${how}`);
  }
  /* Why sessions were missed. Alpha is in week 6; of week 5, Wednesday was not done. */
  {
    const host = stubFor("#homeBody"), card = () => host.find(n => n.classList.contains("missedask")), tapCard = re => buttonOf(card(), re).onclick();
    const WEEK5 = "2026-06-29", sessions5 = [{ programId: "a", date: "2026-06-01", week: 1 }, { programId: "a", date: WEEK5, week: 5 }];
    const clean = (p = A) => phoneOf(p, "a", [logged(p, 1, MON, "2026-06-01"), logged(p, 5, MON, WEEK5)]);
    const newWorld = () => { account = world([["a", A]], sessions5); };
    const open5 = async (cells = clean(), day = TODAY, signal = true) => { await boot(cells, day, signal); await settle(); app.showRoute("home"); };
    const ask5 = async () => { newWorld(); await open5(); };
    const reasonOf = week => (account.reasons.get("a#" + week) || {}).reason;
    const dayPage = (week, day) => { app.openPlanSub("session", { block: key(A), week, day }); const t = page.findAll(n => n.classList.contains("pr-s")).map(n => n.text).filter(Boolean).join(" | "); app.showRoute("home"); return t; };
    const stored = () => [...store.keys()].filter(k => /missed_reasons/.test(k));

    /* Without consent in force. */
    for(const [why, more] of [["consent declined", { action: "declined" }], ["consent withdrawn", { action: "withdrawn" }], ["no answer", null]]){
      if(more) terms(more); else sandbox.TPConsent.decision = null; await ask5();
      is([app.missedWeeksNow().weeks.includes(5), !!card(), stored(), account.reasonCalls], [true, false, [], 0], `with ${why}, no question, nothing stored and the account not asked`);
      store.set(REASONS.LOCAL_KEY, JSON.stringify({ answers: { [key(A)]: { 5: { reason: "Ill or hurt", at: "2026-07-06T08:00:00.000Z" } } } }));
      is(dayPage(5, WED), "Missed", "and a reason already on the phone is not shown");
    }

    terms(); await ask5(); was = logs();
    assert(/You missed a session last week/.test(card().text) && /Wed · Upper/.test(card().text), "with consent to version 1, which athletes have given, Today asks about last week and names the session");
    is(card().findAll(n => n.tagName === "BUTTON").map(b => b.text), ["Ill or hurt", "Too sore", "Travelling", "No time", "Skip"], "with a few answers and a way past");
    is([host.children[host.children.length - 1].children[0] === card(), card().findAll(n => /\bprimary\b/.test(n.className)).length], [true, 0], "last on the screen, and never the main action");
    const startBtn = buttonOf(host, /^Start session$/), before = host.children.slice();
    assert(startBtn, "Start is there as on any day");
    tapCard(/^Travelling$/); await settle();
    is([!!card(), reasonOf(5), stubFor("#toast").textContent], [false, "Travelling", "Reason saved"], "one tap answers it, and it is gone");
    is([buttonOf(host, /^Start session$/) === startBtn, host.children.every((n, i) => n === before[i]), logs() === was], [true, true, true], "without rebuilding Start, or touching a session");
    is([dayPage(5, WED), dayPage(5, MON).includes("Reason"), dayPage(4, WED)], ["Missed | Reason: Travelling", false, "Missed"], "the reason is on that week's missed session, and no other");
    const oneAnswered = save();

    /* The other phone. */
    await open5(); is(!!card(), false, "another phone does not ask again");
    is(dayPage(5, WED), "Missed | Reason: Travelling", "and shows the reason");
    await open5(oneAnswered, TODAY, false); is(!!card(), false, "nor does this one, opened again with no signal");

    /* Skipped. */
    await ask5(); tapCard(/^Skip$/); await settle();
    is([!!card(), reasonOf(5), dayPage(5, WED)], [false, "", "Missed"], "a skip closes it, and leaves no reason to show");
    await open5(); is(!!card(), false, "on the other phone too");

    /* Last week only. */
    await open5(clean(), "2026-07-13");
    assert(/You missed 2 sessions last week/.test(card().text), "a week later it asks about the newly finished week");
    tapCard(/^No time$/); await settle(); is([!!card(), reasonOf(6), reasonOf(5)], [false, "No time", ""], "once, whatever older weeks are unanswered");
    newWorld(); await open5(clean(), "2026-08-10"); assert(/last week/.test(card().text), "the last week is asked about in the week after it");
    await open5(clean(), "2026-08-17"); is([now(), !!card()], ["Alpha", false], "and not in a later one");

    /* No signal, and an account not read since the week ended. */
    newWorld(); await open5(clean(), TODAY, false); is([/Alpha/.test(host.text), !!card()], [true, false], "with no signal it does not ask");
    net = true; await programs.refresh(); await sync(); assert(card(), "and does once the account was read, with Today already open");
    net = false; tapCard(/^Too sore$/); await settle(); is([!!card(), reasonOf(5)], [false, undefined], "answered without signal, it goes");
    net = true; await sync(); is(reasonOf(5), "Too sore", "and the answer is sent later");
    newWorld(); await open5(clean(), "2026-07-12"); on("2026-07-13"); app.renderHome(); is(!!card(), false, "left open over the weekend, it waits for the account");
    await sync(); await settle(); assert(card(), "and then asks");
    newWorld(); account.noReasons = true; await open5(); is(!!card(), false, "nor does it ask while the account cannot hold the answer");

    /* Arriving late, here because consent was given after the account was read. */
    terms({ action: "declined" }); await ask5(); const nodes = host.children.slice(), start5 = buttonOf(host, /^Start session$/);
    assert(!card() && start5, "before consent, only Today"); terms(); app.consentChanged(); await settle();
    is([!!card(), host.children.length === nodes.length && host.children.every((n, i) => n === nodes[i]), buttonOf(host, /^Start session$/) === start5], [true, true, true],
      "the question comes into its own place, with Start and the rest left alone");

    /* Logged late. */
    await ask5(); tapCard(/^Ill or hurt$/); await settle();
    store.set(...logged(A, 5, WED, "2026-07-07")); app.invalidateSessionIndex();
    is([/Reason/.test(dayPage(5, WED)), reasonOf(5)], [false, "Ill or hurt"], "a session logged late is not missed, so its page gives no reason");
    await ask5(); store.set(...logged(A, 5, WED, "2026-07-07")); app.invalidateSessionIndex(); app.renderHome(); is(!!card(), false, "and is not asked about");

    /* A full phone. */
    await ask5(); PHONE_FULL = true; tapCard(/^Ill or hurt$/); PHONE_FULL = false;
    assert(card() && /Free up space/.test(stubFor("#toast").textContent), "an answer the phone cannot keep is said, and the question stays");
    terms({ action: "withdrawn" }); tapCard(/^Ill or hurt$/); await settle();
    is([!!card(), stored(), account.reasons.size], [false, [], 0], "nothing is stored if consent goes while it is on screen"); terms();

    /* Signed out, deleted, sample, removed. */
    await ask5(); tapCard(/^Ill or hurt$/); await settle(); const cached = sandbox.TPAuth.canAccessCached;
    sandbox.TPAuth.canAccessCached = () => false; app.renderHome(); is([!!card(), app.missedReason(key(A), 5, "missed")], [false, ""], "signed out, neither question nor reason shows");
    sandbox.TPAuth.canAccessCached = cached;
    require("../js/account-data.js").clearPersonalDeviceState(sandbox.localStorage); account = world([["a", A]], sessions5); app.forgetProgram(); app.renderHome();
    is([!!card(), app.missedReason(key(A), 5, "missed"), stored()], [false, "", []], "a deleted account leaves no answer on the phone");
    await ask5(); app.APP.source = "sample"; app.renderHome(); is([!!card(), app.reasonStore()], [false, null], "the sample never asks, and has nowhere to write");
    await ask5(); tapCard(/^No time$/); app.recordRemoval(A, null); is(reasons.get(key(A), 5), null, "a programme removed untrained takes its answers off the phone");

    /* In order, and stopped. */
    const days = ["Day 1 - Lower", "Day 2 - Upper"], loose = make("Loose", 10, {}, days), looseCells = phoneOf(loose, "a", [logged(loose, 1, days[0], "2026-06-01")]);
    account = world([["a", loose]], sessions5.slice(0, 1)); await open5(looseCells); assert(card(), "dated, one that names no weekday is asked about");
    app.setRunInOrder(key(loose), true); await settle(); app.showRoute("home"); is(!!card(), false, "a programme that runs in order is not asked about");
    await ask5(); app.endProgramme(key(A), "2026-07-07", ""); app.renderHome(); is(!!card(), false, "nor one that was stopped");

    /* A tp-program-1 file. */
    const old1 = make("Old", 10, { schema: "tp-program-1" }); account = world([["a", old1]], sessions5);
    await open5(clean(old1)); assert(/You missed a session last week/.test(card().text), "a tp-program-1 file asks the same way");
    sandbox.TPConsent.decision = consent; delete sandbox.TPMissedReasons; delete sandbox.window.TPMissedReasons;
  }

  sandbox.sessionStorage.clear && sandbox.sessionStorage.clear(); app.HELD = null;
  app.todayISO = realToday; ["TPPrograms", "TPSessions"].forEach(k => { delete sandbox[k]; delete sandbox.window[k]; });
  sandbox.TPProgrammeRecords = sandbox.window.TPProgrammeRecords = realRecords; store.clear(); app.forgetProgram();
});

/* The same made-up account as samples/coachfactstest.py reads, so the coach and the phone are held to
   one answer: on a new phone, and on the one the running programme is trained from. */
const coachTest = startTest.then(async () => {
  console.log("\nwhat the coach reads, on the phone");
  const fix = JSON.parse(fs.readFileSync(path.join(ROOT, "samples", "coach-facts.cases.json"), "utf8"));
  const realToday = app.todayISO, realRecords = sandbox.TPProgrammeRecords, flat = list => list.map(d => [d.week, d.day, d.date, d.state]);
  for(const trains of [false, true]){
    store.clear(); app.forgetProgram(); app.PROGRAM = null; app.todayISO = () => fix.today;
    const rows = fix.programs.map(p => ({ id: p.id, payload: p.payload, updatedAt: p.updated_at,
      createdAt: fix.account.programmes.find(x => x.programmeId === p.id).createdAt }));
    const logs = fix.sessions.slice().sort((a, b) => a.session_date < b.session_date ? 1 : a.session_date > b.session_date ? -1 : a.updated_at < b.updated_at ? 1 : -1);
    const mine = rows.find(r => /^Running/.test(r.payload.meta.block)), active = trains ? { id: mine.id } : null;
    sandbox.TPPrograms = sandbox.window.TPPrograms = { library: () => rows, isListed: () => true, getActiveIdentity: () => active,
      getState: () => ({ status: "ready", items: [], activeId: active && active.id }) };
    sandbox.TPSessions = sandbox.window.TPSessions = { stage(){}, getPayload: id => logs.find(r => r.id === id).payload,
      getState: () => ({ status: "ready", hasMore: false, items: logs.map(r => ({ id: r.id, programId: r.program_id,
        block: r.payload.block, athlete: r.payload.athlete, date: r.session_date, day: r.day, week: r.week })) }),
      outline: async () => logs.map(r => ({ programId: r.program_id, date: r.session_date, week: r.week })) };
    const records = {};
    fix.account.programmeRecords.forEach(r => { const key = app.programKeyOf(rows.find(p => p.id === r.programmeId).payload);
      records[key] = RECORDS.mergeRecord(records[key], { startDate: r.startDate, endDate: r.endDate, stopReason: r.stopReason, at: r.changedAt }); });
    store.set(RECORDS.LOCAL_KEY, JSON.stringify({ sorted: true, records }));
    sandbox.TPProgrammeRecords = sandbox.window.TPProgrammeRecords = RECORDS.createRecordStore({ storage: sandbox.localStorage });
    sandbox.TPProgrammeRecords.arrange = RECORDS.arrange;
    app.ACCOUNT_SETTINGS = { values: { ...fix.account.runInOrder }, at: {} };
    if(active){ store.set("tp_program_v1", JSON.stringify(mine.payload));
      store.set("tp_schedule_v1", JSON.stringify({ programKey: app.programKeyOf(mine.payload), anchorMonday: "2026-10-05" })); }
    app.APP.route = "home"; app.bootSurface(); await app.refreshOutline(true);
    Object.entries(fix.expect).forEach(([key, want]) => {
      const p = app.placeOf(key), c = app.programmeCounts(p);
      const got = { status: p.status, startDate: p.startDate, endDate: p.endDate, done: c.done, planned: c.planned };
      is(want.days ? { ...got, days: flat(c.days), extras: flat(c.extras) } : got, want,
        `${p.program.meta.block}, ${trains ? "with one in use" : "on a new phone"}`);
    });
  }
  app.todayISO = realToday; ["TPPrograms", "TPSessions"].forEach(k => { delete sandbox[k]; delete sandbox.window[k]; });
  sandbox.TPProgrammeRecords = sandbox.window.TPProgrammeRecords = realRecords; store.clear(); app.forgetProgram();
});

coachTest.catch(error => fail("stopped: " + error.stack)).then(() => {
  console.log(failures ? `\n${failures} FAILED\n` : "\nall passed\n");
  process.exit(failures ? 1 : 0);
});
