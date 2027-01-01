/*
 * contrasttest.js — every theme's text against what it actually sits on.
 *
 *   node samples/contrasttest.js
 *
 * Reads the theme blocks at the top of index.html, paints each text colour over each
 * background it appears on, tints included, and fails under 4.5:1. A new text colour, tint
 * or faded rule in the stylesheet fails too, until it is placed in the tables below.
 *
 * Disabled controls are left out on purpose, as WCAG does: looking unavailable is the
 * message. They are the two `:disabled` rules in FADED, and nothing else may fade text.
 */
"use strict";
const fs = require("fs");
const path = require("path");

const MIN = 4.5;
const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const css = /<style>([\s\S]*?)<\/style>/.exec(read("index.html"))[1].replace(/\/\*[\s\S]*?\*\//g, "");

let failures = 0;
function assert(cond, msg){ if(cond) console.log("  ok   " + msg); else { console.error("  FAIL " + msg); failures++; } }

/* ---------- what sits on what ----------
   Bottom layer first. A finished card fades from its tint to the plain panel, so the tint is
   the worst of it. The bottom bar is glass: the page or a card can be behind it. */
const ON = {
  page: ["--bg"], card: ["--panel"], raised: ["--panel-hi"], field: ["--well"],
  done: ["--panel", "--good-soft"],
  finishedDay: ["--bg", "--good-soft"], startedDay: ["--bg", "--accent-soft"],
  picked: ["--panel", "--accent-soft"],
  numbered: ["--well", "--accent-soft"],
  barOnPage: ["--bg", "--footer-bg"], barOnCard: ["--panel", "--footer-bg"],
  error: ["--panel", "--bad 10%"],
  accent: ["--accent"], toast: ["--toast-bg"]
};
const TEXT = {
  "--ink": ["page", "card", "raised", "field", "done", "picked", "barOnPage", "barOnCard"],
  "--ink-dim": ["page", "card", "field", "done"],
  "--muted": ["page", "card", "field", "done", "picked", "barOnPage", "barOnCard"],
  "--placeholder": ["page", "card", "raised", "field", "done", "picked"],
  "--accent-ink": ["page", "card", "field", "done", "startedDay", "picked", "numbered"],
  "--good": ["page", "card", "field", "done", "finishedDay"],
  "--warn": ["page", "field"],
  "--bad": ["page", "card", "done", "error"],
  "--on-accent": ["accent"],
  "--toast-ink": ["toast"]
};
/* Backgrounds that never have text on them: dots, rails, the sheet handle, the scrim. */
const BARE = ["--ink-dim", "--line", "--line-soft", "--muted", "--good", "--bad", "--warn", "--cat", "--scrim",
  "--top-hi-a", "--top-hi-b", "--bg-fade", "--good-soft-2"];
/* Every rule that fades something: a mark with no text, the two disabled controls, and a
   toast on its way in and out. */
const FADED = [".cc-pain", ".navbtn:disabled", ".sw:disabled", ".toast"];

/* ---------- colour ---------- */
function rgba(v){
  const h = /^#([0-9a-f]{6})$/i.exec(v);
  if(h) return [0, 2, 4].map(i => parseInt(h[1].slice(i, i + 2), 16)).concat(1);
  const m = /^rgba\(([\d.]+),([\d.]+),([\d.]+),([\d.]+)\)$/.exec(v.replace(/\s/g, ""));
  if(!m) throw new Error("not a colour this test can read: " + v);
  return m.slice(1).map(Number);
}
function paint(top, under){ return [0, 1, 2].map(i => top[i] * top[3] + under[i] * (1 - top[3])).concat(1); }
function luminance(c){
  return c.slice(0, 3).map(v => v / 255).map(v => v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4))
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
}
function contrast(a, b){ const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); }

