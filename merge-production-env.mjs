import fs from "node:fs";
import { pathToFileURL } from "node:url";

export function normalizeSigningEnv(source) {
  const lines = source.split(/\r?\n/);
  const output = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const match = line.match(
      /^([A-Za-z_][A-Za-z0-9_]*)=(["']?)(-----BEGIN ([A-Z0-9 ]+)-----)$/,
    );

    if (!match) {
      const inline = line.match(
        /^([A-Za-z_][A-Za-z0-9_]*)=(["']?)(-----BEGIN [A-Z0-9 ]+-----.*)\2$/,
      );
      if (inline) {
        const [, name, , value] = inline;
        const canonical = value
          .replace(/\\+(?:r\\+)?n/g, "\n")
          .replace(/\r?\n/g, "\\n");
        output.push(`${name}=${canonical}`);
      } else {
        output.push(line);
      }
      continue;
    }

    const [, name, quote, begin, label] = match;
    const end = `-----END ${label}-----`;
    const pemLines = [begin];
    let foundEnd = false;

    while (index + 1 < lines.length) {
      index += 1;
      const pemLine = lines[index];
      const expectedEnd = quote ? `${end}${quote}` : end;
      if (pemLine === expectedEnd) {
        pemLines.push(end);
        foundEnd = true;
        break;
      }
      pemLines.push(pemLine);
    }

    if (!foundEnd) throw new Error(`Incomplete PEM block for ${name}`);
    output.push(`${name}=${pemLines.join("\\n")}`);
  }

  return output.join("\n");
}

export function mergeProductionEnv(
  pendingPath,
  signingPath,
  destinationPath,
) {
  const pending = fs.readFileSync(pendingPath, "utf8").replace(/\s*$/, "");
  const signing = normalizeSigningEnv(
    fs.readFileSync(signingPath, "utf8"),
  ).replace(/^(?:\r?\n)+/, "");

  fs.writeFileSync(
    destinationPath,
    `${pending}\n\n# Signing keys (managed separately)\n${signing.replace(/\s*$/, "")}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
  fs.chmodSync(destinationPath, 0o600);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [, , pendingPath, signingPath, destinationPath] = process.argv;
  if (!pendingPath || !signingPath || !destinationPath) {
    console.error(
      "Usage: node merge-production-env.mjs <pending> <signing-keys> <destination>",
    );
    process.exit(2);
  }
  mergeProductionEnv(pendingPath, signingPath, destinationPath);
}
