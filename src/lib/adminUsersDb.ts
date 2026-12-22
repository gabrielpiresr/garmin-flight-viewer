import { BUCKET_ID, functions, ADMIN_USERS_FUNCTION_ID, ID, Permission, Role, storage } from "./appwrite";
import type { SagaAnacPerson } from "./sagaAnacSync";
import type { ProfileDocumentType, UserRole } from "./rbac";
import type { InstructorPreferenceLevel, SchedulePeriod } from "../types/schedule";
import type { AvailabilityType } from "../types/planning";
import type { Contract } from "../types/contracts";
import type { AdminDashboardData, AdminDashboardParams } from "../types/adminDashboard";
import type { AdminFlightReportPage, AdminFlightReportParams, AdminFlightReportRow } from "../types/adminFlightReports";
import type { AdminStudentsProgressData, AdminStudentsProgressParams } from "../types/adminStudents";
import type { AdminUserDetail, AdminUsersPage, AdminUserSummary } from "../types/adminUsers";
import type { StudentCreditAdjustmentInput, StudentCreditInput } from "../types/credits";
import type { StudentTrainingTrack } from "../types/trainingTrack";
import type { CapacityMonthActual, CapacityStudentInput } from "../types/capacityProjection";

export type ScheduleWeekFlightRow = {
  id: string;
  source_filename: string;
  created_at: string;
  aircraft_ident: string | null;
  duration_sec: number | null;
  flight_date: string | null;
  start_time: string | null;
  student_user_id: string | null;
  instructor_user_id: string | null;
  is_night: boolean | null;
  schedule_week_start: string | null;
  schedule_demand_id: string | null;
  saga_schedule_id: string | null;
  saga_schedule_sync_status: string | null;
  saga_schedule_synced_at: string | null;
};

export type SagaLedgerStatus = {
  enabled: boolean;
  report?: {
    at: string;
    warnings: string[];
    events: string[];
    balances: Array<{ model: string; local?: number; saga?: number; difference?: number; message: string }>;
  } | null;
};

type AdminUsersResponse = {
  ledgerStatus?: SagaLedgerStatus;
  users?: AdminUserSummary[];
  user?: AdminUserDetail;
  flights?: AdminFlightReportPage["flights"];
  flight?: AdminFlightReportRow;
  candidates?: AdminFlightReportRow[];
  transferred?: Record<string, number>;
  scheduleWeekFlights?: ScheduleWeekFlightRow[];
  nextCursor?: string | null;
  dashboard?: AdminDashboardData;
  studentsProgress?: AdminStudentsProgressData;
  capacityProjectionInputs?: CapacityProjectionInputs;
  trainingTracks?: StudentTrainingTrack[];
  total?: number;
  limit?: number;
  offset?: number;
  message?: string;
  auditEvent?: { id: string };
  auditEvents?: AdminAuditEvent[];
  deletion?: AdminUserDeletionSummary;
  createdContracts?: number;
  existingContracts?: number;
  nextStatus?: string;
  executionId?: string;
  fileId?: string;
  contract?: Contract;
  saga?: EnrollmentSagaResult;
  access?: EnrollmentAccessResult;
  creditSaga?: CreditSagaResult;
  duplicate?: boolean;
  data?: SagaAnacPerson;
  anacSync?: AdminUserAnacSyncResult;
  auditRecorded?: boolean;
  ok?: boolean;
};

export type EnrollmentSagaResult = {
  ok: boolean;
  skipped?: boolean;
  sagaUserId?: string;
  message?: string;
};

export type EnrollmentAccessResult = {
  ok?: boolean;
  already?: boolean;
  reason?: string;
  message?: string;
  updates?: Record<string, unknown>;
};

export type CreditSagaResult = {
  ok: boolean;
  status?: "completed" | "already_exists" | "skipped" | "failed" | string;
  marker?: string;
  sagaStudentId?: string;
  message?: string;
  logs?: string[];
};

export type AdminUserAnacSyncResult = {
  pending: boolean;
  message: string;
  error?: string | null;
  ratings?: number;
  licenses?: number;
  hasMedical?: boolean;
  hasPhoto?: boolean;
  examResults?: number;
  examPending?: boolean;
};

