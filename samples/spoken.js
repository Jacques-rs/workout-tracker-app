/*
 * spoken.js — what a screen reader calls each control, for the stub DOMs in apptest.js and
 * profiletest.js. A placeholder is not a name: it goes as soon as something is typed.
 */
"use strict";
const CONTROLS = ["BUTTON", "INPUT", "SELECT", "TEXTAREA", "SUMMARY", "A"];
const attr = (n, k) => (n && n.attributes && n.attributes[k] != null ? String(n.attributes[k]) : "");
const isControl = n => CONTROLS.includes(n.tagName) || ["button", "switch"].includes(attr(n, "role"));
/* A button inside a <summary> is a control of its own, so its name is not the summary's. */
function visible(n){
  if(n.nodeType === 3) return n.textContent;
  if(attr(n, "aria-hidden") === "true" || n.hidden) return "";
  return n.children.length ? n.children.filter(c => !isControl(c)).map(visible).join(" ") : n.textContent;
}
function spoken(n){
  const label = attr(n, "aria-label").trim();
  if(!n) return "";
  return label || (["INPUT", "SELECT", "TEXTAREA"].includes(n.tagName) ? "" : visible(n).replace(/\s+/g, " ").trim());
}
const words = s => s.toLowerCase().match(/[\p{L}\p{N}]+(?:[.,:/'’+-][\p{L}\p{N}]+)*/gu) || [];
/* What is wrong with the controls under `root`: no name, a switch that does not say on or off,
   or a name that leaves out words the control shows. */
function problems(root){
  return root.findAll(isControl).filter(n => n.type !== "file").flatMap(n => {
    const name = spoken(n), what = `${n.tagName.toLowerCase()}${n.className ? "." + n.className : ""}`, out = [];
    if(!words(name).length) out.push(`${what} "${visible(n).trim()}" has no spoken name`);
    if(attr(n, "role") === "switch" && !/^(true|false)$/.test(attr(n, "aria-checked"))) out.push(`${what} does not say on or off`);
    const lost = ["INPUT", "SELECT", "TEXTAREA"].includes(n.tagName) ? [] : words(visible(n)).filter(w => !name.toLowerCase().includes(w));
    if(lost.length) out.push(`${what} "${name}" leaves out "${lost.join(" ")}"`);
    return out;
  });
}
module.exports = { spoken, problems, isControl };
