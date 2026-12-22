const { plan, signature, ensure, digest, units } = require("./sagaLedger");

function enabled(sagaId) {
  const ids = (process.env.SAGA_LEDGER_STUDENT_IDS || "")
    .split(",").map(x => x.trim()).filter(Boolean);
  return /^\d+$/.test(String(sagaId)) && (ids.includes("*") || ids.includes(String(sagaId)));
}

function localKey(doc) {
  return (doc.student_user_id ? "d:" : "c:") + doc.$id;
}

function isGround(doc) {
  return /\bground\b/i.test([doc.aircraft_model_name, doc.notes, doc.reason, doc.aircraft_ident].join(" "));
}

function audit(remote, docs, flights, mapping) {
  const rows = [];
  const known = new Set();
  for (const [model, [bought, consumed, removed, balance]] of remote.totals) {
    const modelId = mapping[model];
    const ground = model === "GROUND";
    if (!modelId && !bought && !consumed && !removed) continue;
    const bucket = modelId + ":" + ground;
    if (!modelId || known.has(bucket)) {
      rows.push({ model, message: "Modelo sem vínculo exclusivo" });
      continue;
    }
    known.add(bucket);
    const entries = docs.filter(d => d.aircraft_model_id === modelId &&
      isGround(d) === ground);
    const purchased = entries.filter(d => d.user_id).reduce((n,d) => n + units(d.hours), 0);
    const debited = entries.filter(d => d.student_user_id).reduce((n,d) => n - units(d.hours), 0);
    const used = flights.filter(f => f.modelId === modelId && f.ground === ground)
      .reduce((n,f) => n + Math.round(f.minutes * 100 / 60), 0);
    const local = purchased - used - debited;
    const causes = [];
    if (purchased !== bought) causes.push("compras");
    if (debited !== removed) causes.push("ajustes");
    if (used !== consumed) causes.push("voos ou arredondamento");
    if (local !== balance && !causes.length) causes.push("arredondamento");
    rows.push({ model, local: local / 100, saga: balance / 100,
      difference: (local - balance) / 100, message: causes.join(", ") });
  }
  if (flights.some(f => !f.modelId || !f.minutes) ||
      docs.some(d => !known.has(d.aircraft_model_id + ":" + isGround(d)))) {
    rows.push({ model: "Outros", message: "Movimentos sem modelo ou duração conciliável" });
  }
  return rows;
}

