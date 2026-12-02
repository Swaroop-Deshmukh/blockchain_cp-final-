import type { ExamPaper } from '@paperguard/watermark/schema';
import { SERVICE_URLS } from './config.js';

export interface ApiExamRecord {
  examId: string;
  title: string;
  paperHash: string;
  codewordMerkleRoot: string | null;
  commitmentMerkleRoot: string | null;
  variantMerkleRoot: string | null;
  tracingReferenceHash: string | null;
  sectionCount: number;
  centreCount: number;
  releaseWindowStart: number;
  releaseWindowEnd: number;
  startTime: number;
  endTime: number;
  state: string;
  approvalCount: number;
  abortVoteCount: number;
  updatedAt: string;
}

export interface ApiCustodianRecord {
  address: string;
  label: string;
  x25519PublicKey: string;
  stakeWei: string;
  totalSlashedWei: string;
  registeredTxHash: string | null;
  updatedAt: string;
}

export interface ApiCentreRecord {
  centreIndex: number;
  code: string;
  name: string;
  city: string;
  accountAddress: string;
  x25519PublicKey: string;
  registeredTxHash: string | null;
  updatedAt: string;
}

export interface ApiChainEvent {
  id: string;
  txHash: string;
  logIndex: number;
  blockNumber: number;
  contractName: string;
  eventName: string;
  argsJson: string;
  createdAt: string;
}

export interface ServiceHealth {
  ok: boolean;
  service: string;
  address?: string;
  x25519PublicKeyHex?: string;
  centreIndex?: number;
  custodianNumber?: number;
  latencyMs: number;
  error?: string;
}

export interface BoardProgressStep {
  stepId: string;
  label: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  detail?: string;
  txHash?: string;
  timestamp: string;
}

export interface BoardPrepareReceipt {
  examId: string;
  paperHash: string;
  codewordMerkleRoot: string;
  commitmentMerkleRoot: string;
  variantMerkleRoot: string;
  txHashes: string[];
}

export interface BoardJobSnapshot {
  jobId: string;
  examId: string;
  status: 'running' | 'completed' | 'failed';
  steps: BoardProgressStep[];
  result?: BoardPrepareReceipt;
  error?: string;
}

export interface BoardExamPublicRecord {
  examId: string;
  paperHash: string;
  codewordMerkleRoot: string;
  commitmentMerkleRoot: string;
  variantMerkleRoot: string;
  txHashes: string[];
  createdAt: string;
}

export interface CustodianTxLogEntry {
  id: string;
  examId: string;
  action: 'approve_release' | 'record_delivery' | 'emergency_abort';
  status: 'confirmed' | 'reverted';
  txHash?: string;
  detail: string;
  timestamp: string;
}

export interface CustodianStatusResponse {
  ok: boolean;
  custodianNumber: number;
  address: string;
  x25519PublicKeyHex: string;
  unlocked: boolean;
  registered: boolean;
  active: boolean;
  eligible: boolean;
  stakeWei: string;
  totalSlashedWei: string;
  examStatus: null | {
    examId: string;
    state: number;
    releaseWindowStart: number;
    releaseWindowEnd: number;
    hasApproved: boolean;
    hasVotedAbort: boolean;
    approvalCount: number;
    abortVoteCount: number;
    slashedForExam: boolean;
    deliveries: Array<{ centreIndex: number; deliveryHash: string; delivered: boolean }>;
  };
  txLog: CustodianTxLogEntry[];
}

export interface CentreSlotItem {
  custodianIndex: number;
  custodianAddress: string;
  x25519PublicKeyHex: string;
  status: 'waiting' | 'verified' | 'rejected';
  arrivedAt: string | null;
  deliveryHash: string | null;
  verifiedSections: number;
  totalSections: number;
  reason?: string;
}