export type AdminUserDeletionSummary = {
  userId: string;
  deletedAuthUser: boolean;
  deletedDocuments: number;
  deletedFiles: number;
  deletedByCollection: Record<string, number>;
  errors: Array<{ collectionId: string; field: string; message: string }>;
  fileErrors: Array<{ bucketId: string; fileId: string; message: string }>;
};

export type AdminAuditEvent = {
  id: string;
  eventType: string;
  entityType: string;
  entityId: string;
  actorUserId: string;
  actorRole: string | null;
  schoolId: string | null;
  occurredAt: string;
  ip: string | null;
  userAgent: string | null;
  reason: string | null;
  beforeSnapshotJson: string | null;
  afterSnapshotJson: string | null;
  beforeHash: string | null;
  afterHash: string | null;
  eventHash: string | null;
};

function parseResponse(body: string | undefined): AdminUsersResponse {
  if (!body) return {};
  try {
    return JSON.parse(body) as AdminUsersResponse;
  } catch {
    return {};
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function isExecutionNotFoundError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const message = error.message.toLowerCase();
  const type = String((error as { type?: string }).type || "").toLowerCase();
  const code = Number((error as { code?: number }).code || 0);
  return (
    code === 404 ||
    type === "execution_not_found" ||
    message.includes("execution with the requested id could not be found") ||
    message.includes("execution_not_found") ||
    message.includes("requested id could not be found")
  );
}

async function getAdminUsersExecutionWithRetry(executionId: string, attempts = 8) {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await functions!.getExecution({
        functionId: ADMIN_USERS_FUNCTION_ID!,
        executionId,
      });
    } catch (error) {
      lastError = error;
      if (!isExecutionNotFoundError(error) || attempt >= attempts - 1) throw error;
      await sleep(400 + attempt * 400);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Execução não encontrada.");
}

async function executeAdminUsers(payload: Record<string, unknown>): Promise<AdminUsersResponse> {
  if (!functions || !ADMIN_USERS_FUNCTION_ID) {
    throw new Error("Função de usuários não configurada. Defina VITE_APPWRITE_ADMIN_USERS_FUNCTION_ID.");
  }

  const execution = await functions.createExecution({
    functionId: ADMIN_USERS_FUNCTION_ID,
    body: JSON.stringify(payload),
    async: false,
  });
  const response = parseResponse(execution.responseBody);
  if (execution.status === "failed" || execution.responseStatusCode >= 400) {
    throw new Error(response.message || "Falha ao executar função de usuários.");
  }
  return response;
}

async function executeAdminUsersAsync(payload: Record<string, unknown>, timeoutMs = 120000): Promise<AdminUsersResponse> {
  if (!functions || !ADMIN_USERS_FUNCTION_ID) {
    throw new Error("Função de usuários não configurada. Defina VITE_APPWRITE_ADMIN_USERS_FUNCTION_ID.");
  }

  const created = await functions.createExecution({
    functionId: ADMIN_USERS_FUNCTION_ID,
    body: JSON.stringify(payload),
    async: true,
  });
  const executionId = String(created.$id || "").trim();
  if (!executionId) {
    throw new Error("A execução da function admin-users não retornou um ID válido.");
  }

  const startedAt = Date.now();
  let execution = await getAdminUsersExecutionWithRetry(executionId);
  while (execution.status === "processing" || execution.status === "waiting") {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error("A execucao ainda esta em andamento no Appwrite. Aguarde um pouco e confira novamente.");
    }
    await sleep(2000);
    execution = await getAdminUsersExecutionWithRetry(executionId);
  }

  const response = parseResponse(execution.responseBody);
  if (execution.status === "failed" || execution.responseStatusCode >= 400) {
    throw new Error(
      response.message ||
        (execution.responseStatusCode === 422
          ? "Pendências na matrícula (perfil, documentos ou ANAC). Abra o detalhe do lead e confira."
          : "Falha ao executar funcao de usuarios."),
    );
  }
  return response;
}

