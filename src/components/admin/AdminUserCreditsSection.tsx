import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useAuth } from "../../contexts/AuthContext";
import { usePermissions } from "../../contexts/PermissionsContext";

function formatBRL(value: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
}

function formatExpiration(purchaseDate: string, validityDays: string): string | null {
  if (!purchaseDate || !validityDays) return null;
  const days = Math.round(Number(validityDays.replace(",", ".")));
  if (!Number.isFinite(days) || days <= 0) return null;
  const d = new Date(`${purchaseDate}T12:00:00`);
  d.setDate(d.getDate() + days);
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short" }).format(d);
}
import { createAdminManualDebit, createAdminUserCredit, deleteAdminUserCredit, deleteAdminUserCreditAdjustment, updateAdminUserCredit, updateAdminUserCreditAdjustment } from "../../lib/adminUsersDb";
import { getStudentCreditStatement } from "../../lib/creditsDb";
import { getSagaLedgerStatus, reconcileAdminLedger, type SagaLedgerStatus } from "../../lib/adminUsersDb";
import { getFlightCreditSalesConfig } from "../../lib/flightCreditSalesDb";
import { listModels } from "../../lib/aircraftModelsDb";
import type { AircraftModel } from "../../types/admin";
import type { StudentCreditInput, StudentCreditPurchase, StudentCreditStatement } from "../../types/credits";
import { CreditStatementView } from "../CreditStatementView";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../ui/ToastProvider";

type CreditForm = {
  purchaseDate: string;
  aircraftModelId: string;
  amountPaid: string;
  paymentMethod: string;
  paymentInstallments: string;
  validityDays: string;
  hours: string;
  notes: string;
  isNight: boolean;
  weekdayOnly: boolean;
};

type AdjustmentForm = {
  hours: string;
  percentage: string;
  reason: string;
};

const PAYMENT_METHODS = ["Cartão de crédito à vista", "Parcelado", "PIX"] as const;

const emptyForm: CreditForm = {
  purchaseDate: new Date().toISOString().slice(0, 10),
  aircraftModelId: "",
  amountPaid: "",
  paymentMethod: "PIX",
  paymentInstallments: "",
  validityDays: "90",
  hours: "",
  notes: "",
  isNight: false,
  weekdayOnly: false,
};

const emptyAdjustmentForm: AdjustmentForm = {
  hours: "",
  percentage: "",
  reason: "",
};