export interface CentreSlotsSnapshot {
  examId: string;
  centreIndex: number;
  address: string;
  x25519PublicKeyHex: string;
  threshold: number;
  receivedValidCount: number;
  locked: boolean;
  unlockedAt: string | null;
  examState: number;
  sectionCount: number;
  assembledSections: number;
  rejectedSharesCount: number;
  paperHash: string;
  commitmentMerkleRoot: string;
  variantMerkleRoot: string;
  commitmentMerkleVerified: boolean;
  variantMerkleVerified: boolean;
  paperHashVerified: boolean;
  slots: CentreSlotItem[];
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    if (!res.ok) {
      const msg =
        (parsed as { error?: string } | null)?.error ??
        `HTTP ${res.status} from ${new URL(url).pathname}`;
      throw new Error(msg);
    }
    return parsed as T;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function checkServiceHealth(
  baseUrl: string,
  fallbackName: string,
): Promise<ServiceHealth> {
  const t0 = performance.now();
  try {
    const data = await fetchJson<Omit<ServiceHealth, 'latencyMs'>>(`${baseUrl}/health`);
    return { ...data, latencyMs: Math.round(performance.now() - t0) };
  } catch (err) {
    return {
      ok: false,
      service: fallbackName,
      latencyMs: Math.round(performance.now() - t0),
      error: err instanceof Error ? err.message : 'Service unreachable',
    };
  }
}

export async function fetchExams(): Promise<ApiExamRecord[]> {
  const data = await fetchJson<{ exams: ApiExamRecord[] }>(`${SERVICE_URLS.api}/exams`);
  return data.exams;
}

export async function fetchCustodians(): Promise<ApiCustodianRecord[]> {
  const data = await fetchJson<{ custodians: ApiCustodianRecord[] }>(
    `${SERVICE_URLS.api}/custodians`,
  );
  return data.custodians;
}

export async function fetchCentres(): Promise<ApiCentreRecord[]> {
  const data = await fetchJson<{ centres: ApiCentreRecord[] }>(`${SERVICE_URLS.api}/centres`);
  return data.centres;
}

export async function fetchEvents(limit = 60): Promise<ApiChainEvent[]> {
  const data = await fetchJson<{ events: ApiChainEvent[] }>(
    `${SERVICE_URLS.api}/events?limit=${limit}`,
  );
  return data.events;
}

export async function fetchBoardRecords(): Promise<BoardExamPublicRecord[]> {
  const data = await fetchJson<{ records: BoardExamPublicRecord[] }>(
    `${SERVICE_URLS.board}/exams/records`,
  );
  return data.records;
}

export async function startBoardPrepare(payload: {
  examId: string;
  paper: ExamPaper;
  centreIds: string[];
  seatsPerCentre: string[];
  schedule: {
    releaseWindowStart: number;
    releaseWindowEnd: number;
    startTime: number;
    endTime: number;
  };
  /** v2: seal with the double lock (custodian ceremony key + time key + opening committee). */
  releaseMode?: 'double_lock';
  releaseLeadSeconds?: number;
}): Promise<{ jobId: string; examId: string }> {
  return fetchJson<{ jobId: string; examId: string }>(
    `${SERVICE_URLS.board}/exams/prepare-and-lock/start`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
}

export async function fetchBoardJob(jobId: string): Promise<BoardJobSnapshot> {
  return fetchJson<BoardJobSnapshot>(`${SERVICE_URLS.board}/jobs/${encodeURIComponent(jobId)}`);
}

export function subscribeBoardJobStream(
  jobId: string,
  onSnapshot: (snapshot: BoardJobSnapshot) => void,
  onError?: (err: string) => void,
): () => void {
  const source = new EventSource(`${SERVICE_URLS.board}/jobs/${encodeURIComponent(jobId)}/stream`);
  source.onmessage = (ev) => {
    try {
      const parsed = JSON.parse(ev.data) as BoardJobSnapshot;
      onSnapshot(parsed);
      if (parsed.status === 'completed' || parsed.status === 'failed') {
        source.close();
      }
    } catch {
      // ignore malformed event chunk
    }
  };
  source.onerror = () => {
    onError?.('Live board-node stream interrupted; checking job status');
    source.close();
  };
  return () => source.close();
}

export async function triggerBoardExamAction(
  examId: string,
  action: 'open-window' | 'start' | 'close',
): Promise<{ examId: string; txHash: string }> {
  return fetchJson<{ examId: string; txHash: string }>(
    `${SERVICE_URLS.board}/exams/${encodeURIComponent(examId)}/${action}`,
    { method: 'POST' },
  );
}

export async function fetchCustodianStatus(
  custodianNumber: number,
  examId?: string,
  consoleToken?: string,
): Promise<CustodianStatusResponse> {
  const baseUrl = SERVICE_URLS.custodians[custodianNumber - 1];
  if (!baseUrl) throw new Error(`Unknown custodian #${custodianNumber}`);
  const q = examId ? `?examId=${encodeURIComponent(examId)}` : '';
  return fetchJson<CustodianStatusResponse>(`${baseUrl}/status${q}`, {
    headers: consoleToken ? { Authorization: `Bearer ${consoleToken}` } : undefined,
  });
}

export async function unlockCustodianWithSiwe(
  custodianNumber: number,
  passphrase: string,
): Promise<{ nodeToken: string; apiToken: string; address: string }> {
  const baseUrl = SERVICE_URLS.custodians[custodianNumber - 1];
  if (!baseUrl) throw new Error(`Unknown custodian #${custodianNumber}`);
  const status = await fetchCustodianStatus(custodianNumber);
  const { nonce, message } = await fetchJson<{ nonce: string; message: string }>(
    `${SERVICE_URLS.api}/auth/siwe/nonce`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: status.address, chainId: 31337 }),
    },
  );
  const unlock = await fetchJson<{
    ok: boolean;
    token: string;
    siweSignature: string;
    address: string;
  }>(`${baseUrl}/console/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passphrase, siweMessage: message }),
  });
  const siweRes = await fetchJson<{ token: string; role: string; address: string }>(
    `${SERVICE_URLS.api}/auth/siwe/verify`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature: unlock.siweSignature, nonce }),
    },
  );
  return { nodeToken: unlock.token, apiToken: siweRes.token, address: unlock.address };
}

export async function lockCustodianConsole(
  custodianNumber: number,
  consoleToken?: string,
): Promise<void> {
  const baseUrl = SERVICE_URLS.custodians[custodianNumber - 1];
  if (!baseUrl) return;
  await fetchJson(`${baseUrl}/console/lock`, {
    method: 'POST',
    headers: consoleToken ? { Authorization: `Bearer ${consoleToken}` } : undefined,
  });
}

export async function invokeCustodianAction<T>(
  custodianNumber: number,
  examId: string,
  action: 'approve-and-deliver' | 'deliver' | 'approve' | 'abort-vote',
  consoleToken: string,
): Promise<T> {
  const baseUrl = SERVICE_URLS.custodians[custodianNumber - 1];
  if (!baseUrl) throw new Error(`Unknown custodian #${custodianNumber}`);
  return fetchJson<T>(`${baseUrl}/exams/${encodeURIComponent(examId)}/${action}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${consoleToken}` },
  });
}