export async function listAdminUserSummaries(params: {
  search: string;
  limit: number;
  offset: number;
  role?: UserRole | "";
  customRoleSlug?: string | null;
}): Promise<AdminUsersPage> {
  const response = await executeAdminUsers({ action: "listSummaries", ...params });
  return {
    users: response.users ?? [],
    total: response.total ?? response.users?.length ?? 0,
    limit: response.limit ?? params.limit,
    offset: response.offset ?? params.offset,
  };
}

export async function searchFlightPickerUsers(params: {
  role: UserRole;
  search?: string;
  limit?: number;
}): Promise<AdminUserSummary[]> {
  const response = await executeAdminUsers({ action: "searchFlightPickerUsers", ...params });
  return response.users ?? [];
}

export async function runEnrollmentAutomation(input: {
  leadId: string;
  trainingTrackId: string;
  templateIds: string[];
  customVarValues: Record<string, string>;
  createInSaga?: boolean;
  ignoreSagaDuplicates?: boolean;
  useStudentEmail?: boolean;
}): Promise<{
  createdContracts: number;
  nextStatus: string;
  saga?: EnrollmentSagaResult;
  access?: EnrollmentAccessResult;
}> {
  const response = await executeAdminUsersAsync({
    action: "runEnrollmentAutomation",
    leadId: input.leadId,
    trainingTrackId: input.trainingTrackId,
    templateIds: input.templateIds,
    customVarValues: input.customVarValues,
    createInSaga: input.createInSaga !== false,
    ignoreSagaDuplicates: input.ignoreSagaDuplicates === true,
    useStudentEmail: input.useStudentEmail === true,
  }, 15 * 60 * 1000);
  return {
    createdContracts: response.createdContracts ?? 0,
    nextStatus: response.nextStatus ?? "aguardando_assinatura_pagamento",
    saga: response.saga,
    access: response.access,
  };
}

export async function runRegistrationEnrollmentAutomation(input: {
  token: string;
  userId: string;
}): Promise<{
  createdContracts: number;
  existingContracts?: number;
  nextStatus: string;
  saga?: EnrollmentSagaResult;
  access?: EnrollmentAccessResult;
}> {
  const response = await executeAdminUsersAsync({
    action: "runRegistrationEnrollmentAutomation",
    token: input.token,
    userId: input.userId,
  });
  return {
    createdContracts: Number(response.createdContracts ?? 0),
    existingContracts: typeof response.existingContracts === "number" ? response.existingContracts : undefined,
    nextStatus: String(response.nextStatus || "aguardando_assinatura_pagamento"),
    saga: response.saga,
    access: response.access,
  };
}

export async function lookupSagaAnacPersonAdmin(input: {
  leadId: string;
  userId?: string | null;
  anacCode?: string;
  birthDate?: string;
  cpf?: string;
}): Promise<{ ok: boolean; data: SagaAnacPerson | null; message: string }> {
  const response = await executeAdminUsers({
    action: "lookupSagaAnacPersonAdmin",
    leadId: input.leadId,
    userId: input.userId || undefined,
    anacCode: input.anacCode,
    birthDate: input.birthDate,
    cpf: input.cpf,
  });
  const ok = response.ok === true && Boolean(response.data?.name);
  return {
    ok,
    data: ok ? (response.data ?? null) : null,
    message: response.message || (ok ? "Dados ANAC obtidos no SAGA." : "Consulta ANAC no SAGA não retornou dados."),
  };
}

export async function deleteSagaUser(input: {
  sagaUserId: string;
  userId?: string | null;
}): Promise<{ ok: boolean; message: string }> {
  const response = await executeAdminUsers({
    action: "deleteSagaUser",
    sagaUserId: input.sagaUserId,
    userId: input.userId || undefined,
  });
  return {
    ok: response.ok === true,
    message: response.message || (response.ok ? "Usuário excluído no SAGA." : "Falha ao excluir no SAGA."),
  };
}

export async function getAdminUserDetail(userId: string): Promise<AdminUserDetail> {
  const response = await executeAdminUsers({ action: "getDetail", userId });
  if (!response.user) throw new Error(response.message || "Usuário não retornado pela função.");
  return response.user;
}

