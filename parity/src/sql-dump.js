import { readFile } from "node:fs/promises";

const TICK = String.fromCharCode(96);

function unescapeSql(value) {
  return value.replace(/\\([0bnrtZ'"\\])/g, (_match, escaped) => {
    const replacements = {
      "0": "\0",
      b: "\b",
      n: "\n",
      r: "\r",
      t: "\t",
      Z: String.fromCharCode(26),
      "'": "'",
      '"': '"',
      "\\": "\\",
    };
    return replacements[escaped];
  });
}

function parseScalar(raw) {
  const value = raw.trim();
  if (value === "NULL") return null;
  if (value.startsWith("'") && value.endsWith("'")) {
    return unescapeSql(value.slice(1, -1));
  }
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  return value;
}

export function parseValues(valuesSql) {
  const rows = [];
  let row = [];
  let token = "";
  let inString = false;
  let escaped = false;
  let depth = 0;

  for (let index = 0; index < valuesSql.length; index += 1) {
    const character = valuesSql[index];
    if (inString) {
      token += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === "'") inString = false;
      continue;
    }
    if (character === "'") {
      inString = true;
      token += character;
    } else if (character === "(") {
      depth += 1;
      if (depth > 1) token += character;
    } else if (character === ")") {
      depth -= 1;
      if (depth === 0) {
        row.push(parseScalar(token));
        rows.push(row);
        row = [];
        token = "";
      } else token += character;
    } else if (character === "," && depth === 1) {
      row.push(parseScalar(token));
      token = "";
    } else if (depth > 0) token += character;
  }

  if (inString || depth !== 0) throw new Error("Unterminated INSERT VALUES statement");
  return rows;
}

function findStatementEnd(sql, start) {
  let inString = false;
  let escaped = false;
  for (let index = start; index < sql.length; index += 1) {
    const character = sql[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === "'") inString = false;
    } else if (character === "'") inString = true;
    else if (character === ";") return index;
  }
  throw new Error("Unterminated SQL statement");
}

function parseColumns(sql, table) {
  const marker = `CREATE TABLE ${TICK}${table}${TICK} (`;
  const start = sql.indexOf(marker);
  if (start < 0) return [];
  const end = sql.indexOf(") ENGINE=", start);
  const definition = sql.slice(start + marker.length, end);
  return definition
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith(TICK))
    .map((line) => line.slice(1, line.indexOf(TICK, 1)));
}

export function parseDump(sql, requestedTables = null) {
  const tables = {};
  const marker = `INSERT INTO ${TICK}`;
  let cursor = 0;
  while (cursor < sql.length) {
    const start = sql.indexOf(marker, cursor);
    if (start < 0) break;
    const nameStart = start + marker.length;
    const nameEnd = sql.indexOf(TICK, nameStart);
    const table = sql.slice(nameStart, nameEnd);
    const statementEnd = findStatementEnd(sql, nameEnd);
    cursor = statementEnd + 1;
    if (requestedTables && !requestedTables.includes(table)) continue;
    const valuesMarker = " VALUES ";
    const valuesStart = sql.indexOf(valuesMarker, nameEnd);
    if (valuesStart < 0 || valuesStart > statementEnd) continue;
    const columns = parseColumns(sql, table);
    const rows = parseValues(sql.slice(valuesStart + valuesMarker.length, statementEnd));
    tables[table] ??= [];
    tables[table].push(
      ...rows.map((values) => Object.fromEntries(columns.map((column, index) => [column, values[index]]))),
    );
  }

  if (requestedTables) {
    for (const table of requestedTables) tables[table] ??= [];
  }
  return tables;
}

export function listSchemaTables(sql) {
  const tables = [];
  const marker = `CREATE TABLE ${TICK}`;
  let cursor = 0;
  while (cursor < sql.length) {
    const start = sql.indexOf(marker, cursor);
    if (start < 0) break;
    const nameStart = start + marker.length;
    const nameEnd = sql.indexOf(TICK, nameStart);
    tables.push(sql.slice(nameStart, nameEnd));
    cursor = nameEnd + 1;
  }
  return tables;
}

export async function readDump(filename, requestedTables = null) {
  return parseDump(await readFile(filename, "utf8"), requestedTables);
}