export async function fetchCentreSlots(
  centreIndex: number,
  examId: string,
): Promise<CentreSlotsSnapshot> {
  const baseUrl = SERVICE_URLS.centres[centreIndex];
  if (!baseUrl) throw new Error(`Unknown centre #${centreIndex}`);
  return fetchJson<CentreSlotsSnapshot>(`${baseUrl}/exams/${encodeURIComponent(examId)}/slots`);
}

export async function triggerCentreAssemble(
  centreIndex: number,
  examId: string,
): Promise<{
  examId: string;
  centreIndex: number;
  assembledSections: number;
  rejectedSharesCount: number;
}> {
  const baseUrl = SERVICE_URLS.centres[centreIndex];
  if (!baseUrl) throw new Error(`Unknown centre #${centreIndex}`);
  return fetchJson(`${baseUrl}/exams/${encodeURIComponent(examId)}/assemble`, {
    method: 'POST',
  });
}

export async function unlockCentreConsole(
  centreIndex: number,
  credentials: { passphrase?: string; consoleToken?: string },
): Promise<{ ok: boolean; token: string; centreIndex: number }> {
  const baseUrl = SERVICE_URLS.centres[centreIndex];
  if (!baseUrl) throw new Error(`Unknown centre #${centreIndex}`);
  return fetchJson(`${baseUrl}/console/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(credentials),
  });
}

export async function fetchCentreDecryptedMeta(
  centreIndex: number,
  examId: string,
  token: string,
): Promise<{
  examId: string;
  centreIndex: number;
  sections: Array<{ section: { id: string; title: string; questions: unknown[] } }>;
}> {
  const baseUrl = SERVICE_URLS.centres[centreIndex];
  if (!baseUrl) throw new Error(`Unknown centre #${centreIndex}`);
  return fetchJson(`${baseUrl}/console/exams/${encodeURIComponent(examId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

// --- Phase 5 APIs: Admin, Public Status, Chain Explorer Verification, Forensics ---

export interface ApiCandidateSeat {
  id: string;
  examId: string;
  centreIndex: number;
  seatId: string;
  candidateName: string;
  email: string | null;
  allocated: boolean;
  conflictReason: string | null;
  attendanceStatus: 'registered' | 'present' | 'absent';
  attendanceMarkedAt: string | null;
  printedAt: string | null;
}

export interface ApiSeatsResponse {
  seats: ApiCandidateSeat[];
  total: number;
  page: number;
  totalPages: number;
  conflictCount: number;
  presentCount: number;
  printedCount: number;
}

export interface CsvImportResult {
  importedCount: number;
  conflictCount: number;
  errorCount: number;
  errors: Array<{ rowNumber: number; seatId: string; field: string; reason: string }>;
  generatedAdmitCodes: Array<{ seatId: string; admitCode: string; centreIndex: number }>;
}

export interface AdmitCardPreview {
  examId: string;
  seatId: string;
  candidateName: string;
  centreCode: string;
  centreName: string;
  signedToken: string;
  qrPayload: string;
  qrDataUrl: string;
}

export interface PublicExamStatus {
  examId: string;
  title: string;
  state: string;
  approvalCount: number;
  abortVoteCount: number;
  releaseWindowStart: number;
  releaseWindowEnd: number;
  startTime: number;
  endTime: number;
  sectionCount: number;
  centreCount: number;
  paperHash: string;
  codewordMerkleRoot: string | null;
}

export interface AuditChainVerification {
  examId: string;
  verified: boolean;
  chains: Array<{
    logType: number;
    label: string;
    batchesCount: number;
    computedAccumulator: string;
    onChainAccumulator: string | null;
    validChain: boolean;
    matchesOnChain: boolean | null;
    brokenAtBatchIndex?: number;
  }>;
  batches: Array<{
    id: string;
    examId: string;
    logType: number;
    batchIndex: number;
    batchMerkleRoot: string;
    newAccumulator: string;
    itemCount: number;
    blockTimestamp: number;
    loggerAddress: string;
    txHash: string;
    createdAt: string;
  }>;
}

export interface SuspectRankingDto {
  centreIndex: number;
  centreId: string;
  score: number;
  flagged: boolean;
  layers: {
    zeroWidthMatchedBits: number;
    zeroWidthTotalBits: number;
    questionOrderCorrelation: number;
    questionOrderPairsCompared: number;
    optionOrderMatches: number;
    optionOrderTotal: number;
    tardosNormalizedScore: number;
    tardosRawScore: number;
    tardosObservedBits: number;
    tardosMatchedBits: number;
  };
}

export interface ForensicTraceReportDto {
  reportId: string;
  examId: string;
  createdAt: string;
  inputKind: 'text' | 'pdf';
  inputChars: number;
  tracingReferenceHash: string;
  publishTxHash?: string;
  trace: {
    rankedSuspects: SuspectRankingDto[];
    flaggedSuspects: SuspectRankingDto[];
    matchedQuestionsCount: number;
    extractedZeroWidthBlocks: number;
    observedTardosBitsCount: number;
    layersDetected: {
      zeroWidth: boolean;
      questionOrder: boolean;
      optionOrder: boolean;
      synonym: boolean;
      content: boolean;
    };
  };
  merkleVerification: null | {
    accusedCentreId: string;
    accusedSeatId: string;
    codewordDigest: string;
    leafHash: string;
    proof: string[];
    onChainCodewordRoot: string;
    localTreeMatchesOnChainRoot: boolean;
    onChainMerkleVerified: boolean;
  };
}

export async function unlockBoardSiweToken(
  passphrase: string,
): Promise<{ token: string; address: string }> {
  const health = await fetchJson<{ address: string }>(`${SERVICE_URLS.board}/health`);
  const { nonce, message } = await fetchJson<{ nonce: string; message: string }>(
    `${SERVICE_URLS.api}/auth/siwe/nonce`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: health.address, chainId: 31337 }),
    },
  );
  const unlock = await fetchJson<{ siweSignature: string; address: string }>(
    `${SERVICE_URLS.board}/console/unlock`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ passphrase, siweMessage: message }),
    },
  );
  const verify = await fetchJson<{ token: string; address: string }>(
    `${SERVICE_URLS.api}/auth/siwe/verify`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature: unlock.siweSignature, nonce }),
    },
  );
  return { token: verify.token, address: verify.address };
}

export async function loginStaffApi(
  username: string,
  password: string,
  totpCode: string,
): Promise<{ token: string; role: string }> {
  return fetchJson<{ token: string; role: string }>(`${SERVICE_URLS.api}/auth/staff/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password, totpCode }),
  });
}