function adminManagedProfileDocumentPermissions(): string[] {
  return [
    Permission.read(Role.users()),
    Permission.read(Role.label("admin")),
    Permission.update(Role.label("admin")),
    Permission.delete(Role.label("admin")),
  ];
}

export async function uploadAdminUserProfileDocument(input: {
  userId: string;
  type: ProfileDocumentType;
  file: File;
}): Promise<AdminUserDetail> {
  if (!storage || !BUCKET_ID) {
    throw new Error("Appwrite Storage nao configurado.");
  }
  const uploaded = await storage.createFile(BUCKET_ID, ID.unique(), input.file, adminManagedProfileDocumentPermissions());
  try {
    const response = await executeAdminUsers({
      action: "attachProfileDocument",
      userId: input.userId,
      documentType: input.type,
      fileId: uploaded.$id,
      fileName: input.file.name,
      mimeType: input.file.type || "application/octet-stream",
      fileSize: input.file.size,
    });
    if (!response.user) throw new Error(response.message || "Usuario nao retornado pela funcao.");
    return response.user;
  } catch (error) {
    await storage.deleteFile(BUCKET_ID, uploaded.$id).catch(() => undefined);
    throw error;
  }
}

export async function createAdminUser(input: {
  fullName: string;
  email: string;
  password: string;
  role: UserRole;
  phone?: string;
  cpf?: string;
  birthDate?: string;
  anacCode?: string;
  isActive?: boolean;
}): Promise<AdminUserDetail> {
  const response = await executeAdminUsers({ action: "createUser", user: input });
  if (!response.user) throw new Error(response.message || "Usuario nao retornado pela funcao.");
  return response.user;
}

export async function updateAdminUserPassword(userId: string, password: string): Promise<{ auditRecorded: boolean }> {
  const response = await executeAdminUsers({ action: "updateUserPassword", userId, password });
  if (response.ok !== true) throw new Error(response.message || "Não foi possível definir a nova senha.");
  return { auditRecorded: response.auditRecorded === true };
}

export async function listAdminFlightReports(params: AdminFlightReportParams = {}): Promise<AdminFlightReportPage> {
  const response = await executeAdminUsers({ action: "listFlightReports", ...params });
  return {
    flights: response.flights ?? [],
    total: response.total ?? response.flights?.length ?? 0,
    limit: response.limit ?? params.limit ?? 100,
    nextCursor: response.nextCursor ?? null,
  };
}

export async function createGhostFlight(input: {
  flightDate: string;
  aircraftIdent: string;
  instructorUserId: string;
  studentUserId: string;
  startTime?: string;
  observation?: string;
}): Promise<AdminFlightReportRow> {
  const response = await executeAdminUsers({ action: "createGhostFlight", ...input });
  if (!response.flight) throw new Error(response.message || "Voo temporario nao retornado pela funcao.");
  return response.flight;
}

export async function updateGhostFlight(input: {
  flightId: string;
  flightDate: string;
  aircraftIdent: string;
  instructorUserId: string;
  studentUserId: string;
  startTime?: string;
  observation?: string;
}): Promise<AdminFlightReportRow> {
  const response = await executeAdminUsers({ action: "updateGhostFlight", ...input });
  if (!response.flight) throw new Error(response.message || "Voo temporario nao retornado pela funcao.");
  return response.flight;
}

export async function deleteGhostFlight(flightId: string): Promise<void> {
  const response = await executeAdminUsers({ action: "deleteGhostFlight", flightId });
  if (response.ok !== true) throw new Error(response.message || "Falha ao excluir voo temporario.");
}

export async function listGhostMergeCandidates(ghostFlightId: string): Promise<AdminFlightReportRow[]> {
  const response = await executeAdminUsers({ action: "listGhostMergeCandidates", ghostFlightId });
  return response.candidates ?? [];
}

