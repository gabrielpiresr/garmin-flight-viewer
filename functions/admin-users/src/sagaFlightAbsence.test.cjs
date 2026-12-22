const { test } = require("node:test");
const assert = require("node:assert/strict");
const src = require("node:fs").readFileSync(__dirname + "/main.js", "utf8");
const factory = new Function("sagaFetch","isSagaLoginResponse","SAGA_BASE_URL",
  src.slice(src.indexOf("function sagaFlightAbsenceGuard("),src.indexOf("async function adoptDeletedSagaFlightIds(")) +
  "\nreturn sagaFlightAbsenceGuard;");
const found = { status:200, html:'<title>Ficha NT02</title><a href="/flight_records/pdf/1923">' };
const ok = {status:200,html:"%PDF-1.4"};
for (const [name, result, anchor, expected] of [
  ["ficha do Murilo fora do período",found,ok,false],
  ["ficha PDF",ok,ok,false],
  ["sessão expirada",{status:302},ok,false],
  ["erro do servidor",{status:500},ok,false],
  ["resposta vazia",{status:200},ok,false],
  ["timeout",null,ok,false],
  ["rota indisponível",{status:404},{status:404},false],
  ["ausência confirmada",{status:404},ok,true],
  ["remoção confirmada",{status:410},ok,true],
]) test(name, async () => {
  const guard = factory(async (path, options) => {
    assert.equal(options.method,"GET");
    const r = path.endsWith("/1923") ? result : anchor;
    if (!r) throw new Error("timeout");
    return {response:{status:r.status,headers:new Headers()},html:r.html || ""};
  },()=>false,"https://saga.invalid");
  assert.equal(await guard(new Map(),new Set(["1922"]),[])("1923"),expected);
});
test("proteção antecede a troca de ID e a exclusão",()=>{
  const body = src.split("async function adoptDeletedSagaFlightIds(")[1].split(/\n}\r?\n/)[0];
  const guard = body.indexOf("if (!await confirmedMissing(stale.key)) continue;");
  assert.ok(guard > 0 && guard < body.indexOf("pickFirstSagaSuccessor(") && guard < body.indexOf("deleteLocalSagaDuplicateFlight("));
});
