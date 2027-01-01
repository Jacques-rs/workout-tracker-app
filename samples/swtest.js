#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");
const handlers = {};
const shown = [], opened = [], focused = [];
let windows = [];

const context = {
  URL,
  Promise,
  self: {
    location: { origin: "http://localhost:8000" },
    addEventListener(type, handler) {
      handlers[type] = handler;
    },
    skipWaiting() {},
    registration: {
      scope: "http://localhost:8000/workout/",
      showNotification: async (title, options) => { shown.push({ title, ...options }); }
    },
    clients: {
      claim() {},
      matchAll: async () => windows,
      openWindow: async url => { opened.push(url); }
    }
  },
  caches: {
    open: async () => ({ addAll: async () => {}, put: async () => {} }),
    keys: async () => [],
    delete: async () => true,
    match: async () => undefined
  },
  fetch: async () => ({ ok: true, clone() { return this; } })
};

vm.runInNewContext(source, context, { filename: "sw.js" });
assert.equal(typeof handlers.fetch, "function", "service worker registers fetch handling");

function dispatch(url, method = "GET") {
  let response;
  const event = {
    request: { url, method },
    respondWith(value) { response = value; }
  };
  handlers.fetch(event);
  return response;
}

assert.equal(
  dispatch("http://127.0.0.1:54321/auth/v1/token?grant_type=password"),
  undefined,
  "cross-origin Supabase requests bypass the app-shell cache"
);
assert.equal(
  dispatch("https://example.supabase.co/auth/v1/recover"),
  undefined,
  "hosted Supabase requests bypass the app-shell cache"
);
assert.equal(
  dispatch("http://localhost:8000/index.html", "POST"),
  undefined,
  "non-GET requests bypass the app-shell cache"
);
assert.ok(
  dispatch("http://localhost:8000/js/auth-client.js") instanceof Promise,
  "same-origin app assets use the cache"
);
assert.ok(
  dispatch("http://localhost:8000/program.json") instanceof Promise,
  "programme updates retain their network-first strategy"
);

for (const asset of [
  "./vendor/supabase-js-2.111.0.min.js",
  "./js/auth-config.js",
  "./js/auth-client.js",
  "./js/auth-ui.js",
  "./js/program-store.js",
  "./js/session-store.js",
  "./js/push-store.js",
  "./js/account-data.js",
  "./js/profile-ui.js",
  "./privacy.html",
  "./program.json"
]) {
  assert.ok(source.includes(asset), `${asset} is precached`);
}

/* Every push must show something, or the phone withdraws the permission. */
async function push(data) {
  let done;
  shown.length = 0;
  handlers.push({ data, waitUntil(value) { done = value; } });
  await done;
  return shown;
}
async function tap() {
  let done, closed = false;
  handlers.notificationclick({ notification: { close() { closed = true; } }, waitUntil(value) { done = value; } });
  await done;
  return closed;
}
(async () => {
  const [note] = await push({ json: () => ({ kind: "session-open" }) });
  assert.equal(note.title, "Your workout is still open");
  assert.equal(note.body, "Tap to finish it. Already finished? Opening the app saves it.");
  assert.equal(note.tag, "session-open", "a second one would replace the first, not stack");
  for (const odd of [null, { json() { throw new Error("not json"); } }, { json: () => null }, { json: () => ({ kind: "later" }) }]) {
    const list = await push(odd);
    assert.equal(list.length, 1, "a push this version does not know still shows one notification");
    assert.equal(list[0].title, "Training Tracker");
  }

  assert.equal(await tap(), true, "a tap clears it");
  assert.deepEqual(opened, ["http://localhost:8000/workout/"], "and opens the app");
  windows = [{ url: "http://localhost:8000/another-site/", focus: async () => focused.push("other") },
    { url: "http://localhost:8000/workout/index.html", focus: async () => focused.push("app") }];
  await tap();
  assert.deepEqual([focused, opened.length], [["app"], 1], "or brings it forward if it is already open");

  console.log("Service-worker boundary and notification tests passed.");
})().catch(error => { console.error(error); process.exit(1); });
