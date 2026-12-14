import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const asModule = (source) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const api = asModule(`
  export class BadRequest extends Error {}
  export class Unauthorized extends Error {}
  export const body = (req) => req.json();
  export const withRequestWrite = (_, fn) => fn();
  export async function handle(fn) {
    try { return Response.json(await fn()); }
    catch (error) { return Response.json({}, {status: ({Unauthorized:401,BadRequest:400,Conflict:409,NotFound:404})[error.constructor.name] ?? 500}); }
  }
`);
const projects = asModule(`
  export class Conflict extends Error {}
  export class NotFound extends Error {}
  const records = [{id:"secret",kind:"message",body:"private"}];
  export const listMessages = async () => records;
  export const sendMessage = async (author,input) => {
    const result = {id: String(records.length), author,...input};
    records.push(result);
    return result;
  };
`);
const src = (await readFile(new URL("../app/api/agent/reports/route.ts", import.meta.url), "utf8"))
  .replace('from "../../../../lib/api"', `from "${api}"`)
  .replace('from "../../../../lib/projects"', `from "${projects}"`);
const compiled = ts.transpileModule(src, { compilerOptions: {module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022} }).outputText;
const { GET, POST } = await import(asModule(compiled));
const publisher = "a".repeat(32);
const general = "b".repeat(32);
process.env.PM_AGENT_TOKEN = general;
process.env.PM_REPORT_PUBLISHER_TOKEN = publisher;
const request = (method, token, payload, key = "weekly-report:2026-W51", week = "2026-W51") =>
  new Request(`http://local/api/agent/reports?week=${week}`, {
    method,
    headers: {...(token ? {authorization: `Bearer ${token}`} : {}), "idempotency-key":key},
    ...(payload === undefined ? {} : {body:JSON.stringify(payload)}),
  });
assert.equal((await GET(request("GET"))).status,401);
assert.equal((await GET(request("GET",general))).status,401);
assert.equal((await GET(request("GET",publisher))).status,404);
assert.equal((await GET(request("GET",publisher,undefined,undefined,"2026-W00"))).status,400);
assert.equal((await POST(request("POST",publisher,{body:"safe",thread_id:"secret"}))).status,400);
assert.equal((await POST(request("POST",publisher,{body:"safe"},"wrong-key"))).status,400);
const created = await (await POST(request("POST",publisher,{body:"safe"}))).json();
assert.deepEqual(Object.keys(created).sort(),["id","sha256","week"]);
assert.equal(created.sha256.length,64);
assert.deepEqual(await (await POST(request("POST",publisher,{body:"safe"}))).json(),created);
assert.deepEqual(await (await GET(request("GET",publisher))).json(),created);
assert.equal((await POST(request("POST",publisher,{body:"changed"}))).status,409);
process.env.PM_REPORT_PUBLISHER_TOKEN = general;
assert.equal((await GET(request("GET",general))).status,401);
console.log("weekly report route checks passed");
