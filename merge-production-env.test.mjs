import assert from "node:assert/strict";
import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  mergeProductionEnv,
  normalizeSigningEnv,
} from "./merge-production-env.mjs";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

test("normalizes quoted and unquoted multiline PEM assignments", () => {
  const source = [
    `PRIVATE_KEY=${privateKey.trim()}`,
    `PUBLIC_KEY="${publicKey.trim()}"`,
    "ORDINARY=value",
    "",
  ].join("\n");

  const normalized = normalizeSigningEnv(source);
  assert.match(normalized, /^PRIVATE_KEY=-----BEGIN PRIVATE KEY-----\\n/);
  assert.match(normalized, /^PUBLIC_KEY=-----BEGIN PUBLIC KEY-----\\n/m);
  assert.doesNotMatch(normalized, /PUBLIC_KEY="/);
  assert.match(normalized, /^ORDINARY=value$/m);
});

test("preserves already single-line PEM assignments", () => {
  const singleLine = `PRIVATE_KEY=${privateKey.trim().replace(/\n/g, "\\n")}`;
  assert.equal(normalizeSigningEnv(singleLine), singleLine);
});

test("canonicalizes quoted and multiply escaped inline PEM assignments", () => {
  const doublyEscaped = privateKey.trim().replace(/\n/g, "\\\\n");
  const normalized = normalizeSigningEnv(`PRIVATE_KEY="${doublyEscaped}"`);
  assert.doesNotMatch(normalized, /^PRIVATE_KEY="/);
  assert.doesNotMatch(normalized, /\\\\n/);
  assert.doesNotThrow(() =>
    createPrivateKey(normalized.slice("PRIVATE_KEY=".length).replace(/\\n/g, "\n")),
  );
});

test("rejects an incomplete multiline PEM block", () => {
  assert.throws(
    () => normalizeSigningEnv("PRIVATE_KEY=-----BEGIN PRIVATE KEY-----\nabc"),
    /Incomplete PEM block for PRIVATE_KEY/,
  );
});

test("merges files and writes a private destination", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "molitva-env-"));
  try {
    const pending = path.join(directory, "pending.env");
    const signing = path.join(directory, "signing.env");
    const destination = path.join(directory, "active.env");
    fs.writeFileSync(pending, "DOCKER=true\n", "utf8");
    fs.writeFileSync(signing, `PRIVATE_KEY=${privateKey}`, "utf8");

    mergeProductionEnv(pending, signing, destination);

    const merged = fs.readFileSync(destination, "utf8");
    assert.match(merged, /^DOCKER=true$/m);
    assert.match(merged, /^# Signing keys \(managed separately\)$/m);
    assert.match(merged, /^PRIVATE_KEY=-----BEGIN PRIVATE KEY-----\\n/m);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(destination).mode & 0o777, 0o600);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
