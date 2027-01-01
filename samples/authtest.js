/* Dependency-free tests for the browser auth state machine. */
"use strict";

const configModule = require("../js/auth-config.js");
const authModule = require("../js/auth-client.js");
const authUiModule = require("../js/auth-ui.js");

let failures = 0;
function ok(condition, message) {
  if (condition) console.log("  ok   " + message);
  else { console.error("  FAIL " + message); failures++; }
}
function same(actual, expected, message) {
  ok(JSON.stringify(actual) === JSON.stringify(expected),
    `${message}${JSON.stringify(actual) === JSON.stringify(expected) ? "" : `\n       expected ${JSON.stringify(expected)}\n       got      ${JSON.stringify(actual)}`}`);
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: key => map.has(key) ? map.get(key) : null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
    snapshot: () => Object.fromEntries(map)
  };
}

function fakeSupabase(initialSession = null) {
  let listener = null;
  let session = initialSession;
  let nextSignIn = initialSession;
  const calls = [];
  const auth = {
    onAuthStateChange(callback) { listener = callback; return { data: { subscription: { unsubscribe(){} } } }; },
    async initialize() { if (listener) listener(session ? "SIGNED_IN" : "INITIAL_SESSION", session); return { error: null }; },
    async signInWithPassword(credentials) {
      calls.push(["signInWithPassword", credentials]);
      session = nextSignIn;
      return session ? { data: { session }, error: null }
        : { data: null, error: { code: "invalid_credentials" } };
    },
    async resetPasswordForEmail(email, options) {
      calls.push(["resetPasswordForEmail", email, options]); return { data: {}, error: null };
    },
    async updateUser(attributes) { calls.push(["updateUser", attributes]); return { data: { user: session && session.user }, error: null }; },
    async signInWithOAuth(credentials) { calls.push(["signInWithOAuth", credentials]); return { data: {}, error: null }; },
    async getSession() { return { data: { session }, error: null }; },
    async signOut(options) { calls.push(["signOut", options]); session = null; return { error: null }; },
    async refreshSession() { calls.push(["refreshSession"]); return { data: { session }, error: null }; }
  };
  return {
    createClient(url, key, options) { calls.push(["createClient", url, key, options]); return { auth }; },
    calls,
    emit(event, value) { session = value; if (listener) listener(event, value); },
    setNextSignIn(value) { nextSignIn = value; }
  };
}

function person(id, email = `${id}@example.invalid`) {
  return { user: { id, email, email_confirmed_at: "2026-01-01T00:00:00Z" },
    access_token: "not-logged", refresh_token: "not-logged" };
}

function makeClient({ storage = memoryStorage(), fake = fakeSupabase(), href = "https://example.test/app/",
  search = "", hash = "", online = true, fetch = null, settingsTimeoutMs, signOutWaitMs } = {}) {
  const historyCalls = [];
  const location = new URL(href);
  if (search) location.search = search;
  if (hash) location.hash = hash;
  const config = { url: "https://project.supabase.co", publishableKey: "sb_publishable_test",
    storageKey: "tp_supabase_auth_v1", ownerKey: "tp_auth_owner_v1",
    redirectUrl: new URL("./", location.href).href };
  const listeners = {};
  const client = authModule.createAuthClient({
    createClient: fake.createClient,
    config, storage, location,
    history: { replaceState(_a, _b, url) { historyCalls.push(url); } },
    navigator: { onLine: online },
    fetch, settingsTimeoutMs, signOutWaitMs,
    addWindowListener(name, handler) { listeners[name] = handler; }
  });
  return { client, fake, storage, historyCalls, listeners, config };
}

