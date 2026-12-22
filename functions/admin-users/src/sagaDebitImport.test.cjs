const test = require("node:test");
const assert = require("node:assert/strict");
const { importSagaDebits } = require("./sagaDebitImport");
const row = { sagaUserId: "12", sagaCreditId: "80", model: "MC01", hours: "-1",
  purchaseDate: "22/08/2026", notes: "Recheck", totalValue: "R$ -957,00", studentName: "Teste" };
const opts = { rows: [row], userId: "student", sagaId: "12", allowed: ["12"],
  school: "school", mapping: { MC01: "mc" }, existing: [] };

test("repetição da mesma linha ou execução não duplica o débito", async () => {
  const existing = [];
  const create = async (id, doc) => existing.push({ ...doc, $id: id });
  const rows = [row, { ...row, hours: "6" }, { ...row, hours: "0" }, row];
  const result = await importSagaDebits({ ...opts, rows, existing, create });
  assert.deepEqual(result.map(x => x.status), ["created", "existing"]);
  await importSagaDebits({ ...opts, existing, create });
  assert.equal(existing.length, 1);
  assert.equal(existing[0].hours, -1);
});

test("protege outros alunos, espelhamentos e lançamentos ambíguos", async () => {
  assert.deepEqual(await importSagaDebits({ ...opts, allowed: [] }), []);
  for (const patch of [{ sagaUserId: "13" }, { hours: "-250" }, { sagaCreditId: "" },
    { notes: "GFV-DEBIT:md-test" }, { notes: "GFV-PENALTY:x" }, { notes: "GFV-NIGHT-SURCHARGE:x" }]) {
    const [result] = await importSagaDebits({ ...opts, rows: [{ ...row, ...patch }], create: assert.fail });
    assert.ok(["review", "mirrored"].includes(result.status));
  }
  const existing = [{ aircraft_model_id: "mc", hours: -1, occurred_at: "2026-08-22T15:00:00Z" }];
  assert.equal((await importSagaDebits({ ...opts, existing, create: assert.fail }))[0].status, "review");
});

test("conflito de gravação não atualiza lançamento anterior", async () => {
  const [result] = await importSagaDebits({ ...opts, create: async () => { throw { code: 409 }; } });
  assert.equal(result.status, "conflict");
});