// Todas as gravações passam pelo mesmo bloqueio por aluno. A página só é lida depois de adquiri-lo.
async function reconcile(ctx, api, deletion = null) {
  const { userId, sagaId, school } = ctx;
  const scope = digest([school, userId]);
  const lock = await api.lock(scope);
  try {
    const state = await api.read(scope) || { userId, school, sagaId, links: {} };
    ensure(state.userId === userId && state.school === school && state.sagaId === sagaId,
      "Vínculo de aluno alterado. Revise o histórico antes de sincronizar.");
    const links = state.links;
    const save = () => api.save(scope, state);
    let remote = await api.remote();
    let docs = await api.documents();
    ensure(docs.every(d => d.school_id === school && (d.student_user_id || d.user_id) === userId),
      "Dados locais fora do escopo do aluno.");
    if (!deletion) {
      for (const row of remote.rows) {
        const id = row.notes?.match(/\bGFV-MANUAL:(mc-[0-9a-f]{32})\b/)?.[1];
        if (!id || links[row.sagaCreditId] || docs.some(d => d.$id === id) ||
            (ctx.linkOnly && ctx.linkOnly !== "c:" + id)) continue;
        const doc = await api.recoverCredit(row, id);
        if (doc) {
          docs.push(doc);
          await api.history("confirmado", row.sagaCreditId, doc);
        }
      }
    }
    let { actions, warnings, notices } = plan(ctx, remote, docs, links);
    const events = [];
    const link = async (a, doc, persist = true) => {
      links[a.source] = { key: localKey(doc), signature: signature(doc), fingerprint: a.fingerprint };
      if (persist) await save();
    };
    // Um vínculo por semelhança de compra antiga não autoriza excluir o registro.
    for (const a of actions.filter(x => x.type === "link")) {
      if (!a.verified) { notices.push("#" + a.source + " compra antiga sem ID confirmado"); continue; }
      await link(a, a.doc, false);
    }

    if (actions.some(a => a.type === "link" && a.verified)) await save();
    if (ctx.linkOnly) {
      const match = Object.values(links).find(item => item.key === ctx.linkOnly);
      ensure(match, "Vínculo pendente de confirmação no próximo extrato.");
      actions = [];
    }
    if (deletion) {
      ensure(!remote.discrepancies?.length, "Resumo do SAGA divergente. Revise antes de excluir.");
      const target = docs.find(d => localKey(d) === deletion.key);
      ensure(target, "Lançamento não encontrado para este aluno.");
      const matches = Object.entries(links).filter(([, v]) => v.key === deletion.key);
      ensure(matches.length === 1 && matches[0][1].signature === signature(target),
        "Sem vínculo inequívoco com o SAGA. Nenhuma exclusão foi realizada.");
      const source = matches[0][0];
      ensure(!warnings.some(w => w.startsWith("#" + source + " ")), "O lançamento mudou no SAGA.");
      if (remote.rows.some(r => r.sagaCreditId === source)) {
        ensure(remote.deletable.has(source), "O SAGA não oferece exclusão para este lançamento.");
        await api.history("solicitado", source, target);
        await api.removeRemote(source);
        remote = await api.remote();
        ensure(!remote.rows.some(r => r.sagaCreditId === source),
          "Exclusão não confirmada pelo SAGA. O registro local foi preservado.");
      }
      // Uma exclusão pelo administrador não deve importar ou estornar outras linhas.
      actions = [{ type: "reverse", doc: target, source }];
    }

    for (const a of actions.filter(x => x.type === "confirm")) {
      const doc = await api.confirm(a);
      await link(a, doc);
      await api.history("confirmado", a.source, doc);
      events.push("confirmado #" + a.source);
    }
    const removed = actions.filter(a => a.type === "reverse" || a.type === "unlink");
    if (removed.length) {
      const second = await api.remote();
      ensure(second.version === remote.version, "O extrato mudou durante a leitura. Estorno suspenso.");
    }
    const add = actions.filter(a => a.type === "create");
    // Uma substituição ambígua não pode deixar dois descontos ativos nem apagar o anterior.
    if (warnings.length && removed.length && !deletion) {
      warnings.push("Alterações suspensas até revisar o extrato.");
    } else {
      for (const a of removed) {
        if (a.doc) {
          await api.history("antes-do-estorno", a.source, a.doc);
          await api.removeLocal(a.doc);
          await api.history("estornado", a.source, a.doc);
          events.push("estornado #" + a.source);
        }
        delete links[a.source];
        await save();
      }
      for (const a of add) {
        const doc = await api.insert(a);
        await link(a, doc);
        await api.history("importado", a.source, doc);
        events.push("importado #" + a.source);
      }
    }
    docs = await api.documents();
    for (const action of actions.filter(a => a.type === "reverse")) {
      if (docs.some(doc => localKey(doc) === localKey(action.doc))) {
        ensure(!deletion, "A exclusão local não pôde ser confirmada.");
        warnings.push("Estorno pendente #" + action.source);
      }
    }
    if (actions.some(a => a.type === "create" || a.type === "reverse")) {
      const remaining = plan(ctx, remote, docs, links);
      for (const a of remaining.actions.filter(a => a.type === "create")) {
        warnings.push("#" + a.source + " ainda não conciliado");
      }
    }
    const balances = audit(remote, docs, await api.flights(), ctx.mapping);
    state.report = { at: new Date().toISOString(), balances, warnings: [...warnings, ...notices].slice(0, 30),
      events: [...events, ...(state.report?.events || [])].slice(0, 20) };
    await save();
    return { ...state.report, events };
  } finally {
    await api.unlock(lock);
  }
}
module.exports = { enabled, reconcile, audit, localKey };