export async function finalizeGhostFlightMerge(input: {
  ghostFlightId: string;
  realFlightId: string;
}): Promise<Record<string, number>> {
  const response = await executeAdminUsers({ action: "finalizeGhostFlightMerge", ...input });
  if (response.ok !== true) throw new Error(response.message || "Falha ao apontar voo temporario.");
  return response.transferred ?? {};
}

export async function getAdminDashboardSummary(params: AdminDashboardParams): Promise<AdminDashboardData> {
  const response = await executeAdminUsers({ action: "getDashboardSummary", ...params });
  if (!response.dashboard) throw new Error(response.message || "Dashboard não retornado pela função.");
  return response.dashboard;
}

export async function getAdminStudentsProgress(params: AdminStudentsProgressParams): Promise<AdminStudentsProgressData> {
  const response = await executeAdminUsers({ action: "getStudentsProgress", ...params });
  if (!response.studentsProgress) throw new Error(response.message || "Painel de alunos não retornado pela função.");
  return response.studentsProgress;
}

export type CapacityProjectionInputs = {
  generatedAt: string;
  today: string;
  lookbackDays: number;
  students: CapacityStudentInput[];
  actuals: CapacityMonthActual[];
};

export async function getCapacityProjectionInputs(params: {
  today: string;
  lookbackDays: number;
}): Promise<CapacityProjectionInputs> {
  try {
    const response = await executeAdminUsers({ action: "getCapacityProjectionInputs", ...params });
    if (response.capacityProjectionInputs) {
      return await ensureCourseFlownHours(response.capacityProjectionInputs, params.today);
    }
  } catch (error) {
    const fallback = await loadCapacityProjectionInputsFallbackSafe(params);
    if (fallback) return fallback;
    throw error instanceof Error ? error : new Error("Dados de projeção não retornados pela função.");
  }
  const fallback = await loadCapacityProjectionInputsFallbackSafe(params);
  if (fallback) return fallback;
  throw new Error("Dados de projeção não retornados pela função.");
}

async function ensureCourseFlownHours(
  payload: CapacityProjectionInputs,
  today: string,
): Promise<CapacityProjectionInputs> {
  if (payload.students.every((student) => student.courseFlownHours != null)) return payload;
  try {
    const { applyCourseFlownHours } = await import("./capacityProjectionInputs");
    const { listAllSavedFlights } = await import("./flightsDb");
    const flights = await listAllSavedFlights({ userId: "admin", role: "admin" }, { pageSize: 100, maxItems: 4000 });
    if (flights.error || !flights.data) return payload;
    return { ...payload, students: applyCourseFlownHours(payload.students, flights.data, today) };
  } catch {
    return payload;
  }
}

async function loadCapacityProjectionInputsFallbackSafe(params: {
  today: string;
  lookbackDays: number;
}): Promise<CapacityProjectionInputs | null> {
  try {
    const { loadCapacityProjectionInputsFallback } = await import("./capacityProjectionInputs");
    return await loadCapacityProjectionInputsFallback(params);
  } catch {
    return null;
  }
}

export type AdminUserProfileUpdateInput = {
  fullName?: string;
  nickname?: string;
  email?: string;
  cpf?: string;
  phone?: string;
  birthDate?: string;
  anacCode?: string;
  sagaUserId?: string;
  weightKg?: number | null;
  heightCm?: number | null;
  rg?: string;
  rgOrgaoExpedidor?: string;
  rgDataEmissao?: string;
  endereco?: string;
  cep?: string;
  cidade?: string;
  uf?: string;
  nacionalidade?: string;
  estadoCivil?: string;
  sexo?: string;
  naturalidade?: string;
  filiacaoPai?: string;
  filiacaoMae?: string;
  escolaridade?: string;
  escolaridadePeriodo?: string;
  escolaridadeCurso?: string;
  alergiasMedicamentos?: string;
  emergenciaNome?: string;
  emergenciaParentesco?: string;
  emergenciaEndereco?: string;
  emergenciaTelefone?: string;
  isActive?: boolean;
};

