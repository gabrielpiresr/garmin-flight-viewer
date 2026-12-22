const test = require("node:test");
const assert = require("node:assert/strict");
const { snapshot, digest } = require("./sagaLedger");
const { reconcile, audit } = require("./sagaLedgerSync");

const ctx = { school: "school", userId: "student", sagaId: "9", mapping: { MC01: "m" }, money: () => 0 };
function entry(id, hours = -1) {
  return { sagaCreditId: id, sagaUserId: "9", hours: String(hours), model: "MC01",
    purchaseDate: "20/12/2026", notes: "Teste", totalValue: "R$ 0,00", expiresAt: "-" };
}
function page(rows) {
  const purchased = rows.reduce((n, r) => n + Math.max(0, +r.hours), 0);
  const removed = rows.reduce((n, r) => n - Math.min(0, +r.hours), 0);
  const html = '<html><select name="student_id"><option value="9" selected>Aluno</option></select>' +
    rows.map(r => '<form action="/credits/' + r.sagaCreditId +
      '"><input name="_method" value="DELETE"></form>').join("") + "</html>";
  return { status: 200, sagaId: "9", html, rows,
    balances: [["MC01", purchased + "h", "0h", removed + "h", (purchased - removed) + "h"]] };
}
function fixture() {
  const f = { rows: [entry("1")], docs: [], events: [] };
  f.api = {
    lock: async () => "lock", unlock: async () => {},
    read: async () => structuredClone(f.state), save: async (_, value) => { f.state = structuredClone(value); },
    history: async (event, source) => f.events.push([event, source]),
    remote: async () => snapshot(page(f.rows)), documents: async () => [...f.docs], flights: async () => [],
    removeRemote: async source => { f.rows = f.rows.filter(r => r.sagaCreditId !== source); },
    removeLocal: async doc => { f.docs = f.docs.filter(x => x.$id !== doc.$id); },
    insert: async a => {
      const doc = { $id: a.id, school_id: "school", aircraft_model_id: "m", hours: a.qty / 100,
        ...(a.qty < 0 ? { student_user_id: "student", occurred_at: a.date, adjustment_type: "saga_debit" }
          : { user_id: "student", purchase_date: a.date, amount_paid: 0 }) };
      assert.ok(!f.docs.some(d => d.$id === a.id));
      f.docs.push(doc);
      return doc;
    },
  };
  f.sync = deletion => reconcile(ctx, f.api, deletion);
  return f;
}

test("substitui o débito sem acumulá-lo e mantém a compra mesmo se a ordem mudar", async () => {
  const f = fixture();
  f.rows.push(entry("2", 5));
  await f.sync();
  const purchaseId = f.docs.find(d => d.hours > 0).$id;
  f.rows = [entry("2", 5), entry("3", -1.5)];
  await f.sync();
  await f.sync();
  assert.deepEqual(f.docs.map(d => d.hours), [5, -1.5]);
  assert.equal(f.docs[0].$id, purchaseId);
  assert.equal(f.state.report.balances[0].difference, 0);
  assert.ok(f.events.some(([event]) => event === "antes-do-estorno"));
});

test("remoção remota da última linha exige extrato completo e estável", async () => {
  const f = fixture();
  await f.sync();
  let reads = 0;
  f.api.remote = async () => snapshot(page(reads++ ? [entry("1")] : []));
  await assert.rejects(f.sync(), /mudou/);
  assert.equal(f.docs.length, 1);
  f.api.remote = async () => snapshot(page([]));
  await f.sync();
  assert.equal(f.docs.length, 0);
});

test("exclusão local só prossegue após confirmação remota", async () => {
  const f = fixture();
  await f.sync();
  const deletion = { key: "d:" + f.docs[0].$id };
  const original = f.api.removeRemote;
  f.api.removeRemote = async () => {};
  await assert.rejects(f.sync(deletion), /não confirmada/);
  assert.equal(f.docs.length, 1);
  f.api.removeRemote = original;
  await f.sync(deletion);
  assert.equal(f.docs.length + f.rows.length, 0);
});

test("recusa páginas parciais, IDs repetidos e aluno incorreto", () => {
  const data = page([entry("1")]);
  assert.throws(() => snapshot({ ...data, status: 500 }));
  assert.throws(() => snapshot({ ...data, rows: [] }));
  assert.throws(() => snapshot({ ...data, sagaId: "10" }));
  assert.throws(() => snapshot(page([entry("1"), entry("1")])));
});

test("reconhece o ID do piloto sem novo desconto e bloqueia alterações inesperadas", async () => {
  const f = fixture();
  f.docs.push({ $id: "sd-" + digest(["school", "student", "9", "1"]), school_id: "school",
    student_user_id: "student", aircraft_model_id: "m", occurred_at: "2026-12-20", hours: -1 });
  await f.sync();
  f.rows = [entry("1", -2)];
  const report = await f.sync();
  assert.equal(f.docs.length, 1);
  assert.equal(f.docs[0].hours, -1);
  assert.ok(report.warnings.length);
});

test("ativação preserva histórico e inclui novos débitos sem repetir", async () => {
  const f = fixture();
  f.rows.push(entry("2", -0.5));
  const run = () => reconcile({ ...ctx, reviewThrough: 1 }, f.api);
  assert.match((await run()).warnings.join(" "), /anterior à ativação/);
  await run();
  assert.deepEqual(f.docs.map(x => x.hours), [-0.5]);
});

test("separa Ground pelo nome e aceita resumo noturno em linha própria", () => {
  const data = page([entry("1", 1)]);
  data.balances.push(["MC01 - NOT","0h","0h","0h","0h"], ["GROUND","2h","2h","0h","0h"]);
  data.rows.push({ ...entry("2",2), model: "GROUND" });
  const displayed = audit(snapshot(data), [
    {user_id:"student",aircraft_model_id:"m",aircraft_model_name:"Ground School - MC01",hours:2},
    {user_id:"student",aircraft_model_id:"m",aircraft_model_name:"MC01",hours:1}
  ], [{modelId:"m",ground:true,minutes:120}], {MC01:"m",GROUND:"m"});
  assert.deepEqual(displayed.map(x=>x.difference),[0,0]);
});

test("auditoria registra diferença de arredondamento sem alterar o saldo", () => {
  const remote = { totals: new Map([["MC01", [0, 207, 0, -207]]]) };
  const flights = [1, 2].map(() => ({ minutes: 62, modelId: "m", ground: false }));
  assert.equal(audit(remote, [], flights, ctx.mapping)[0].difference, 0.01);
});
