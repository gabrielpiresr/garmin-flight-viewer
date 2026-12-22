const crypto = require("node:crypto");
const { nightMinutesFromFlightRecordText, nightSurchargeDebitHours } = require("./nightSurcharge");

function review(message) {
  throw Object.assign(new Error(message), { review: true });
}

function inspect(page, student, adjustment) {
  const { html, rows } = page;
  if (!/^\d+$/.test(student) || !new RegExp('<option\\s+value="' + student + '"\\s+selected', 'i').test(html)
      || !html.includes("</html>") || !html.includes("Descontado Manualmente") || !rows.length) {
    throw new Error("Extrato SAGA ausente ou incompleto");
  }
  const marker = "GFV-NIGHT-SURCHARGE:" + adjustment.flight_id;
  const matches = rows.filter(r => String(r.notes).split(/\s+/).includes(marker));
  if (matches.length > 1) review("Marcador duplicado no SAGA");
  if (matches.length) {
    const row = matches[0];
    // Versões anteriores do leitor não retornam o ID, mas a linha contém o formulário.
    const receipt = row.sagaCreditId || [...html.matchAll(/<tr\b[\s\S]*?<\/tr>/gi)]
      .find(m => m[0].includes(marker))?.[0].match(/data-form-id=["']form-delete-(\d+)["']/i)?.[1];
    if (!receipt || Number(row.hours.replace(",", ".")) !== adjustment.hours ||
        row.purchaseDate !== adjustment.flight_date.split("-").reverse().join("/") || /ground/i.test(row.model)) {
      review("Adicional já lançado com dados diferentes");
    }
    return receipt;
  }
  if (html.includes(marker) || rows.some(r => String(r.notes).includes(adjustment.flight_id) ||
      (r.purchaseDate === adjustment.flight_date.split("-").reverse().join("/") &&
       Number(r.hours.replace(",", ".")) === adjustment.hours && !/GFV-NIGHT-SURCHARGE:saga_flight_\d+\b/.test(r.notes)))) {
    review("Possível lançamento anterior sem correspondência exata");
  }
  return null;
}

function terms(html, flight, adjustment, csv) {
  if (!flight || flight.flight_status !== "Realizado" || flight.$id !== adjustment.flight_id ||
      flight.school_id !== adjustment.school_id || (flight.student_user_id || flight.user_id) !== adjustment.student_user_id ||
      flight.flight_date.slice(0, 10) !== adjustment.flight_date) review("Voo ausente ou divergente");
  const minutes = nightMinutesFromFlightRecordText(csv);
  if (!csv) throw new Error("Ficha de voo indisponível");
  if (!(adjustment.hours < 0) || nightSurchargeDebitHours(minutes, adjustment.percentage) !== -adjustment.hours) {
    review("Adicional diferente da ficha de voo");
  }
  const expiration = html.match(/<input\b[^>]*name="created_at"[^>]*value="(\d{4}-\d\d-\d\d)"/i)?.[1];
  if (!expiration) throw new Error("Data do formulário SAGA ausente");
  const id = String(flight.saga_flight_id || "");
  let rate;
  if (id || flight.$id.startsWith("saga_flight_")) {
    if (!/^\d+$/.test(id)) review("Identificador SAGA ausente");
    const pattern = new RegExp('data-flight-id="' + id + '"\\s+data-flight-hour-value="([\\d.]+)"', "g");
    const values = [...html.matchAll(pattern)];
    if (values.length !== 1 || !(Number(values[0][1]) > 0)) review("Voo ou tarifa não confirmado no extrato SAGA");
    rate = Number(values[0][1]);
  }
  return { rate, expiration, minutes };
}

// O documento persiste entre execuções. A transação serializa a reserva antes do POST.
async function claim(ctx, adjustment) {
  const { db, databaseId, collectionId, permissions } = ctx;
  const key = "ns-" + crypto.createHash("sha256").update(adjustment.$id).digest("hex").slice(0, 30);
  const args = { databaseId, collectionId, documentId: key };
  const transactionId = (await db.createTransaction({ ttl: 60 })).$id;
  try {
    const tx = { ...args, transactionId };
    const prior = await db.getDocument(tx).catch(err => {
      if (Number(err.code) !== 404) throw err;
      return null;
    });
    const state = prior ? JSON.parse(prior.settings_json) : {};
    if (state.status === "sending" && Date.now() - state.at < 1800000) {
      await db.updateTransaction({ transactionId, rollback: true });
      return null;
    }
    const data = { key, settings_json: JSON.stringify({ ...state, adjustment: adjustment.$id, status: "sending", at: Date.now() }) };
    if (prior) await db.updateDocument({ ...tx, data });
    else await db.createDocument({ ...tx, data, permissions });
    await db.updateTransaction({ transactionId, commit: true });
    return { state, finish: result => db.updateDocument({ ...args, data: { settings_json: JSON.stringify({
      ...state, ...result, adjustment: adjustment.$id, at: Date.now(), checked: new Date().toISOString()
    }) } }) };
  } catch (err) {
    await db.updateTransaction({ transactionId, rollback: true }).catch(() => {});
    throw err;
  }
}

async function deliver(ctx, adjustment) {
  let lease;
  try {
    lease = await claim(ctx, adjustment);
    if (!lease) return { ok: false, status: "busy" };
    const flight = await ctx.flight(adjustment.flight_id);
    if (!flight || flight.flight_status !== "Realizado" || (flight.student_user_id || flight.user_id) !== adjustment.student_user_id) {
      review("Voo órfão ou substituído");
    }
    const student = await ctx.student(adjustment.student_user_id);
    if (!student) throw new Error("Aluno sem vínculo SAGA");
    const page = await ctx.read(student);
    let receipt = inspect(page, student, adjustment);
    const already = Boolean(receipt);
    if (!receipt) {
      if (lease.state.receipt || lease.state.blocked) review("Revisar antes de relançar");
      const details = terms(page.html, flight, adjustment, await ctx.csv(flight));
      const current = await ctx.adjustment(adjustment.$id);
      if (!current || current.$updatedAt !== adjustment.$updatedAt) review("Ajuste alterado durante a conferência");
      const after = await ctx.send(student, page, adjustment, details);
      receipt = inspect(after, student, adjustment);
      if (!receipt) throw new Error("SAGA não confirmou o débito");
    }
    const result = { ok: true, status: already ? "already_exists" : "completed", receipt, message: "", blocked: false };
    await lease.finish(result);
    return result;
  } catch (err) {
    const result = { ok: false, status: err.review ? "review" : "pending", message: String(err.message).slice(0, 240) };
    if (err.review) result.blocked = true;
    if (lease) await lease.finish(result).catch(() => {});
    return result;
  }
}

module.exports = { deliver, inspect, terms };
