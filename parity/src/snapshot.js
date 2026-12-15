import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

export const sha256 = (value) => createHash("sha256").update(value).digest("hex");

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function rowsChecksum(rows) {
  return sha256(canonicalJson(rows));
}

function mimeType(filename, bytes) {
  if (bytes.subarray(0, 4).toString("hex") === "25504446") return "application/pdf";
  if (bytes.subarray(0, 3).toString("hex") === "ffd8ff") return "image/jpeg";
  if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "image/png";
  if (filename.toLowerCase().endsWith(".webp")) return "image/webp";
  return "application/octet-stream";
}

async function walk(root, current = root) {
  const entries = await readdir(current, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const absolute = path.join(current, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(root, absolute)));
    else if (entry.isFile()) files.push({ absolute, relative: path.relative(root, absolute) });
  }
  return files;
}

export async function inventoryUploads(root) {
  const sourceFiles = await walk(root);
  const files = [];
  for (const source of sourceFiles) {
    const bytes = await readFile(source.absolute);
    const details = await stat(source.absolute);
    files.push({
      path: source.relative.split(path.sep).join("/"),
      sizeBytes: details.size,
      checksumSha256: sha256(bytes),
      mimeType: mimeType(source.relative, bytes),
    });
  }
  return {
    root,
    count: files.length,
    totalBytes: files.reduce((total, file) => total + file.sizeBytes, 0),
    checksumSha256: rowsChecksum(files),
    files,
  };
}

export async function checksumFile(filename) {
  return sha256(await readFile(filename));
}
