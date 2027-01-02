#!/usr/bin/env node
"use strict";
const assert = require("node:assert/strict");
const account = require("../js/account-data.js");

const values = new Map(Object.entries({
  tp_program_v1: JSON.stringify({ meta: { schema: "tp-program-2" } }),
  tp_settings_v1: JSON.stringify({ view: "focus", palette: "b" }),
  tp_account_settings_v1: JSON.stringify({ values: { painLabel: "Achilles" },
    at: { painLabel: "2026-08-15T00:00:00.000Z" } }),
  tp_schedule_v1: JSON.stringify({ programKey: "k", anchorMonday: "2026-08-10" }),
  tp_programme_records_v1: JSON.stringify({ sorted: true, records: { k: { startDate: "2026-08-10" } } }),
  tp_missed_reasons_v1: JSON.stringify({ answers: { k: { 2: { reason: "Travelling", at: "2026-08-24T06:00:00.000Z" } } } }),
  tp_outline_v1: JSON.stringify([{ programId: "live", date: "2026-08-10", week: 1 }]),
  tp_programme_undo_v1: JSON.stringify({ key: "k" }), tp_library_v1: JSON.stringify([{ id: "live", payload: {} },
    { id: "unsent", title: "Next", pending: true, payload: { meta: { block: "Next" } } }]),
  tp_health_consent_v1: JSON.stringify({ decisions: [{ id: "unsent", action: "given", version: 1,
    decidedAt: "2026-08-15T00:00:00.000Z", synced: false }] }),
  "tp_sess_v1::2026-08-16::Day 1": JSON.stringify({ private: "local-only" }),
  tp_session_sync_v1: JSON.stringify({ queued: true }), tp_supabase_auth_v1: "secret-token",
  tp_push_v1: JSON.stringify({ on: true, id: "phone-row", drop: [] }),
  tp_auth_owner_v1: JSON.stringify({ userId: "owner-marker" }),
  "tp_demo_sess_v1::2026-08-16::Day 1": JSON.stringify({ demo: true })
}));
const storage = { get length() { return values.size; }, key(i) { return [...values.keys()][i] || null; },
  getItem(k) { return values.has(k) ? values.get(k) : null; }, setItem(k, v) { values.set(k, String(v)); }, removeItem(k) { values.delete(k); } };
let rpcResult = { data: { account: { id: "user-one", email: "one@example.invalid" },
  settings: { values: { painLabel: "Achilles" }, fieldUpdatedAt: { painLabel: "2026-08-15T00:00:00.000Z" }, revision: 2 },
  healthConsents: [{ id: "synced", action: "given", consentVersion: 1 }],
  notifications: { phones: [{ createdAt: "2026-08-15" }], reminders: [{ sessionId: "canonical", sentAt: null }] },
  programmeRecords: [{ programmeId: "live", startDate: "2026-08-10", endDate: null }],
  missedReasons: [{ programmeId: "live", week: 1, reason: "" }],
  programmes: [{ id: "live" }, { id: "deleted", deletedAt: "2026-01-01" }], sessions: [{ id: "canonical" }, { id: "conflict", conflictOf: "canonical" }] } };
let reauth = { ok: true }, forgotten = 0;
const auth = { getState: () => ({ status: "authenticated", online: true }), getSession: () => ({ user: { id: "user-one" } }),
  reauthenticate: async () => reauth, forgetInstallation: async () => { forgotten++; },
  _client: { rpc: async name => { assert.ok(["export_own_account", "delete_own_account"].includes(name)); return rpcResult; } } };
const api = account.createAccountData({ auth, storage, now: () => "2026-08-16T00:00:00.000Z" });

(async () => {
  const output = await api.exportAccountData();
  assert.equal(output.schema, "tp-account-export-1");
  assert.equal(output.programmes.length, 2, "live and tombstoned programmes are portable");
  assert.equal(output.sessions.length, 2, "canonical and conflict sessions are portable");
  assert.equal(output.device.sessions.length, 1, "local-only sessions are included");
  assert.equal(output.device.syncQueue.length, 1, "dirty sync queue is included");
  /* The athlete's own tracked-field choices have to be in the file — from the account, and
     from this device, which may hold a change not yet pushed. */
  assert.equal(output.settings.values.painLabel, "Achilles", "account-scoped settings are portable");
  assert.equal(output.device.accountSettings.values.painLabel, "Achilles",
    "including the copy on this device");
  assert.equal(output.device.settings.palette, "b", "device appearance stays separate");
  /* What the athlete agreed to, and when, is their data too — including a decision this
     device has not pushed yet. */
  assert.equal(output.healthConsents[0].id, "synced", "consent decisions are portable");
  assert.equal(output.device.healthConsent.decisions[0].id, "unsent",
    "including one still queued on this device");
  assert.equal(output.notifications.reminders[0].sessionId, "canonical", "reminders are portable");
  assert.equal(output.device.schedule.anchorMonday, "2026-08-10", "and the block anchor is included");
  assert.equal(output.programmeRecords[0].startDate, "2026-08-10", "programme dates are portable");
  assert.equal(output.device.programmeRecords.records.k.startDate, "2026-08-10", "including this device's copy");
  assert.deepEqual(output.missedReasons, [{ programmeId: "live", week: 1, reason: "" }],
    "why sessions were missed is portable, a skipped question included");
  assert.equal(output.device.missedReasons.answers.k[2].reason, "Travelling", "including an answer still on this device");
  assert.deepEqual(output.device.pendingProgrammes, [{ id: "unsent", title: "Next", payload: { meta: { block: "Next" } } }],
    "a programme not in the account yet is included, and one that is there is not repeated");
  assert.equal(JSON.stringify(output).includes("secret-token"), false, "tokens are excluded");
  assert.equal(JSON.stringify(output).includes("owner-marker"), false, "owner marker is excluded");
  assert.equal(JSON.stringify(output).includes('"demo"'), false, "demo namespace is excluded");

  delete rpcResult.data.missedReasons;
  assert.deepEqual((await api.exportAccountData()).missedReasons, [], "a server without them exports none");

  rpcResult = { error: { message: "server rejected deletion" } };
  await assert.rejects(() => api.deleteAccount("password"));
  assert.ok(values.has("tp_program_v1"), "failed deletion keeps local data");
  rpcResult = { data: null };
  await api.deleteAccount("password");
  assert.equal(forgotten, 1, "successful deletion resets the auth installation");
  assert.equal([...values.keys()].some(key => key.startsWith("tp_") && !key.startsWith("tp_demo_")), false,
    "successful deletion clears all personal keys");
  assert.ok(values.has("tp_demo_sess_v1::2026-08-16::Day 1"), "successful deletion preserves demo data");
  console.log("Account export and deletion boundary tests passed.");
})().catch(error => { console.error(error); process.exit(1); });
