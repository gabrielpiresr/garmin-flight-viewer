const { createHash } = require("node:crypto");

// O identificador do lançamento vem da linha do extrato, nunca da posição na tabela.
function isDebit(row) {
  return [row.hours, row.hoursHhmm, row.rawCells?.[1]].some(v => /^\s*[-−]\s*\d/.test(v || ""));
}

async function importSagaDebits({ rows, userId, sagaId, school, allowed, mapping, existing, create }) {
  const results = [];
  if (!allowed.includes(String(sagaId))) return results;
  const known = [...existing];
  for (const row of rows.filter(isDebit)) {
    const source = String(row.sagaCreditId || "");
    const note = String(row.notes || "").trim();
    const hours = Number(String(row.hours).replace(",", ".").replace("−", "-"));
    const date = String(row.purchaseDate).split("/").reverse().join("-");
    const model = mapping[row.model];
    const skip = status => results.push({ source, status });
    if (/GFV-/i.test(note)) { skip("mirrored"); continue; }
    if (String(row.sagaUserId) !== String(sagaId) || !/^\d+$/.test(source) || !model ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0,10) !== date || !Number.isFinite(hours) ||
        hours >= 0 || hours > -0.01 || hours < -24 || /\bground\b/i.test(row.model + " " + note)) {
      skip("review"); continue;
    }
    const key = JSON.stringify([school, userId, String(sagaId), source]);
    const id = "sd-" + createHash("sha256").update(key).digest("hex").slice(0, 32);
    const doc = {
      school_id: school, student_user_id: userId, student_name: row.studentName,
      aircraft_model_id: model, aircraft_ident: row.model, adjustment_type: "saga_debit",
      hours, percentage: 0, is_night: false, occurred_at: date + "T12:00:00-03:00",
      reason: ("SAGA #" + source + " · " + (note || "Desconto manual") + " · " + row.totalValue).slice(0,1024),
      created_by: "saga-import",
    };
    const match = known.find(x => x.$id === id);
    if (match) {
      const equal = match.hours === hours && match.aircraft_model_id === model &&
        match.reason === doc.reason && match.occurred_at.slice(0,10) === date;
      skip(equal ? "existing" : "review"); continue;
    }
    if (known.some(x => x.adjustment_type === "manual_pending" ||
        (x.aircraft_model_id === model && x.hours === hours &&
          [x.flight_date, x.occurred_at?.slice(0,10)].includes(date)))) {
      skip("review"); continue;
    }
    if (create) {
      try { await create(id, doc); }
      catch (err) {
        if (err.code !== 409) throw err;
        skip("conflict"); continue;
      }
    }
    known.push({ ...doc, $id: id });
    results.push({ source, status: create ? "created" : "planned", id, doc });
  }
  return results;
}
module.exports = { isDebit, importSagaDebits };