export async function updateAdminUserProfile(
  userId: string,
  profile: AdminUserProfileUpdateInput,
): Promise<AdminUserDetail> {
  const response = await executeAdminUsers({
    action: "updateProfile",
    userId,
    profile,
  });
  if (!response.user) throw new Error(response.message || "Usuário não retornado pela função.");
  return response.user;
}

export async function generateAdminUserEnrollmentForm(userId: string): Promise<{
  user: AdminUserDetail;
  fileId: string;
  contract?: Contract;
}> {
  const response = await executeAdminUsers({
    action: "generateEnrollmentFormForUser",
    userId,
  });
  if (!response.user) throw new Error(response.message || "Usuário não retornado pela função.");
  if (!response.fileId) throw new Error(response.message || "Ficha de matrícula não retornada.");
  return { user: response.user, fileId: response.fileId, contract: response.contract };
}

export async function forceAdminUserAnacSync(userId: string): Promise<{
  user: AdminUserDetail;
  anacSync: AdminUserAnacSyncResult;
}> {
  const response = await executeAdminUsers({
    action: "forceAnacSync",
    userId,
  });
  if (!response.user) throw new Error(response.message || "Usuário não retornado pela função.");
  return {
    user: response.user,
    anacSync: response.anacSync ?? {
      pending: true,
      message: response.message || "Consulta ANAC pendente.",
    },
  };
}

export async function updateAdminUserRole(
  userId: string,
  assignedRoleSlugs: string[],
): Promise<AdminUserDetail> {
  const response = await executeAdminUsers({
    action: "updateRole",
    userId,
    assignedRoleSlugs,
  });
  if (!response.user) throw new Error(response.message || "Usuário não retornado pela função.");
  return response.user;
}

export async function switchActiveRole(roleSlug: string): Promise<AdminUserDetail> {
  const response = await executeAdminUsers({
    action: "switchActiveRole",
    roleSlug,
  });
  if (!response.user) throw new Error(response.message || "Não foi possível trocar o role ativo.");
  return response.user;
}

export async function updateAdminUserInstructorPreferences(
  user: AdminUserSummary | AdminUserDetail,
  payload: {
    preferenceLevel: InstructorPreferenceLevel;
    availability: Array<{
      dayOfWeek: number;
      period: SchedulePeriod;
      availabilityType: AvailabilityType;
    }>;
  },
): Promise<AdminUserDetail> {
  const response = await executeAdminUsers({
    action: "updateInstructorPreferences",
    userId: user.userId,
    preferenceLevel: payload.preferenceLevel,
    availability: payload.availability,
  });
  if (!response.user) {
    throw new Error(
      response.message ||
        "A função admin-users está desatualizada. Faça o deploy da função para salvar preferências de instrutor.",
    );
  }
  return response.user;
}

export async function assignAdminUserTrainingTrack(
  userId: string,
  trackId: string,
  isPrimary = false,
): Promise<AdminUserDetail> {
  const response = await executeAdminUsers({ action: "assignStudentTrainingTrack", userId, trackId, isPrimary });
  if (!response.user) throw new Error(response.message || "Usuário não retornado pela função.");
  return response.user;
}

export async function setAdminUserPrimaryTrainingTrack(userId: string, trackId: string): Promise<AdminUserDetail> {
  const response = await executeAdminUsers({ action: "setPrimaryStudentTrainingTrack", userId, trackId });
  if (!response.user) throw new Error(response.message || "Usuário não retornado pela função.");
  return response.user;
}

export async function removeAdminUserTrainingTrack(userId: string, assignmentId: string): Promise<AdminUserDetail> {
  const response = await executeAdminUsers({ action: "removeStudentTrainingTrack", userId, assignmentId });
  if (!response.user) throw new Error(response.message || "Usuário não retornado pela função.");
  return response.user;
}

export async function setAdminUserFlightReviewClubMembership(
  userId: string,
  assignmentId: string,
  isMember: boolean,
): Promise<AdminUserDetail> {
  const response = await executeAdminUsers({
    action: "setStudentTrackFlightReviewClubMembership",
    userId,
    assignmentId,
    isMember,
  });
  if (!response.user) throw new Error(response.message || "UsuÃ¡rio nÃ£o retornado pela funÃ§Ã£o.");
  return response.user;
}

