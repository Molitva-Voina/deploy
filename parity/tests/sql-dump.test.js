import assert from "node:assert/strict";
import test from "node:test";
import { listSchemaTables, parseDump, parseValues } from "../src/sql-dump.js";

test("parseValues preserves commas, quotes and MySQL escapes",()=>{
  assert.deepEqual(parseValues("(1,'one, two','line\\nnext','it\\'s',NULL),(2,'x','','',0)"),[
    [1,"one, two","line\nnext","it's",null],
    [2,"x","","",0],
  ]);
});

test("parseDump maps CREATE columns to INSERT values",()=>{
  const sql = "CREATE TABLE `things` (\n  `id` int,\n  `name` text\n) ENGINE=X;\nINSERT INTO `things` VALUES (7,'семь');";
  assert.deepEqual(listSchemaTables(sql),["things"]);
  assert.deepEqual(parseDump(sql,["things"]),{ things:[{ id:7,name:"семь" }] });
});
