const { createHash } = require("node:crypto");

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function validateDebit(input, today) {
  const { userId, aircraftModelId, date, hours, amount, reason } = input || {};
  if (![userId, aircraftModelId, reason, date].every(x => typeof x === "string" && x.trim())) {
    fail("Informe aluno, modelo, data e motivo.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date || date > today) fail("Data inválida ou futura.");
  const decimal = n => Number.isFinite(n) && /^\d{1,9}(\.\d{1,2})?$/.test(String(n));
  if (!decimal(hours) || hours <= 0 || !decimal(amount) || amount < 0) {
    fail("Informe horas positivas e valor total a partir de zero, com até duas casas decimais.");
  }
  if (reason.trim().length > 150 || /\bGFV-|\bground\b/i.test(reason)) {
    fail("Use até 150 caracteres, sem marcadores internos ou referências a Ground School.");
  }
  return { userId, aircraftModelId, date, hours, amount, reason: reason.trim().replace(/\s+/g, " ") };
}

async function createManualDebit(actor, input, deps) {
  const { school, db, collection, databases, permissions, prepare, today } = deps;
  const debit = validateDebit(input, today);
  const { userId, aircraftModelId, date, hours, amount, reason } = debit;
  // A mesma operação, inclusive em outra aba ou após timeout, usa a mesma chave.
  const hash = createHash("sha256").update(JSON.stringify([school, debit])).digest("hex");
  const id = "md-" + hash.slice(0, 32);
  const marker = "GFV-DEBIT:" + id;
  const args = [db, collection, id];
  const existing = await databases.getDocument(...args).catch(err => {
    if (err.code !== 404) throw err;
    return null;
  });
  if (existing?.adjustment_type === "manual_debit") return { ok: true, id, duplicate: true };
  const saga = await prepare(debit, marker);
  const note = reason + " · " + amount.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  // Reserva atômica antes do POST. Uma repetição só verifica o extrato do SAGA.
  if (!existing) {
    try {
      await databases.createDocument(...args, {
        school_id: school, student_user_id: userId, student_name: saga.name,
        aircraft_model_id: aircraftModelId, aircraft_ident: saga.icao,
        adjustment_type: "manual_pending", hours: 0, percentage: 0, is_night: false,
        reason: note + " · A confirmar: " + hours + " h", created_by: actor,
        occurred_at: date + "T12:00:00-03:00",
      }, deps.adminRead);
    } catch (err) {
      if (err.code === 409) fail("Lançamento em processamento. Consulte o extrato antes de repetir.", 409);
      throw err;
    }
  }
  try {
    if (!saga.confirmed && !existing) await saga.send();
    if (!saga.confirmed && !(await saga.verify())) throw new Error("Sem confirmação");
    await databases.updateDocument(...args, {
      adjustment_type: "manual_debit", hours: -hours, reason: note,
    }, permissions(userId));
    return { ok: true, id };
  } catch {
    fail("Débito pendente de confirmação. Confira o SAGA e repita com os mesmos dados para verificar sem novo envio. Referência " + id, 502);
  }
}

module.exports = { createManualDebit, validateDebit };