export async function getSagaLedgerStatus(userId: string): Promise<SagaLedgerStatus> {
  const result = await executeAdminUsers({ action: "getSagaLedgerStatus", userId });
  if (!result.ledgerStatus) throw new Error("Estado da conciliação indisponível.");
  return result.ledgerStatus;
}

export async function reconcileAdminLedger(userId: string, key?: string): Promise<void> {
  const result = await executeAdminUsersAsync({
    action: key ? "deleteLinkedLedgerEntry" : "syncStudentLedger", userId, key,
  });
  if (!result.ok) throw new Error(result.message || "Conciliação não confirmada.");
}

export async function createAdminManualDebit(debit: {
  userId: string; aircraftModelId: string; date: string; hours: number; amount: number; reason: string;
}): Promise<boolean> {
  const response = await executeAdminUsers({ action: "createManualDebit", debit });
  if (!response.ok) throw new Error(response.message || "Débito sem confirmação. Verifique o extrato.");
  return Boolean(response.duplicate);
}

export async function createAdminUserCredit(input: StudentCreditInput, requestId = crypto.randomUUID() as string): Promise<CreditSagaResult | null> {
  const response = await executeAdminUsers({ action: "createCredit", credit: input, requestId });
  return response.creditSaga ?? null;
}

export async function updateAdminUserCredit(creditId: string, input: StudentCreditInput): Promise<void> {
  await executeAdminUsers({ action: "updateCredit", creditId, credit: input });
}

export async function deleteAdminUserCredit(creditId: string, userId: string): Promise<void> {
  await executeAdminUsers({ action: "deleteCredit", creditId, userId });
}

export async function deleteAdminUserCreditAdjustment(adjustmentId: string, userId: string): Promise<void> {
  await executeAdminUsers({ action: "deleteCreditAdjustment", adjustmentId, userId });
}

export async function updateAdminUserCreditAdjustment(
  adjustmentId: string,
  input: StudentCreditAdjustmentInput,
): Promise<void> {
  await executeAdminUsers({ action: "updateCreditAdjustment", adjustmentId, adjustment: input });
}

export async function deleteAdminUserCascade(userId: string, reason?: string): Promise<AdminUserDeletionSummary> {
  const response = await executeAdminUsersAsync({ action: "deleteUserCascade", userId, reason: reason ?? null });
  if (!response.deletion) throw new Error(response.message || "Resumo da exclusao nao retornado pela funcao.");
  return response.deletion;
}

export async function listAdminUsers(search: string): Promise<AdminUserSummary[]> {
  const page = await listAdminUserSummaries({ search, limit: 25, offset: 0 });
  return page.users;
}

export async function reopenAdminFlightForEdit(input: {
  flightId: string;
  reason: string;
}): Promise<void> {
  await executeAdminUsers({
    action: "reopenFlightForEdit",
    flightId: input.flightId,
    reason: input.reason,
  });
}

export async function createAdminAuditEvent(input: {
  eventType: string;
  entityType: string;
  entityId: string;
  reason?: string | null;
  beforeSnapshot?: unknown;
  afterSnapshot?: unknown;
}): Promise<void> {
  await executeAdminUsers({
    action: "createAuditEvent",
    eventType: input.eventType,
    entityType: input.entityType,
    entityId: input.entityId,
    reason: input.reason ?? null,
    beforeSnapshot: input.beforeSnapshot ?? null,
    afterSnapshot: input.afterSnapshot ?? null,
  });
}

export async function listFlightAuditEvents(flightId: string): Promise<AdminAuditEvent[]> {
  const response = await executeAdminUsers({
    action: "listFlightAuditEvents",
    flightId,
  });
  return response.auditEvents ?? [];
}

/** Voos da semana para a escala (visão completa), via função admin com API key. */
export async function listScheduleWeekFlights(weekStart: string): Promise<ScheduleWeekFlightRow[]> {
  const response = await executeAdminUsers({
    action: "listScheduleWeekFlights",
    weekStart,
  });
  return response.scheduleWeekFlights ?? [];
}
