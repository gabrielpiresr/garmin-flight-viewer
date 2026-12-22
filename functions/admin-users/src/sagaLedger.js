const { createHash } = require("node:crypto");

function ensure(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { status: 409 });
}
function digest(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
}
function units(value) {
  const text = String(value).trim().replace(",", ".").replace("−", "-");
  ensure(/^-?\d+(?:\.\d+)?$/.test(text), "Quantidade de horas inválida.");
  return Math.round(Number(text) * 100);
}
function base(model) {
  return String(model).trim().toUpperCase().replace(/\s*-\s*(NOT|IFR)$/, "");
}
function dateOf(doc) {
  return (doc.purchase_date || doc.occurred_at || "").slice(0, 10);
}
function signature(doc) {
  return digest([doc.$id, doc.aircraft_model_id, doc.hours, dateOf(doc),
    doc.amount_paid, doc.reason, doc.notes, doc.adjustment_type, doc.expires_at]);
}

// Nunca inferir exclusão de uma janela de datas, página de login ou tabela parcial.
function snapshot({ html, status, sagaId, rows, balances }) {
  ensure(status === 200 && /<\/html\s*>/i.test(html), "Página do SAGA incompleta.");
  const student = [...html.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)]
    .find(([, attrs]) => /(?:name|id)=["']student_id["']/i.test(attrs));
  const selected = [...(student?.[2] || "").matchAll(/<option\b([^>]*)>/gi)].some(([, attrs]) =>
    /\bselected\b/i.test(attrs) && attrs.match(/\bvalue=["'](\d+)["']/i)?.[1] === String(sagaId));
  ensure(selected && balances?.length, "Aluno ou totais do SAGA não confirmados.");
  const totals = new Map();
  const labels = new Set();
  const discrepancies = [];
  for (const [label, bought, flown, removed, balance] of balances) {
    const model = base(label);
    const values = [bought, flown, removed, balance].map(v => units(String(v).split("h")[0]));
    ensure(model && !labels.has(label), "Resumo do SAGA repetido: " + label);
    labels.add(label);
    if (Math.abs(values[0] - values[1] - values[2] - values[3]) > 1) {
      discrepancies.push("Saldo interno do SAGA divergente: " + label);
    }
    const prior = totals.get(model);
    totals.set(model, prior ? values.map((value, i) => value + prior[i]) : values);
  }
  const seen = new Set();
  const sums = new Map();
  for (const row of rows) {
    const id = row.sagaCreditId;
    ensure(/^\d+$/.test(id) && !seen.has(id) && String(row.sagaUserId) === String(sagaId),
      "Lançamento sem ID válido ou repetido.");
    seen.add(id);
    const model = base(row.model);
    const qty = units(row.hours);
    const pair = sums.get(model) || [0, 0];
    pair[qty < 0 ? 1 : 0] += Math.abs(qty);
    sums.set(model, pair);
    ensure(!qty || totals.has(model), "Sem resumo para " + model);
  }
  for (const [model, [bought, , removed]] of totals) {
    const pair = sums.get(model) || [0, 0];
    ensure(pair[0] === bought && pair[1] === removed, "Extrato incompleto para " + model);
  }
  const forms = [...html.matchAll(/<form\b[^>]*\baction=["'](?:https:\/\/[^/]+)?\/credits\/(\d+)["'][^>]*>([\s\S]*?)<\/form>/gi)];
  const deletable = new Set(forms.filter(([, , body]) => /name=["']_method["']\s+value=["']DELETE["']/i.test(body)).map(m => m[1]));
  ensure([...deletable].every(id => seen.has(id)), "Há lançamentos fora da tabela de créditos.");
  return { rows, totals, discrepancies, deletable, version: digest([rows.map(row => [row.sagaCreditId, row.model,
    row.hours, row.purchaseDate, row.totalValue, row.notes, row.expiresAt]), [...totals]]) };
}

function marker(row) {
  const match = String(row.notes).match(/\bGFV-(MANUAL|DEBIT|CAKTO|LASTLINK|PENALTY|NIGHT-SURCHARGE):([\w.-]+)/i);
  if (!match) return "";
  const kind = match[1].toUpperCase();
  const id = match[2].replace(/\.+$/, "");
  if (kind === "PENALTY") return ("cancel-" + id.replace(/^local-/, "")).slice(0, 36);
  if (kind === "NIGHT-SURCHARGE") return ("night-" + id).slice(0, 36);
  return id;
}

function plan(ctx, remote, docs, links) {
  const { school, userId, sagaId, mapping } = ctx;
  const actions = [], warnings = [...(remote.discrepancies || [])], notices = [];
  const matched = new Set();
  const sources = new Set(remote.rows.map(r => r.sagaCreditId));
  const key = doc => (doc.student_user_id ? "d:" : "c:") + doc.$id;
  const byKey = new Map(docs.map(d => [key(d), d]));
  links = { ...links };
  // Os débitos do piloto já possuem chave determinística, mesmo antes do primeiro inventário.
  for (const doc of docs) {
    const source = doc.reason?.match(/^SAGA #(\d+) ·/)?.[1];
    if (source && !sources.has(source) && !links[source] && doc.adjustment_type === "saga_debit" &&
        doc.$id === "sd-" + digest([school, userId, String(sagaId), source])) {
      links[source] = { key: key(doc), signature: signature(doc) };
    }
  }
  const reserved = new Set(Object.values(links).map(link => link.key));
  const retiring = new Set();
  for (const [source, link] of Object.entries(links)) {
    if (sources.has(source)) continue;
    const doc = byKey.get(link.key);
    if (!doc) { actions.push({ type: "unlink", source }); continue; }
    if (signature(doc) !== link.signature) {
      warnings.push("Registro local alterado, estorno bloqueado #" + source);
      continue;
    }
    retiring.add(link.key);
    actions.push({ type: "reverse", source, doc });
  }

  for (const row of remote.rows) {
    const source = row.sagaCreditId;
    const qty = units(row.hours);
    const model = mapping[row.model] || mapping[base(row.model)];
    const date = String(row.purchaseDate || "").split("/").reverse().join("-");
    const fingerprint = digest([row.model, qty, date, row.totalValue, row.notes, row.expiresAt]);
    const link = links[source];
    const review = reason => warnings.push("#" + source + " " + reason);
    if (link && link.fingerprint !== fingerprint) { review("dados alterados no SAGA"); continue; }
    if (!qty) continue;
    if (!model || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date) {
      review("modelo ou data inválidos"); continue;
    }
    const prefix = qty < 0 ? "d:" : "c:";
    const ref = marker(row);
    const deterministic = (qty < 0 ? "sd-" : "sc-") + digest([school, userId, String(sagaId), source]);
    const explicit = link?.key || prefix + (ref || deterministic);
    let doc = byKey.get(explicit);
    if (doc?.adjustment_type === "manual_pending" && qty < 0 && ref === doc.$id &&
        ref.startsWith("md-") && doc.aircraft_model_id === model && dateOf(doc) === date) {
      const expected = doc.reason.match(/^(.*) · A confirmar: ([\d.]+) h$/);
      const cents = ctx.money(String(row.totalValue).replace("-", ""));
      const suffix = (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
      if (expected && units(expected[2]) === -qty && expected[1].endsWith(suffix) && /\d/.test(row.totalValue)) {
        actions.push({ type: "confirm", source, doc, reason: expected[1], qty, fingerprint });
        continue;
      }
    }
    if (link && !doc) { review("vínculo local ausente"); continue; }
    if (!doc && (ref || /GFV-/i.test(row.notes))) {
      review("espelhamento local não encontrado"); continue;
    }
    if (doc && ref) {
      const automatic = /GFV-(PENALTY|NIGHT-SURCHARGE):/i.test(row.notes);
      let paid = doc.amount_paid;
      if (ref.startsWith("fg_") && base(row.model) === "GROUND" && paid === 0) {
        try { paid = JSON.parse(doc.cost_snapshot_json).productAmount; } catch { paid = NaN; }
      }
      if ((!automatic && dateOf(doc) !== date) || (qty > 0 &&
          Math.round(paid * 100) !== ctx.money(row.totalValue))) {
        review("data ou valor do espelhamento divergente"); continue;
      }
    }
    if (!doc && qty > 0 && !ref && docs.some(d => !retiring.has(key(d)) &&
        d.purchase_date === date && d.aircraft_model_id === model && !matched.has(key(d)) &&
        !reserved.has(key(d)) && units(d.hours) !== qty && /^saga_/.test(d.$id))) {
      review("possível compra antiga fracionada"); continue;
    }
    if (!doc) {
      const candidates = docs.filter(d => !retiring.has(key(d)) && !matched.has(key(d)) &&
        key(d).startsWith(prefix) && d.aircraft_model_id === model &&
        units(d.hours) === qty && [dateOf(d), d.flight_date].includes(date));
      if (candidates.length) {
        const candidate = candidates[0];
        if (candidates.length !== 1 || reserved.has(key(candidate)) ||
            !/^saga_(?:credit|financial)_/.test(candidate.$id) || qty < 0 ||
            !Number.isFinite(candidate.amount_paid) ||
            Math.round(candidate.amount_paid * 100) !== ctx.money(row.totalValue)) {
          notices.push("#" + source + " possível duplicidade local"); continue;
        }
        doc = candidate;
      }
    }
    if (doc) {
      if (matched.has(key(doc)) || retiring.has(key(doc)) || (reserved.has(key(doc)) && !link) ||
          doc.aircraft_model_id !== model || units(doc.hours) !== qty ||
          (!ref && dateOf(doc) !== date) || (link && signature(doc) !== link.signature)) {
        review("divergência no vínculo local"); continue;
      }
      matched.add(key(doc));
      const legacy = qty > 0 && ctx.legacyId?.(row) === doc.$id;
      if (!link) actions.push({ type: "link", source, doc, fingerprint, verified: Boolean(ref || legacy || doc.$id === deterministic) });
      continue;
    }
    if (Number(source) <= ctx.reviewThrough) {
      notices.push("#" + source + " anterior à ativação, revisar antes de importar"); continue;
    }
    if (qty < -2400 || (qty < 0 && docs.some(d => d.adjustment_type === "manual_pending"))) {
      review("desconto fora do limite ou pendente"); continue;
    }
    actions.push({ type: "create", source, row, model, date, qty, id: deterministic, fingerprint });
  }
  for (const d of docs) {
    if (d.adjustment_type === "manual_pending" && !actions.some(a => a.type === "confirm" && a.doc.$id === d.$id)) {
      notices.push("Débito pendente de confirmação " + d.$id);
    }
  }
  return { actions, warnings, notices };
}

module.exports = { ensure, digest, units, base, signature, snapshot, plan };