/* ---------- the stylesheet ---------- */
const rules = [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(m => ({ sel: m[1].trim(), body: m[2] }));
const isTheme = sel => /data-theme/.test(sel);
function tokensOf(body){ return Object.fromEntries([...body.matchAll(/(--[\w-]+):([^;]+)/g)].map(m => [m[1], m[2].trim()])); }
const themes = {};
rules.filter(r => isTheme(r.sel)).forEach(r => {
  const id = /\[data-theme="([\w-]+)"\]/.exec(r.sel)[1], accent = /\[data-accent="(\w+)"\]/.exec(r.sel);
  themes[id + (accent ? " " + accent[1] : "")] = { ...(accent ? themes[id] : {}), ...tokensOf(r.body) };
});
function layer(theme, name){
  const [token, share] = name.split(" ");
  if(!theme[token]) throw new Error("no " + token);
  const c = rgba(theme[token]);
  return share ? c.slice(0, 3).concat(parseFloat(share) / 100) : c;
}
function surface(theme, name){ return ON[name].map(n => layer(theme, n)).reduce((under, top) => paint(top, under)); }

console.log("\nthe check can tell good from bad");
assert(contrast(rgba("#000000"), rgba("#ffffff")).toFixed(1) === "21.0", "black on white is 21:1");
assert(contrast(rgba("#777777"), rgba("#ffffff")) < MIN, "and #777 on white is under 4.5:1");

console.log("\ntext holds 4.5:1 in every theme");
assert(["a-dark", "a-light", "b-dark", "b-light"].every(t => themes[t]), "all four themes are read");
assert(Object.keys(themes).length === 12, `with Mono's four other accents in both: ${Object.keys(themes).length} in all`);
Object.entries(themes).forEach(([id, theme]) => {
  const pairs = Object.entries(TEXT).flatMap(([text, places]) =>
    places.map(place => ({ text, place, r: contrast(rgba(theme[text]), surface(theme, place)) })));
  const low = pairs.filter(p => p.r < MIN).sort((a, b) => a.r - b.r);
  const worst = Math.min(...pairs.map(p => p.r));
  assert(!low.length, `${id}: ${pairs.length} pairs, lowest ${worst.toFixed(2)}` +
    low.map(p => `\n         ${p.r.toFixed(2)}  ${p.text} on ${p.place}`).join(""));
});

console.log("\nnothing in the stylesheet is missing from the tables");
{
  const app = rules.filter(r => !isTheme(r.sel));
  const colours = app.flatMap(r => [...r.body.matchAll(/(?:^|;)\s*color:([^;]+)/g)].map(m => ({ sel: r.sel, v: m[1].trim() })));
  const unknown = colours.filter(c => c.v !== "inherit" && !TEXT[(/^var\((--[\w-]+)\)$/.exec(c.v) || [])[1]]);
  assert(!unknown.length, "every text colour is a variable in TEXT" + unknown.map(c => `\n         ${c.sel}: ${c.v}`).join(""));

  const placed = new Set(Object.values(ON).flat().map(n => n.split(" ")[0]).concat(BARE));
  const stray = app.flatMap(r => [...r.body.matchAll(/background(?:-color)?:([^;]+)/g)]
    .flatMap(m => [...m[1].matchAll(/--[\w-]+/g)].map(v => ({ sel: r.sel, v: v[0] })))).filter(b => !placed.has(b.v));
  assert(!stray.length, "every background is in ON or BARE" + stray.map(b => `\n         ${b.sel}: ${b.v}`).join(""));

  /* A rule that sets both its text and a solid background states its own pair. */
  const both = app.map(r => ({ sel: r.sel, text: (/(?:^|;)\s*color:var\((--[\w-]+)\)/.exec(r.body) || [])[1],
    under: (/background:var\((--[\w-]+)\)/.exec(r.body) || [])[1] })).filter(r => r.text && r.under);
  const bad = Object.entries(themes).flatMap(([id, t]) => both.filter(r => rgba(t[r.under])[3] === 1)
    .map(r => ({ id, ...r, r: contrast(rgba(t[r.text]), rgba(t[r.under])) })).filter(r => r.r < MIN));
  assert(both.length > 5 && !bad.length, `and the ${both.length} rules that set both hold 4.5:1` +
    bad.map(r => `\n         ${r.r.toFixed(2)}  ${r.id} ${r.sel}`).join(""));

  /* These two also appear on a finished card, where a bare tint would stack on its green. */
  [".hchip.pain", ".setgrid input:focus"].forEach(s => { const r = app.find(r => r.sel.split(",")[0] === s);
    assert(r && /background:linear-gradient\(var\(--accent-soft\),var\(--accent-soft\)\),var\(--panel\)/.test(r.body),
      `${s} is tinted over the card's own colour`); });

  /* Firefox fades a hint unless told not to. */
  const hint = app.find(r => r.sel.includes("::placeholder"));
  assert(hint && /(?:^|;)\s*opacity:1(?:;|$)/.test(hint.body.trim()), "hint text is not faded by the browser");

  const faded = [...new Set(app.filter(r => /(?:^|;)\s*opacity:(?!1\b)/.test(r.body)).map(r => r.sel))].sort();
  assert(JSON.stringify(faded) === JSON.stringify(FADED), "only " + FADED.join(", ") + " are faded, not " +
    (faded.filter(s => !FADED.includes(s)).join(", ") || "anything else"));
}

console.log("\nthe privacy notice");
{
  /* One fixed look of its own, so its colours are in its own style block. */
  const style = /<style>([\s\S]*?)<\/style>/.exec(read("privacy.html"))[1];
  const of = (sel, prop) => { const body = new RegExp("(?:^|\\})" + sel + "\\{([^}]*)\\}").exec(style)[1];
    const v = new RegExp("(?:^|;)" + prop + ":(#[0-9a-f]+)").exec(body)[1];
    return rgba(v.length === 4 ? "#" + [...v.slice(1)].map(c => c + c).join("") : v); };
  const page = of("body", "background");
  [["body", page], ["a", page], ["p,li", page], ["mark", of("mark", "background")]].forEach(([sel, under]) =>
    assert(contrast(of(sel, "color"), under) >= MIN, `${sel} holds 4.5:1 (${contrast(of(sel, "color"), under).toFixed(2)})`));
}

console.log(failures ? `\n${failures} FAILED\n` : "\nall passed\n");
process.exit(failures ? 1 : 0);
