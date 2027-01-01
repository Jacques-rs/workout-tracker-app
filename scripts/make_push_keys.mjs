#!/usr/bin/env node
/* Makes the keys that sign notifications, once, for docs/private-beta-runbook.md § Turning on
   the session reminder. Writes them to .env.push, which git ignores, and prints only the public
   one. Making new ones later cuts off every phone that has the reminder on. */
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const url = bytes => Buffer.from(bytes).toString("base64url");

export async function makeKeys() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return {
    VAPID_PUBLIC_KEY: url(await crypto.subtle.exportKey("raw", pair.publicKey)),
    VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey("jwk", pair.privateKey)).d,
    VAPID_SUBJECT: "https://jacques-rs.github.io/workout-tracker-app/privacy.html",
    PUSH_SENDER_TOKEN: url(crypto.getRandomValues(new Uint8Array(32)))
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const file = fileURLToPath(new URL("../.env.push", import.meta.url));
  if (existsSync(file)) {
    console.error(".env.push already exists. Delete it yourself if you really want new keys.");
    process.exit(1);
  }
  const keys = await makeKeys();
  writeFileSync(file, Object.entries(keys).map(([name, value]) => `${name}=${value}\n`).join(""), { mode: 0o600, flag: "wx" });
  console.log("Saved to .env.push. Public key, for js/auth-config.js:\n" + keys.VAPID_PUBLIC_KEY);
}