function parseNumber(value: string): number {
  const parsed = Number(value.trim().replace(",", "."));
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatNumber(value: number): string {
  return Number.isFinite(value) ? String(value).replace(".", ",") : "";
}

function adjustmentActionLabel(adjustment: StudentCreditStatement["adjustments"][number]): string {
  if (adjustment.adjustmentType === "night_surcharge") return "adicional noturno";
  if (adjustment.adjustmentType === "cancellation_penalty") return "multa";
  return "ajuste";
}

export function AdminUserCreditsSection({ studentUserId, studentName, anacCode }: { studentUserId: string; studentName: string; anacCode?: string }) {
  const { user } = useAuth();
  const { canAction } = usePermissions();
  const { showToast } = useToast();
  const [models, setModels] = useState<AircraftModel[]>([]);
  const [statement, setStatement] = useState<StudentCreditStatement | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingModels, setLoadingModels] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<CreditForm>(emptyForm);
  const [editingCreditId, setEditingCreditId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [creditRequestId, setCreditRequestId] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deletingAdjustmentId, setDeletingAdjustmentId] = useState<string | null>(null);
  const [editingAdjustmentId, setEditingAdjustmentId] = useState<string | null>(null);
  const [adjustmentForm, setAdjustmentForm] = useState<AdjustmentForm>(emptyAdjustmentForm);
  const [adjustmentModalOpen, setAdjustmentModalOpen] = useState(false);
  const [savingAdjustment, setSavingAdjustment] = useState(false);
  const [ledgerState, setLedgerState] = useState<SagaLedgerStatus | null>(null);
  const [syncing, setSyncing] = useState(false);
  const report = ledgerState?.report;

  useEffect(() => {
    setLoadingModels(true);
    void listModels()
      .then(setModels)
      .catch((e) => showToast({ variant: "error", message: (e as Error).message }))
      .finally(() => setLoadingModels(false));
  }, [showToast]);

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const [creditConfig, status] = await Promise.all([
        getFlightCreditSalesConfig().catch(() => null),
        getSagaLedgerStatus(studentUserId).catch(() => null),
      ]);
      setLedgerState(status);
      const next = await getStudentCreditStatement({
        viewer: { userId: user.id, role: user.role },
        studentUserId,
        nightHoursDifferentFromDay: creditConfig?.nightHoursDifferentFromDay !== false,
      });
      setStatement(next);
    } catch (e) {
      setError((e as Error).message);
      setStatement(null);
    } finally {
      setLoading(false);
    }
  }, [studentUserId, user]);

  useEffect(() => {
    setForm(emptyForm);
    setLedgerState(null);
    setStatement(null);
    setEditingCreditId(null);
    void load();
  }, [load]);

  const selectedModel = useMemo(
    () => models.find((model) => model.id === form.aircraftModelId) ?? null,
    [form.aircraftModelId, models],
  );

  const valorPorHora = useMemo(() => {
    const paid = parseNumber(form.amountPaid);
    const hrs = parseNumber(form.hours);
    if (!paid || !hrs) return null;
    return paid / hrs;
  }, [form.amountPaid, form.hours]);

  const expiracaoFormatada = useMemo(
    () => formatExpiration(form.purchaseDate, form.validityDays),
    [form.purchaseDate, form.validityDays],
  );

  function toInput(): StudentCreditInput {
    return {
      userId: studentUserId,
      purchaseDate: form.purchaseDate,
      aircraftModelId: form.aircraftModelId,
      aircraftModelName: selectedModel?.name || "",
      amountPaid: parseNumber(form.amountPaid),
      paymentMethod: form.paymentMethod.trim(),
      paymentInstallments: form.paymentMethod === "Parcelado" ? Math.round(parseNumber(form.paymentInstallments)) : null,
      validityDays: Math.round(parseNumber(form.validityDays)),
      hours: parseNumber(form.hours),
      notes: form.notes,
      isNight: form.isNight,
      weekdayOnly: form.weekdayOnly,
    };
  }

  function startEdit(purchase: StudentCreditPurchase) {
    setEditingCreditId(purchase.id);
    setForm({
      purchaseDate: purchase.purchaseDate,
      aircraftModelId: purchase.aircraftModelId,
      amountPaid: formatNumber(purchase.amountPaid),
      paymentMethod: purchase.paymentMethod,
      paymentInstallments: purchase.paymentInstallments ? String(purchase.paymentInstallments) : "",
      validityDays: String(purchase.validityDays),
      hours: formatNumber(purchase.hours),
      notes: purchase.notes,
      isNight: purchase.isNight,
      weekdayOnly: purchase.weekdayOnly,
    });
    setModalOpen(true);
  }

  function cancelEdit() {
    setEditingCreditId(null);
    setForm(emptyForm);
    setModalOpen(false);
  }

  function openCreate() {
    setCreditRequestId(crypto.randomUUID());
    setEditingCreditId(null);
    setForm(emptyForm);
    setModalOpen(true);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user) return;
    setSaving(true);
    try {
      const input = toInput();
      if (editingCreditId) {
        await updateAdminUserCredit(editingCreditId, input);
        showToast({ variant: "success", message: "Crédito atualizado." });
      } else {
        const saga = await createAdminUserCredit(input, creditRequestId);
        if (saga?.ok) {
          showToast({
            variant: "success",
            message: saga.status === "already_exists" ? "Crédito adicionado; SAGA já tinha esse lançamento." : "Crédito adicionado e lançado no SAGA.",
          });
        } else {
          showToast({
            variant: "warning",
            message: `Crédito adicionado no sistema, mas não foi lançado no SAGA${saga?.message ? `: ${saga.message}` : "."}`,
          });
        }
      }
      cancelEdit();
      await load();
    } catch (e) {
      showToast({ variant: "error", message: (e as Error).message });
    } finally {
      setSaving(false);
    }
  }

  async function syncLedger(key?: string, description?: string) {
    if (syncing || !ledgerState?.enabled) return;
    const prompt = key
      ? `Excluir ${description} de ${studentName} no SAGA e no sistema? O histórico será preservado. Esta ação não devolve dinheiro.`
      : `Conciliar todo o extrato de ${studentName}? Lançamentos vinculados que desapareceram do SAGA serão estornados no sistema.`;
    if (!window.confirm(prompt)) return;
    setSyncing(true);
    try {
      await reconcileAdminLedger(studentUserId, key);
      showToast({ variant: "success", message: key ? "Exclusão confirmada nos dois sistemas." : "Conferência concluída. Consulte o resumo." });
    } catch (e) {
      showToast({ variant: "error", message: (e as Error).message });
    } finally {
      await load();
      setSyncing(false);
    }
  }

  async function handleDelete(purchase: StudentCreditPurchase) {
    if (ledgerState?.enabled) return syncLedger("c:" + purchase.id,
      `a compra de ${purchase.hours} h de ${purchase.aircraftModelName} em ${purchase.purchaseDate}`);
    if (!window.confirm(`Remover o crédito de ${purchase.aircraftModelName}?`)) return;
    setDeletingId(purchase.id);
    try {
      await deleteAdminUserCredit(purchase.id, studentUserId);
      showToast({ variant: "success", message: "Crédito removido." });
      if (editingCreditId === purchase.id) cancelEdit();
      await load();
    } catch (e) {
      showToast({ variant: "error", message: (e as Error).message });
    } finally {
      setDeletingId(null);
    }
  }

  function startEditAdjustment(adjustment: StudentCreditStatement["adjustments"][number]) {
    setEditingAdjustmentId(adjustment.id);
    setAdjustmentForm({
      hours: formatNumber(Math.abs(adjustment.hours)),
      percentage: adjustment.percentage > 0 ? formatNumber(adjustment.percentage) : "",
      reason: adjustment.reason,
    });
    setAdjustmentModalOpen(true);
  }

  function closeAdjustmentModal() {
    setEditingAdjustmentId(null);
    setAdjustmentForm(emptyAdjustmentForm);
    setAdjustmentModalOpen(false);
  }

  async function handleDeleteAdjustment(adjustment: StudentCreditStatement["adjustments"][number]) {
    if (ledgerState?.enabled) return syncLedger("d:" + adjustment.id,
      `o débito de ${Math.abs(adjustment.hours)} h (${adjustment.reason || adjustmentActionLabel(adjustment)})`);
    if (!window.confirm(`Remover este ${adjustmentActionLabel(adjustment)} de ${Math.abs(adjustment.hours).toFixed(2)}h?`)) return;
    setDeletingAdjustmentId(adjustment.id);
    try {
      await deleteAdminUserCreditAdjustment(adjustment.id, studentUserId);
      showToast({ variant: "success", message: "Lançamento removido." });
      await load();
    } catch (e) {
      showToast({ variant: "error", message: (e as Error).message });
    } finally {
      setDeletingAdjustmentId(null);
    }
  }

  async function handleAdjustmentSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingAdjustmentId) return;
    setSavingAdjustment(true);
    try {
      await updateAdminUserCreditAdjustment(editingAdjustmentId, {
        userId: studentUserId,
        hours: parseNumber(adjustmentForm.hours),
        percentage: adjustmentForm.percentage.trim() ? parseNumber(adjustmentForm.percentage) : null,
        reason: adjustmentForm.reason,
      });
      showToast({ variant: "success", message: "Lançamento atualizado." });
      closeAdjustmentModal();
      await load();
    } catch (e) {
      showToast({ variant: "error", message: (e as Error).message });
    } finally {
      setSavingAdjustment(false);
    }
  }

  const [debitOpen, setDebitOpen] = useState(false);
  const [savingDebit, setSavingDebit] = useState(false);
  const [debitError, setDebitError] = useState("");
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
  const field = "mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100";

  useEffect(() => { setDebitOpen(false); }, [studentUserId]);

  async function submitDebit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingDebit) return;
    const data = new FormData(event.currentTarget);
    const read = (key: string) => String(data.get(key) ?? "").trim();
    const decimal = /^\d{1,9}([.,]\d{1,2})?$/;
    const hours = parseNumber(read("hours"));
    const amount = parseNumber(read("amount"));
    const reason = read("reason");
    if (!decimal.test(read("hours")) || hours <= 0 || !decimal.test(read("amount")) || !reason) {
      setDebitError("Preencha o motivo e use números positivos sem separador de milhar, com até duas casas decimais. O valor pode ser zero.");
      return;
    }
    const aircraftModelId = read("model");
    const model = models.find(item => item.id === aircraftModelId);
    const date = read("date");
    if (!model || !window.confirm(
      `Descontar ${hours.toFixed(2)} h de ${studentName} no sistema e no SAGA?\n${model.name} · ${date.split("-").reverse().join("/")} · ${formatBRL(amount)}\n${reason}`
    )) return;
    setSavingDebit(true);
    setDebitError("");
    try {
      const duplicate = await createAdminManualDebit({ userId: studentUserId, aircraftModelId, date, hours, amount, reason });
      setDebitOpen(false);
      showToast({ variant: "success", message: duplicate ? "Débito já registrado. Nenhum novo desconto." : "Débito confirmado no sistema e no SAGA." });
      await load();
    } catch (e) {
      setDebitError((e as Error).message + " Em caso de dúvida, confira o extrato antes de alterar os dados.");
    } finally {
      setSavingDebit(false);
    }
  }

  const isInstallment = form.paymentMethod === "Parcelado";

  return (
    <section className="space-y-4 rounded-xl border border-slate-700/60 bg-slate-900/30 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Créditos</p>
          <h3 className="mt-1 text-base font-semibold text-slate-100">Créditos de {studentName}</h3>
          <p className="text-xs text-slate-500">Compras, voos realizados e ajustes de saldo.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canAction("credit.launch") && (
            <button type="button" disabled={loadingModels} onClick={() => { setDebitError(""); setDebitOpen(true); }}
              className="rounded-lg border border-rose-500/50 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-950/40">
              Adicionar débito
            </button>
          )}
          {canAction("credit.launch") && (
            <button
              type="button"
              onClick={openCreate}
              className="rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500"
            >
              Adicionar crédito
            </button>
          )}
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50"
          >
            Recarregar
          </button>
        </div>
      </div>

      {ledgerState?.enabled && (
        <div className="space-y-2 rounded-xl border border-slate-700 bg-slate-950/40 p-3 text-xs text-slate-300">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong>Conciliação SAGA · {report ? new Date(report.at).toLocaleString("pt-BR") : "Sem conferência registrada"}</strong>
            {canAction("credit.launch") && (
              <button type="button" disabled={syncing || loading} onClick={() => void syncLedger()}
                className="rounded-lg border border-cyan-700 px-3 py-2 text-cyan-200 disabled:opacity-50">
                {syncing ? "Conferindo…" : "Conciliar extrato"}
              </button>
            )}
          </div>
          {report?.balances.map(row => (
            <p key={row.model} className={row.message ? "text-amber-300" : "text-emerald-300"}>
              {row.model} {row.local != null && row.saga != null && row.difference != null &&
                `· Sistema ${row.local.toFixed(2)} h · SAGA ${row.saga.toFixed(2)} h · Diferença ${row.difference.toFixed(2)} h`}
              {row.message && " · Revisar " + row.message}
            </p>
          ))}
          {report?.warnings.map((line, i) => <p key={i} className="text-amber-300">{line}</p>)}
          {report && report.events.length > 0 && <details>
            <summary className="cursor-pointer">Movimentações recentes</summary>
            {report.events.map((line, i) => <p key={i}>{line}</p>)}
          </details>}
        </div>
      )}
      {!loading && !ledgerState && <p className="text-xs text-amber-300">Conciliação indisponível. Edição e exclusão suspensas até recarregar.</p>}
      {debitOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm">
          <form role="dialog" aria-modal="true" aria-label="Adicionar débito" onSubmit={submitDebit}
            className="max-h-[90vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-5 text-sm text-slate-200 shadow-2xl">
            <div>
              <h3 className="text-lg font-semibold">Adicionar débito</h3>
              <p className="text-slate-300">{studentName}</p>
            </div>
            <fieldset disabled={savingDebit} className="grid gap-3 sm:grid-cols-2">
              <label>Modelo de aeronave
                <select required name="model" defaultValue="" className={field}>
                  <option value="">Selecione</option>
                  {models.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
                </select>
              </label>
              <label>Data do lançamento
                <input required type="date" name="date" max={today} defaultValue={today} className={field} />
              </label>
              <label>Horas a descontar
                <input name="hours" required inputMode="decimal" placeholder="Ex. 1,70" className={field} />
              </label>
              <label>Valor total (R$)
                <input name="amount" required inputMode="decimal" placeholder="Ex. 1694,90" className={field} />
              </label>
              <label className="sm:col-span-2">Motivo
                <input required name="reason" maxLength={150} placeholder="Ex. Voo de check ANAC" className={field} />
              </label>
            </fieldset>
            <p className="rounded-lg bg-amber-500/10 p-3 text-xs text-amber-200">
              Use horas decimais positivas (1,70 h = 1h42). Informe 0 para ajustes sem valor financeiro.
              O débito será lançado também no SAGA. Não repita lançamentos já existentes. Não há estorno automático.
            </p>
            {debitError && <p role="alert" className="text-sm text-rose-300">{debitError}</p>}
            <div className="flex justify-end gap-3">
              <button type="button" disabled={savingDebit} onClick={() => setDebitOpen(false)}>Cancelar</button>
              <button type="submit" disabled={savingDebit} className="rounded-lg bg-rose-700 px-4 py-2 font-semibold text-white hover:bg-rose-600 disabled:opacity-50">
                {savingDebit ? "Conferindo com o SAGA…" : "Lançar nos dois sistemas"}
              </button>
            </div>
          </form>
        </div>
      )}

      {modalOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm">
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="w-full max-w-3xl rounded-2xl border border-slate-700 bg-slate-900 p-4 shadow-2xl"
          >
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-widest text-cyan-400">
                  {editingCreditId ? "Editar crédito" : "Adicionar crédito"}
                </p>
                <p className="mt-1 text-sm text-slate-400">Preencha os dados da compra de horas do aluno.</p>
              </div>
              <button type="button" onClick={cancelEdit} className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800">
                Fechar
              </button>
            </div>

            <div className="mb-4 rounded-lg border border-slate-700/60 bg-slate-800/40 px-4 py-3">
              <p className="mb-2 text-[10px] font-semibold uppercase tracking-widest text-slate-500">Resumo do aluno</p>
              <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs sm:grid-cols-4">
                <div>
                  <span className="text-slate-500">Nome</span>
                  <p className="mt-0.5 font-medium text-slate-200">{studentName}</p>
                </div>
                <div>
                  <span className="text-slate-500">Código ANAC</span>
                  <p className="mt-0.5 font-medium text-slate-200">{anacCode || "-"}</p>
                </div>
                <div>
                  <span className="text-slate-500">Valor por hora</span>
                  <p className="mt-0.5 font-medium text-slate-200">
                    {valorPorHora != null ? formatBRL(valorPorHora) : "-"}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">Expiração</span>
                  <p className="mt-0.5 font-medium text-slate-200">{expiracaoFormatada ?? "-"}</p>
                </div>
              </div>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <label className="text-xs text-slate-400">
                Data
                <input type="date" value={form.purchaseDate} onChange={(e) => setForm((prev) => ({ ...prev, purchaseDate: e.target.value }))} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100 outline-none focus:border-cyan-500" />
              </label>
              <label className="text-xs text-slate-400">
                Modelo de avião
                <select value={form.aircraftModelId} onChange={(e) => setForm((prev) => ({ ...prev, aircraftModelId: e.target.value }))} disabled={loadingModels} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100 outline-none focus:border-cyan-500">
                  <option value="">{loadingModels ? "Carregando modelos..." : "Selecione"}</option>
                  {models.map((model) => (
                    <option key={model.id} value={model.id}>{model.name}</option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-slate-400">
                Valor pago
                <div className="mt-1 flex rounded-lg border border-slate-700 bg-slate-800 focus-within:border-cyan-500">
                  <span className="flex items-center border-r border-slate-700 px-3 text-sm text-slate-400">R$</span>
                  <input value={form.amountPaid} onChange={(e) => setForm((prev) => ({ ...prev, amountPaid: e.target.value }))} placeholder="0,00" className="min-w-0 flex-1 bg-transparent px-3 py-2 text-sm text-slate-100 outline-none" />
                </div>
              </label>
              <label className="text-xs text-slate-400">
                Pagamento
                <select
                  value={form.paymentMethod}
                  onChange={(e) => setForm((prev) => ({ ...prev, paymentMethod: e.target.value, paymentInstallments: e.target.value === "Parcelado" ? prev.paymentInstallments : "" }))}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100 outline-none focus:border-cyan-500"
                >
                  {PAYMENT_METHODS.map((method) => (
                    <option key={method} value={method}>{method}</option>
                  ))}
                </select>
              </label>
              {isInstallment ? (
                <label className="text-xs text-slate-400">
                  Quantidade de parcelas
                  <input value={form.paymentInstallments} onChange={(e) => setForm((prev) => ({ ...prev, paymentInstallments: e.target.value }))} placeholder="Ex: 3" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100 outline-none focus:border-cyan-500" />
                </label>
              ) : null}
              <label className="text-xs text-slate-400">
                Horas
                <input value={form.hours} onChange={(e) => setForm((prev) => ({ ...prev, hours: e.target.value }))} placeholder="10" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100 outline-none focus:border-cyan-500" />
              </label>
              <label className="text-xs text-slate-400">
                Validade (dias)
                <input value={form.validityDays} onChange={(e) => setForm((prev) => ({ ...prev, validityDays: e.target.value }))} placeholder="90" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100 outline-none focus:border-cyan-500" />
              </label>
              <label className="text-xs text-slate-400 md:col-span-2">
                Observação
                <input value={form.notes} onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))} placeholder="Opcional" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100 outline-none focus:border-cyan-500" />
              </label>
              <label className="flex items-center gap-3 rounded-lg border border-indigo-700/40 bg-indigo-950/20 p-3 text-sm text-slate-200 md:col-span-2">
                <input
                  type="checkbox"
                  checked={form.isNight}
                  onChange={(e) => setForm((prev) => ({ ...prev, isNight: e.target.checked }))}
                  className="h-4 w-4 accent-indigo-500"
                />
                Hora noturna
              </label>
              <label className="flex items-center gap-3 rounded-lg border border-sky-700/40 bg-sky-950/20 p-3 text-sm text-slate-200 md:col-span-2">
                <input
                  type="checkbox"
                  checked={form.weekdayOnly}
                  onChange={(e) => setForm((prev) => ({ ...prev, weekdayOnly: e.target.checked }))}
                  className="h-4 w-4 accent-sky-500"
                />
                Vale somente em dias de semana (seg–sex)
              </label>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={cancelEdit} className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-slate-800">
                Cancelar
              </button>
              <button type="submit" disabled={saving || loadingModels} className="rounded-lg bg-cyan-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-50">
                {saving ? "Salvando..." : editingCreditId ? "Salvar crédito" : "Adicionar crédito"}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {adjustmentModalOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm">
          <form
            onSubmit={(e) => void handleAdjustmentSubmit(e)}
            className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 p-4 shadow-2xl"
          >
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-widest text-rose-300">Editar lançamento</p>
                <p className="mt-1 text-sm text-slate-400">Ajuste o débito financeiro sem alterar o voo ou a ficha.</p>
              </div>
              <button type="button" onClick={closeAdjustmentModal} className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800">
                Fechar
              </button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs text-slate-400">
                Horas debitadas
                <input
                  value={adjustmentForm.hours}
                  onChange={(e) => setAdjustmentForm((prev) => ({ ...prev, hours: e.target.value }))}
                  placeholder="0,10"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100 outline-none focus:border-rose-500"
                />
              </label>
              <label className="text-xs text-slate-400">
                Percentual
                <div className="mt-1 flex rounded-lg border border-slate-700 bg-slate-800 focus-within:border-rose-500">
                  <input
                    value={adjustmentForm.percentage}
                    onChange={(e) => setAdjustmentForm((prev) => ({ ...prev, percentage: e.target.value }))}
                    placeholder="10"
                    className="min-w-0 flex-1 bg-transparent px-3 py-2 text-sm text-slate-100 outline-none"
                  />
                  <span className="flex items-center border-l border-slate-700 px-3 text-sm text-slate-400">%</span>
                </div>
              </label>
              <label className="text-xs text-slate-400 sm:col-span-2">
                Descrição
                <input
                  value={adjustmentForm.reason}
                  onChange={(e) => setAdjustmentForm((prev) => ({ ...prev, reason: e.target.value }))}
                  placeholder="Opcional"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100 outline-none focus:border-rose-500"
                />
              </label>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={closeAdjustmentModal} className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-slate-800">
                Cancelar
              </button>
              <button type="submit" disabled={savingAdjustment} className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50">
                {savingAdjustment ? "Salvando..." : "Salvar lançamento"}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {loading ? (
        <div className="space-y-3">
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-40 rounded-xl" />
        </div>
      ) : error ? (
        <p className="rounded-lg border border-red-500/30 bg-red-950/20 px-3 py-3 text-sm text-red-300">{error}</p>
      ) : statement ? (
        <CreditStatementView
          statement={statement}
          title="Extrato de créditos"
          description="Resumo por modelo, compras e saídas geradas por voos executados."
          renderPurchaseActions={(purchase) => !ledgerState || syncing || !canAction("credit.launch") ? null : (
            <>
              {!ledgerState.enabled && <button
                type="button"
                onClick={() => startEdit(purchase)}
                className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                Editar
              </button>}
              <button
                type="button"
                onClick={() => void handleDelete(purchase)}
                disabled={deletingId === purchase.id}
                className="rounded border border-red-500/40 px-2 py-1 text-[11px] text-red-300 hover:bg-red-950/30 disabled:opacity-50"
              >
                {deletingId === purchase.id ? "Removendo..." : ledgerState.enabled ? "Excluir nos dois sistemas" : "Remover"}
              </button>
            </>
          )}
          renderAdjustmentActions={(adjustment) => !ledgerState || syncing || !canAction("credit.launch") ||
            adjustment.adjustmentType === "manual_pending" ? null : ledgerState.enabled ? (
              <button type="button" onClick={() => void handleDeleteAdjustment(adjustment)}
                className="rounded border border-red-500/40 px-2 py-1 text-[11px] text-red-300">
                Excluir nos dois sistemas
              </button>
            ) : (adjustment.adjustmentType === "manual_debit" || adjustment.adjustmentType === "saga_debit") ? null : (
            <>
              <button
                type="button"
                onClick={() => startEditAdjustment(adjustment)}
                className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                Editar
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteAdjustment(adjustment)}
                disabled={deletingAdjustmentId === adjustment.id}
                className="rounded border border-red-500/40 px-2 py-1 text-[11px] text-red-300 hover:bg-red-950/30 disabled:opacity-50"
              >
                {deletingAdjustmentId === adjustment.id ? "Removendo..." : "Remover"}
              </button>
            </>
          )}
        />
      ) : null}
    </section>
  );
}