(async () => {
  console.log("\nauth configuration and callback parsing");
  same(configModule.resolve(new URL("http://localhost:8000/")).url, "http://127.0.0.1:54321",
    "localhost uses the local Supabase stack");
  same(configModule.resolve(new URL("https://jacques-rs.github.io/workout-tracker-app/")).url,
    "https://oaogomaucuzaelxhogce.supabase.co", "the deployed origin uses the hosted project");
  same(configModule.redirectUrl(new URL("https://example.test/app/#type=invite&access_token=x")),
    "https://example.test/app/", "the callback URL drops auth fragments and keeps the subpath");
  same(authModule.authReturn({ search: "", hash: "#type=invite&access_token=x" }).flow,
    "invite", "invite is captured before the SDK cleans the URL");
  same(authModule.authReturn({ search: "", hash: "#type=recovery&access_token=x" }).flow,
    "recovery", "recovery is captured too");
  same(authModule.authReturn({ search: "", hash: "#error_code=otp_expired&error_description=Expired" }).errorCode,
    "otp_expired", "redirect errors are retained for useful UI copy");

  console.log("\ninvite acceptance and password setup");
  {
    const fake = fakeSupabase(person("user-one", "one@example.invalid"));
    const ctx = makeClient({ fake, hash: "#type=invite&access_token=secret&refresh_token=secret" });
    await ctx.client.init(); await tick();
    same(ctx.client.getState().status, "setup-required", "an invite session requires password setup");
    ok(!ctx.client.canAccessCached(), "unfinished account setup does not expose cached personal training");
    same(ctx.client.getState().owner, {
      userId: "user-one", email: "one@example.invalid", signedOut: false, pendingFlow: "invite"
    }, "the first verified account binds the installation without storing tokens");
    same(ctx.historyCalls, ["https://example.test/app/"], "auth credentials are removed from browser history");
    const result = await ctx.client.updatePassword("strong123");
    ok(result.ok, "the invited user can set a password");
    same(ctx.client.getState().status, "authenticated", "password setup completes the account");
    ok(ctx.client.canAccessCached(), "an authenticated owner may open cached personal training");
    same(JSON.parse(ctx.storage.snapshot().tp_auth_owner_v1).pendingFlow, null,
      "unfinished setup does not survive after success");
  }

  console.log("\nlocal sign-out and remembered offline ownership");
  {
    const storage = memoryStorage({ tp_program_v1: "personal-program", "tp_sess_v1::date::day": "workout" });
    const fake = fakeSupabase(person("user-one", "one@example.invalid"));
    const ctx = makeClient({ fake, storage });
    await ctx.client.init(); await tick();
    const result = await ctx.client.signOutLocal();
    ok(result.ok, "local sign-out succeeds");
    same(fake.calls.find(call => call[0] === "signOut")[1], { scope: "local" },
      "sign-out affects this browser session only");
    same(storage.snapshot().tp_program_v1, "personal-program", "sign-out preserves the cached programme");
    same(storage.snapshot()["tp_sess_v1::date::day"], "workout", "sign-out preserves cached workouts");
    ok(JSON.parse(storage.snapshot().tp_auth_owner_v1).signedOut, "the explicit signed-out state is remembered");
    ok(!ctx.client.canImport(), "an explicitly signed-out owner must sign in before importing");
    ok(!ctx.client.canAccessCached(), "explicit sign-out also hides cached personal training");

    /* What has to leave the account before the phone can no longer reach it. */
    const leaving = makeClient({ fake: fakeSupabase(person("user-one", "one@example.invalid")), signOutWaitMs: 5 });
    await leaving.client.init(); await tick();
    const seen = [];
    leaving.client.beforeSignOut(() => { seen.push(leaving.client.getState().status); return new Promise(() => {}); });
    leaving.client.beforeSignOut(() => { throw new Error("broken"); });
    ok((await leaving.client.signOutLocal()).ok, "sign-out goes ahead although that work hangs or fails");
    same([seen, leaving.client.getState().status], [["authenticated"], "guest"], "and it ran while still signed in");

    const offline = makeClient({ storage, fake: fakeSupabase(null), online: false });
    await offline.client.init(); await tick();
    same(offline.client.getState().status, "guest", "explicit sign-out remains signed out while offline");
  }

  {
    const owner = { userId: "user-one", email: "one@example.invalid", signedOut: false, pendingFlow: null };
    const storage = memoryStorage({ tp_auth_owner_v1: JSON.stringify(owner) });
    const ctx = makeClient({ storage, fake: fakeSupabase(null), online: false });
    await ctx.client.init(); await tick();
    same(ctx.client.getState().status, "offline-owner", "a remembered owner is not locked out without signal");
    ok(ctx.client.canImport(), "that remembered owner may import locally while offline");
    ok(ctx.client.canAccessCached(), "that remembered owner may open cached workouts while offline");
  }

  console.log("\ninstallation ownership conflict");
  {
    const dates = { tp_outline_v1: "[1]", tp_programme_undo_v1: "{}", tp_library_v1: "[2]", tp_programme_records_v1: "{}" };
    const owner = { userId: "user-one", email: "one@example.invalid", signedOut: true, pendingFlow: null };
    const storage = memoryStorage({ tp_auth_owner_v1: JSON.stringify(owner), tp_program_v1: "keep-me", ...dates });
    const fake = fakeSupabase(null);
    fake.setNextSignIn(person("user-two", "two@example.invalid"));
    const ctx = makeClient({ storage, fake });
    await ctx.client.init(); await tick();
    const result = await ctx.client.signIn("two@example.invalid", "strong123");
    ok(!result.ok && result.error.code === "account_conflict", "a different account is rejected");
    same(JSON.parse(storage.snapshot().tp_auth_owner_v1).userId, "user-one", "the original device owner is unchanged");
    same(storage.snapshot().tp_program_v1, "keep-me", "the conflict deletes no workout data");
    ok(Object.keys(dates).every(k => storage.snapshot()[k] === dates[k]), "nor any programme dates");
    same(ctx.client.getState().status, "conflict", "the UI receives an explicit conflict state");
    ok(!ctx.client.canAccessCached(), "an account conflict never exposes the bound owner's cache");
  }

  console.log("\naccount-service failure and cached access");
  {
    const owner = { userId: "user-one", email: "one@example.invalid", signedOut: false, pendingFlow: null };
    const storage = memoryStorage({ tp_auth_owner_v1: JSON.stringify(owner) });
    const client = authModule.createAuthClient({ createClient: null,
      config: { ownerKey: "tp_auth_owner_v1" }, storage, location: {}, navigator: { onLine: true } });
    same(client.getState().status, "unavailable", "missing account services are explicit");
    ok(client.canAccessCached(), "a known owner keeps cached access when account services are unavailable");
    ok(!client.canImport(), "but a new personal import still requires a working authenticated boundary");
  }

  console.log("\nrecovery and public surface");
  {
    const ctx = makeClient({ fake: fakeSupabase(null) });
    await ctx.client.init(); await tick();
    const result = await ctx.client.requestRecovery("unknown@example.invalid");
    ok(result.ok, "recovery returns a generic success");
    const call = ctx.fake.calls.find(item => item[0] === "resetPasswordForEmail");
    same(call[2], { redirectTo: "https://example.test/app/" }, "recovery returns to the exact app subpath");
    same(typeof ctx.client.signUp, "undefined", "the browser auth API exposes no public sign-up path");
  }

  console.log("\nGoogle sign-in");
  {
    const settingsCalls = [];
    const settings = google => async (url, options) => {
      settingsCalls.push([url, options]);
      return { ok: true, async json() { return { external: { google } }; } };
    };
    const ctx = makeClient({ fake: fakeSupabase(null), fetch: settings(true) });
    await ctx.client.init(); await tick();
    ok((await ctx.client.signInWithGoogle()).ok, "an enabled provider starts the Google redirect");
    same(settingsCalls[0][0], "https://project.supabase.co/auth/v1/settings", "the provider check asks the project");
    same(settingsCalls[0][1].headers, { apikey: "sb_publishable_test" }, "and sends only the publishable key");
    same(ctx.fake.calls.find(call => call[0] === "signInWithOAuth")[1], { provider: "google", options: {
      redirectTo: "https://example.test/app/", queryParams: { prompt: "select_account" }
    } }, "Google returns to the exact app subpath and always offers an account choice");

    const disabled = makeClient({ fake: fakeSupabase(null), fetch: settings(false) });
    await disabled.client.init(); await tick();
    const refused = await disabled.client.signInWithGoogle();
    same(refused.error && refused.error.code, "provider_disabled",
      "a disabled provider is refused in the app, not on a raw error page");
    ok(!disabled.fake.calls.some(call => call[0] === "signInWithOAuth"), "and never leaves the app");

    const failing = makeClient({ fake: fakeSupabase(null),
      fetch: async () => ({ ok: false, async json() { return {}; } }) });
    await failing.client.init(); await tick();
    same((await failing.client.signInWithGoogle()).error.code, "auth_unavailable",
      "an unreadable provider check refuses in the app instead of guessing");
    ok(!failing.fake.calls.some(call => call[0] === "signInWithOAuth"), "so a failing check never leaves the app either");

    const stalled = makeClient({ fake: fakeSupabase(null), fetch: () => new Promise(() => {}), settingsTimeoutMs: 20 });
    await stalled.client.init(); await tick();
    same((await stalled.client.signInWithGoogle()).error.code, "network_error",
      "a stalled provider check times out, so the button can be tapped again");
    ok(stalled.client.getState().online, "and a timeout does not mark the whole app offline");

    const offline = makeClient({ fake: fakeSupabase(null), fetch: settings(true), online: false });
    await offline.client.init(); await tick();
    same((await offline.client.signInWithGoogle()).error.code, "network_error",
      "Google sign-in needs a connection and says so");

    const returned = makeClient({ fake: fakeSupabase(person("user-one", "one@example.invalid")),
      hash: "#access_token=secret&refresh_token=secret&token_type=bearer" });
    await returned.client.init(); await tick();
    same(returned.client.getState().status, "authenticated", "a Google return signs in without password setup");
    same(returned.historyCalls, ["https://example.test/app/"], "the Google tokens are removed from browser history");

    const owner = { userId: "user-one", email: "one@example.invalid", signedOut: true, pendingFlow: null };
    const bound = makeClient({ storage: memoryStorage({ tp_auth_owner_v1: JSON.stringify(owner) }),
      fake: fakeSupabase(person("user-two", "two@example.invalid")),
      hash: "#access_token=secret&refresh_token=secret" });
    await bound.client.init(); await tick();
    same(bound.client.getState().status, "conflict", "a different Google account cannot take over a bound installation");

    const uninvited = makeClient({ fake: fakeSupabase(null),
      hash: "#error=access_denied&error_code=signup_disabled&error_description=Signups+not+allowed+for+this+instance" });
    await uninvited.client.init(); await tick();
    same(uninvited.client.getState().error.code, "signup_disabled", "an uninvited Google account is recognised");
    ok(/not invited/.test(uninvited.client.getState().error.message),
      "and explained in the app's words rather than the server's");
  }

  ok(authUiModule.validPassword("letters1"), "the configured letters-and-digits password rule passes");
  ok(!authUiModule.validPassword("lettersonly"), "a password without a digit is rejected before the request");
  ok(!authUiModule.validPassword("12345678"), "a password without a letter is rejected before the request");

  console.log(failures ? `\n${failures} FAILED\n` : "\nall passed\n");
  process.exit(failures ? 1 : 0);
})().catch(error => {
  console.error("auth tests failed: " + error.message);
  process.exit(1);
});