export async function fetchExamSeats(
  examId: string,
  token: string,
  params: {
    search?: string;
    centreIndex?: string;
    status?: string;
    conflictOnly?: boolean;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
    page?: number;
    limit?: number;
  } = {},
): Promise<ApiSeatsResponse> {
  const qs = new URLSearchParams();
  if (params.search) qs.set('search', params.search);
  if (params.centreIndex !== undefined && params.centreIndex !== 'all') {
    qs.set('centreIndex', params.centreIndex);
  }
  if (params.status && params.status !== 'all') qs.set('status', params.status);
  if (params.conflictOnly) qs.set('conflictOnly', 'true');
  if (params.sortBy) qs.set('sortBy', params.sortBy);
  if (params.sortDir) qs.set('sortDir', params.sortDir);
  if (params.page) qs.set('page', String(params.page));
  if (params.limit) qs.set('limit', String(params.limit));

  return fetchJson<ApiSeatsResponse>(
    `${SERVICE_URLS.api}/exams/${encodeURIComponent(examId)}/seats?${qs.toString()}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
}

export async function importCandidatesCsv(
  examId: string,
  csv: string,
  token: string,
): Promise<CsvImportResult> {
  return fetchJson<CsvImportResult>(
    `${SERVICE_URLS.api}/exams/${encodeURIComponent(examId)}/candidates/import`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ csv }),
    },
  );
}

export async function markSeatAttendance(
  examId: string,
  seatId: string,
  status: 'registered' | 'present' | 'absent',
  token: string,
): Promise<void> {
  await fetchJson(
    `${SERVICE_URLS.api}/exams/${encodeURIComponent(examId)}/seats/${encodeURIComponent(seatId)}/attendance`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ status }),
    },
  );
}

export async function fetchAdmitCardPreview(
  examId: string,
  seatId: string,
  token: string,
): Promise<AdmitCardPreview> {
  return fetchJson<AdmitCardPreview>(
    `${SERVICE_URLS.api}/exams/${encodeURIComponent(examId)}/seats/${encodeURIComponent(seatId)}/admit-card?format=json`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
}

export async function downloadAdmitCardPdfBlob(
  examId: string,
  seatId: string,
  token: string,
): Promise<Blob> {
  const res = await fetch(
    `${SERVICE_URLS.api}/exams/${encodeURIComponent(examId)}/seats/${encodeURIComponent(seatId)}/admit-card`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
}

export async function fetchPublicStatus(): Promise<PublicExamStatus[]> {
  const data = await fetchJson<{ exams: PublicExamStatus[] }>(`${SERVICE_URLS.api}/public/status`);
  return data.exams;
}

export async function verifyAuditChain(examId: string): Promise<AuditChainVerification> {
  return fetchJson<AuditChainVerification>(
    `${SERVICE_URLS.api}/audit/${encodeURIComponent(examId)}/verify`,
  );
}

export async function fetchForensicsHealth(): Promise<{
  ok: boolean;
  service: string;
  ocrSupported: boolean;
}> {
  return fetchJson(`${SERVICE_URLS.forensics}/health`);
}

export async function fetchForensicsReports(): Promise<ForensicTraceReportDto[]> {
  const data = await fetchJson<{ reports: ForensicTraceReportDto[] }>(
    `${SERVICE_URLS.forensics}/forensics/reports`,
  );
  return data.reports;
}

export async function runForensicsTrace(payload: {
  examId: string;
  leakedText?: string;
  leakedPdfBase64?: string;
  accusedSeatId?: string;
  mimeType?: string;
}): Promise<ForensicTraceReportDto> {
  return fetchJson<ForensicTraceReportDto>(`${SERVICE_URLS.forensics}/forensics/trace`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function downloadForensicReportPdfBlob(report: ForensicTraceReportDto): Promise<Blob> {
  const res = await fetch(`${SERVICE_URLS.forensics}/forensics/report-pdf`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ report }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
}

export async function verifyForensicClaim(payload: {
  examId: string;
  centreId: string;
  seatId: string;
  codewordDigest: string;
  proof: string[];
}): Promise<{ leafHash: string; verified: boolean; onChainVerified: boolean }> {
  return fetchJson(`${SERVICE_URLS.forensics}/forensics/verify-claim`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function markExamAuditedOnChain(
  examId: string,
): Promise<{ examId: string; txHash: string; state: string }> {
  return fetchJson(
    `${SERVICE_URLS.forensics}/forensics/exams/${encodeURIComponent(examId)}/mark-audited`,
    {
      method: 'POST',
    },
  );
}

export interface SystemServiceStatusDto {
  id: string;
  name: string;
  role: string;
  port: number;
  url: string;
  healthy: boolean;
  version: string | null;
  latencyMs: number;
  detail?: string | null;
  error?: string | null;
  lastLogLines: string[];
}

export interface SystemStatusDto {
  checkedAt: string;
  healthyCount: number;
  totalCount: number;
  logsDir: string;
  services: SystemServiceStatusDto[];
}

export async function fetchSystemStatus(): Promise<SystemStatusDto> {
  return fetchJson<SystemStatusDto>(`${SERVICE_URLS.api}/system/status`);
}

export interface SimulateLeakResult {
  examId: string;
  centreIndex: number;
  seatId: string | null;
  totalQuestions: number;
  includedQuestions: number;
  optionsApplied: {
    stripInvisible: boolean;
    retype: boolean;
    partialCount: number | null;
  };
  leakedText: string;
}

export async function simulateCentreLeak(
  centreIndex: number,
  examId: string,
  payload: {
    passphrase?: string;
    consoleToken?: string;
    seatId?: string;
    stripInvisible?: boolean;
    retype?: boolean;
    partialCount?: number;
  },
): Promise<SimulateLeakResult> {
  const centreUrl = SERVICE_URLS.centres[centreIndex];
  if (!centreUrl) throw new Error(`Unknown centre ${centreIndex}`);
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (payload.consoleToken) {
    headers.Authorization = `Bearer ${payload.consoleToken}`;
  }
  return fetchJson<SimulateLeakResult>(
    `${centreUrl}/console/exams/${encodeURIComponent(examId)}/simulate-leak`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        passphrase: payload.passphrase,
        seatId: payload.seatId,
        stripInvisible: payload.stripInvisible,
        retype: payload.retype,
        partialCount: payload.partialCount,
      }),
    },
  );
}
