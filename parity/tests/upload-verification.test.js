import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { verifyBytes } from "../src/uploads.js";

test("verify the returned bytes even with the correct size and metadata", async () => {
  const file = { path: "library/a.pdf", sizeBytes: 4, checksumSha256: createHash("sha256").update("abcd").digest("hex") };
  await verifyBytes(Readable.from([Buffer.from("ab"), Buffer.from("cd")]), file);
  await assert.rejects(verifyBytes(Readable.from([Buffer.from("abce")]), file), /bytes mismatch/);
});
