const test = require("node:test");
const assert = require("node:assert/strict");
const { createManualDebit, validateDebit } = require("./manualDebit");
const input = { userId: "student", aircraftModelId: "mc", date: "2026-11-18", hours: 1.7, amount: 1694.90, reason: "Check" };

function fixture() {
  const state = { posts: 0, remote: false };
  const deps = {
    today: "2026-12-22", school: "school", db: "db", collection: "adjustments",
    adminRead: ["admin"], permissions: user => [user],
    databases: {
      async getDocument() {
        if (!state.doc) throw { code: 404 };
        return state.doc;
      },
      async createDocument(db, col, id, data, permissions) {
        if (state.doc) throw { code: 409 };
        assert.deepEqual(permissions, ["admin"]);
        state.doc = { ...data, $id: id };
      },
      async updateDocument(db, col, id, data, permissions) {
        assert.equal(state.remote, true);
        assert.equal(id, state.doc.$id);
        assert.deepEqual(permissions, ["student"]);
        Object.assign(state.doc, data);
      },
    },
    async prepare(debit, marker) {
      assert.match(marker, /^GFV-DEBIT:md-[a-f0-9]{32}$/);
      return {
        name: "Aluno", icao: "MC01", confirmed: state.remote,
        async send() {
          state.posts++;
          assert.equal(state.doc.hours, 0);
          state.remote = !state.rejected;
          if (state.timeout) throw Error("timeout");
        },
        async verify() { return state.remote; },
      };
    },
  };
  state.run = () => createManualDebit("admin", input, deps);
  return state;
}

test("valida valores e datas antes de consultar o SAGA", () => {
  for (const patch of [{ amount: -1 }, { hours: 0 }, { hours: -1 }, { hours: 0.001 },
    { date: "2026-02-30" }, { date: "2027-01-01" }, { reason: " " }, { reason: "GFV-PENALTY:x" }]) {
    assert.throws(() => validateDebit({ ...input, ...patch }, "2026-12-22"));
  }
  assert.equal(validateDebit({ ...input, amount: 0 }, "2026-12-22").amount, 0);
});

test("grava horas negativas somente após confirmação e não repete", async () => {
  const f = fixture();
  await f.run();
  assert.equal(f.doc.hours, -1.7);
  assert.equal(f.doc.created_by, "admin");
  assert.equal(f.doc.adjustment_type, "manual_debit");
  assert.equal((await f.run()).duplicate, true);
  assert.equal(f.posts, 1);
});

test("timeout depois do POST permite reconciliação sem segundo envio", async () => {
  const f = fixture();
  f.timeout = true;
  await assert.rejects(f.run(), /pendente/);
  assert.equal(f.doc.hours, 0);
  await f.run();
  assert.equal(f.doc.hours, -1.7);
  assert.equal(f.posts, 1);
});

test("sem confirmação, saldo permanece intacto", async () => {
  const f = fixture();
  f.rejected = true;
  await assert.rejects(f.run(), /pendente/);
  await assert.rejects(f.run(), /pendente/);
  assert.equal(f.posts, 1);
  assert.equal(f.doc.hours, 0);
});

test("duas abas simultâneas enviam só um débito", async () => {
  const f = fixture();
  const results = await Promise.allSettled([f.run(), f.run()]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(f.posts, 1);
});
