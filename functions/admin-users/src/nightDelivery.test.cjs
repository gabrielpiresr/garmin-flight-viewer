const { test } = require("node:test");
const assert = require("node:assert/strict");
const { deliver, inspect, terms } = require("./nightDelivery");
const d = { $id: "night-saga_flight_10", flight_id: "saga_flight_10", flight_date: "2026-10-07",
  student_user_id: "u", school_id: "school", hours: -0.27, percentage: 15, $updatedAt: "now" };
const f = { ...d, $id: d.flight_id, flight_status: "Realizado", saga_flight_id: "10" };
const row = { sagaCreditId: "755", hours: "-0.27", model: "MC01", purchaseDate: "07/10/2026", notes: "GFV-NIGHT-SURCHARGE:saga_flight_10" };
const html = '<option value="146" selected>Descontado Manualmente<input name="created_at" value="2026-12-22"><a data-flight-id="10" data-flight-hour-value="997.00"></a></html>';
const csv = "#GFV_META_V1:" + Buffer.from(JSON.stringify({legs:[{nightTime:"01:48"}]})).toString("base64");
function setup() {
  let data;
  const db = {
    createTransaction: async () => ({ $id: "tx" }), updateTransaction: async () => {},
    getDocument: async () => { if (data) return data; throw Object.assign(Error(), {code:404}); },
    createDocument: async args => { data = args.data; }, updateDocument: async args => { data = args.data; },
  };
  const page = {html,rows:[{hours:"1",notes:""}]};
  return {db,page,flight:async()=>f,student:async()=>"146",csv:async()=>csv,adjustment:async()=>d,
    read:async()=>page,send:async()=>{throw Error("timeout");}};
}
test("validade do formulário e tarifa histórica, sem trocar a data do voo",()=>{
  assert.deepEqual(terms(html,f,d,csv),{expiration:"2026-12-22",minutes:108,rate:997});
  assert.throws(()=>terms(html,f,{...d,hours:-0.54},csv));
  assert.throws(()=>terms(html,{...f,saga_flight_id:"11"},d,csv));
});
test("não aceita extrato incompleto, aluno errado, débito divergente ou duplicado",()=>{
  for (const rows of [[],[row,row],[{...row,hours:"-1"}],[{...row,notes:"ajuste manual"}]]) {
    assert.throws(()=>inspect({html,rows},"146",d));
  }
  assert.throws(()=>inspect({html,rows:[row]},"147",d));
});
test("falha antes do envio permite reprocessar apenas uma vez",async()=>{
  const c=setup();
  assert.equal((await deliver(c,d)).status,"pending");
  let count=0;
  c.send=async()=>{count++;c.page.rows.push(row);return c.page;};
  assert.equal((await deliver(c,d)).status,"completed");
  assert.equal((await deliver(c,d)).status,"already_exists");
  c.page.rows.pop();
  assert.equal((await deliver(c,d)).status,"review");
  assert.equal(count,1);
});
test("resposta perdida após gravação não repete a cobrança",async()=>{
  const c=setup();
  let count=0;
  c.send=async()=>{count++;c.page.rows.push(row);throw Error("timeout");};
  assert.equal((await deliver(c,d)).status,"pending");
  assert.equal((await deliver(c,d)).receipt,"755");
  assert.equal(count,1);
});
test("lê o recibo na linha do marcador quando o leitor legado não fornece o ID",()=>{
  const page = {html: html.replace("</html>", '<tr><td>'+row.notes+'</td><td data-form-id="form-delete-755"></td></tr></html>'),
    rows:[{...row,sagaCreditId:undefined}]};
  assert.equal(inspect(page,"146",d),"755");
});
test("voo excluído vai para revisão",async()=>{
  const c=setup();
  c.flight=async()=>null;
  assert.equal((await deliver(c,d)).status,"review");
});
