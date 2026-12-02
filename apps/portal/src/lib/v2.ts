import { Wallet, type TypedDataDomain, type TypedDataField } from 'ethers';
import { SERVICE_URLS } from './config.js';

/**
 * Portal client for PaperGuard v2 (double lock, opening committee, leak bounty).
 * Every signature made here happens in the user's own browser with their own key file.
 */

export const BEACON_URL =
  ((import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {})
    .VITE_BEACON_URL ?? 'http://127.0.0.1:4005';

export async function v2Fetch<T>(
  url: string,
  init?: { method?: string; body?: unknown; token?: string },
): Promise<T> {
  const headers: Record<string, string> = {};
  if (init?.body !== undefined) headers['content-type'] = 'application/json';
  if (init?.token) headers.authorization = `Bearer ${init.token}`;
  const res = await fetch(url, {
    method: init?.method ?? 'GET',
    headers,
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

// ───────────── key ceremony ─────────────

export interface DkgStatus {
  epoch: string;
  index: number;
  opened: boolean;
  finalized: boolean;
  qualifiedCount: number;
  posted: boolean;
  acknowledged: boolean;
  dealtLocally: boolean;
  shareSealed: boolean;
}

export const custodianUrl = (n: number) => SERVICE_URLS.custodians[n - 1]!;
export const centreUrl = (i: number) => SERVICE_URLS.centres[i]!;

export const unlockCustodian = (n: number, passphrase: string) =>
  v2Fetch<{ token: string }>(`${custodianUrl(n)}/console/unlock`, {
    method: 'POST',
    body: { passphrase },
  });
export const dkgStatus = (n: number, epoch: string) =>
  v2Fetch<DkgStatus>(`${custodianUrl(n)}/v2/dkg/${epoch}/status`);
export const dkgAction = (
  n: number,
  epoch: string,
  action: 'deal' | 'verify' | 'answer' | 'complete',
  token: string,
) =>
  v2Fetch<Record<string, unknown>>(`${custodianUrl(n)}/v2/dkg/${epoch}/${action}`, {
    method: 'POST',
    body: {},
    token,
  });
export const openCeremony = () =>
  v2Fetch<{ epoch: string; txHash: string }>(`${SERVICE_URLS.board}/v2/dkg/open`, {
    method: 'POST',
    body: { dealingPeriod: 3600, complaintPeriod: 3600, answerPeriod: 3600 },
  });
export const finalizeCeremony = (epoch: string) =>
  v2Fetch<{ epoch: string; txHash: string; groupPublicKey: string }>(
    `${SERVICE_URLS.board}/v2/dkg/${epoch}/finalize`,
    { method: 'POST', body: {} },
  );
export const approveCommittee = (centre: number) =>
  v2Fetch<{ txHash: string }>(`${SERVICE_URLS.board}/v2/committees/${centre}/approve`, {
    method: 'POST',
    body: {},
  });

// ───────────── centre opening ─────────────

export type CommitteeRole =
  'board_observer' | 'centre_superintendent' | 'deputy_superintendent' | 'senior_invigilator';

export interface CommitteeKeyFile {
  version: 1;
  memberIndex: number;
  role: CommitteeRole;
  name: string;
  signerAddress: string;
  keystore: Record<string, unknown>;
}

export interface CommitteeStatus {
  centreIndex: number;
  local: {
    centrePublicKey: string;
    members: Array<{
      memberIndex: number;
      role: CommitteeRole;
      name: string;
      signerAddress: string;
    }>;
  } | null;
  onChain: {
    active: boolean;
    version: number;
    centrePublicKey: string;
    members: string[];
    observerSlot: number;
  } | null;
  pendingApproval: boolean;
  matchesChain: boolean;
}

export interface VaultStatus {
  examId: string;
  centreIndex: number;
  synced: boolean;
  syncedAt: string | null;
  officials: {
    received: number;
    required: number;
    custodians: Array<{
      custodianIndex: number;
      custodian: string;
      deliveryHash: string;
      verifiedOnChain: boolean;
    }>;
  };
  timeLock: {
    round: number;
    releaseTime: number;
    chainNow: number | null;
    timeKeyAccepted: boolean;
    acceptedAt: string | null;
  } | null;
  committee: {
    formed: boolean;
    active: boolean;
    matchesChain: boolean;
    members: Array<{ memberIndex: number; role: CommitteeRole; name: string }>;
  };
  opened: boolean;
  inRam: number;
  opening: {
    openedAt: number;
    openedBy: number[];
    recordedTxHash: string | null;
    submitError: string | null;
  } | null;
  disputes: Array<{ custodian: string; submittedTxHash: string | null; error: string | null }>;
}

export const unlockCentreConsole = (centre: number, passphrase: string) =>
  v2Fetch<{ token: string }>(`${centreUrl(centre)}/console/unlock`, {
    method: 'POST',
    body: { passphrase },
  });
export const committeeStatus = (centre: number) =>
  v2Fetch<CommitteeStatus>(`${centreUrl(centre)}/v2/committee`);
export const formCommittee = (
  centre: number,
  token: string,
  members: Array<{ role: CommitteeRole; name: string; pin: string }>,
) =>
  v2Fetch<{ keyFiles: CommitteeKeyFile[]; proposeTxHash: string }>(
    `${centreUrl(centre)}/v2/committee/form`,
    {
      method: 'POST',
      body: { members },
      token,
    },
  );
export const vaultStatus = (centre: number, examId: string) =>
  v2Fetch<VaultStatus>(`${centreUrl(centre)}/v2/exams/${examId}/vault`);
export const syncExam = (centre: number, examId: string, token: string) =>
  v2Fetch<VaultStatus>(`${centreUrl(centre)}/v2/exams/${examId}/sync`, {
    method: 'POST',
    body: {},
    token,
  });
export const submitTimeKey = (centre: number, examId: string, token: string, signature?: string) =>
  v2Fetch<VaultStatus>(`${centreUrl(centre)}/v2/exams/${examId}/time-key`, {
    method: 'POST',
    body: signature ? { signature } : { fetchFromBeacon: true },
    token,
  });
export const openPaper = (
  centre: number,
  examId: string,
  token: string,
  members: Array<{ keyFile: CommitteeKeyFile; pin: string }>,
) =>
  v2Fetch<VaultStatus & { openedBy: number[]; rejectedPieces: number }>(
    `${centreUrl(centre)}/v2/exams/${examId}/open`,
    { method: 'POST', body: { members }, token },
  );
export const submitOpening = (centre: number, examId: string, token: string) =>
  v2Fetch<Record<string, unknown>>(`${centreUrl(centre)}/v2/exams/${examId}/submit-opening`, {
    method: 'POST',
    body: {},
    token,
  });

export const fetchBeaconInfo = () =>
  v2Fetch<{
    beaconId: string;
    mode: string;
    currentRound: number;
    clockNow: number;
    period: number;
    nextRoundAt: number;
  }>(`${BEACON_URL}/info`);
export const fetchBeaconRound = (round: number) =>
  v2Fetch<{ round: number; signature: string }>(`${BEACON_URL}/public/${round}`);

// ───────────── leak bounty ─────────────

export interface BountySummary {
  leakBounty: string;
  chainId: number;
  evidencePublicKey: string | null;
  bountyPoolWei: string;
  treasuryBalanceWei: string;
  params: {
    centreBondWei: string;
    slashDuringExamWei: string;
    rewardPreReleaseWei: string;
    rewardPreStartWei: string;
    rewardDuringExamWei: string;
    challengeBondWei: string;
    challengeWindowSeconds: number;
  };
  centres: Array<{ centreIndex: number; bondWei: string; bonded: boolean; pendingReports: number }>;
  alerts: Array<{
    kind: 'BreachAlert' | 'AbortRecommended';
    examId: string;
    centreIndex: number;
    reportId: string;
  }>;
}

export interface ReportView {
  reportId: string;
  examId: string;
  committedAt: number;
  state: string;
  phase: string;
  reporter: string;
  centreIndex: number | null;
  seatHash: string | null;
  scoreMilli: number;
  challengeDeadline: number;
  challengeUpheld: boolean;
  rewardWei: string;
  rewardClaimed: boolean;
}

export interface TraceDraft {
  reportId: string;
  examId: string;
  topSuspect: { centreIndex: number; centreId: string; score: number; flagged: boolean } | null;
  ranked: Array<{ centreIndex: number; centreId: string; score: number; flagged: boolean }>;
  attribution: 'seat' | 'centre';
  accusedSeatId: string | null;
  claim: {
    reportId: string;
    centreIndex: number;
    seatHash: string;
    codewordDigest: string;
    scoreMilli: number;
  } | null;
  typedData: {
    domain: TypedDataDomain;
    types: Record<string, TypedDataField[]>;
    message: Record<string, unknown>;
  } | null;
  rejectTypedData: { domain: TypedDataDomain; types: Record<string, TypedDataField[]> };
}

export const bountySummary = () => v2Fetch<BountySummary>(`${SERVICE_URLS.api}/v2/leaks/summary`);
export const bountyReports = () =>
  v2Fetch<{ reports: ReportView[] }>(`${SERVICE_URLS.api}/v2/leaks/reports`);
export const bountyReport = (id: string) =>
  v2Fetch<ReportView>(`${SERVICE_URLS.api}/v2/leaks/reports/${id}`);
export const commitLeak = (examId: string, commitment: string) =>
  v2Fetch<{ reportId: string; txHash: string; committedAt: number }>(
    `${SERVICE_URLS.api}/v2/leaks/commit`,
    {
      method: 'POST',
      body: { examId, commitment },
    },
  );
export const uploadEvidence = (examId: string, envelope: Record<string, string>) =>
  v2Fetch<{ evidenceHash: string }>(`${SERVICE_URLS.api}/v2/leaks/evidence`, {
    method: 'POST',
    body: { examId, envelope },
  });
export const revealLeak = (body: {
  reportId: string;
  leakDigest: string;
  salt: string;
  reporter: string;
  evidenceHash: string;
  signature: string;
}) => v2Fetch<{ txHash: string }>(`${SERVICE_URLS.api}/v2/leaks/reveal`, { method: 'POST', body });
export const claimReward = (body: { reportId: string; payTo: string; signature: string }) =>
  v2Fetch<{ txHash: string }>(`${SERVICE_URLS.api}/v2/leaks/claim`, { method: 'POST', body });
export const finalizeReport = (id: string) =>
  v2Fetch<{ txHash: string }>(`${SERVICE_URLS.api}/v2/leaks/reports/${id}/finalize`, {
    method: 'POST',
  });
export const submitRuling = (id: string, upheld: boolean, signatures: string[]) =>
  v2Fetch<{ txHash: string }>(`${SERVICE_URLS.api}/v2/leaks/reports/${id}/ruling`, {
    method: 'POST',
    body: { upheld, signatures },
  });
export const evidenceKey = () =>
  v2Fetch<{ evidencePublicKey: string }>(`${SERVICE_URLS.forensics}/v2/evidence-key`);
export const traceReport = (id: string) =>
  v2Fetch<TraceDraft>(`${SERVICE_URLS.forensics}/v2/reports/${id}/trace`, {
    method: 'POST',
    body: {},
  });
export const traceDraft = (id: string) =>
  v2Fetch<TraceDraft>(`${SERVICE_URLS.forensics}/v2/reports/${id}/draft`);
export const submitAttestation = (id: string, signatures: string[]) =>
  v2Fetch<{ txHash: string }>(`${SERVICE_URLS.forensics}/v2/reports/${id}/attest`, {
    method: 'POST',
    body: { signatures },
  });
export const submitRejection = (id: string, fake: boolean, signatures: string[]) =>
  v2Fetch<{ txHash: string }>(`${SERVICE_URLS.forensics}/v2/reports/${id}/reject`, {
    method: 'POST',
    body: { fake, signatures },
  });

/** Unlocks an encrypted Ethereum key file in the browser and signs EIP-712 typed data. */
export async function signWithKeyFile(
  keyFileJson: string,
  password: string,
  domain: TypedDataDomain,
  types: Record<string, TypedDataField[]>,
  message: Record<string, unknown>,
): Promise<{ address: string; signature: string }> {
  const wallet = await Wallet.fromEncryptedJson(keyFileJson, password);
  const signature = await wallet.signTypedData(domain, types, message);
  return { address: wallet.address, signature };
}

export function downloadJson(filename: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export const ROLE_LABEL: Record<CommitteeRole, string> = {
  board_observer: 'Board Observer',
  centre_superintendent: 'Centre Superintendent',
  deputy_superintendent: 'Deputy Superintendent',
  senior_invigilator: 'Senior Invigilator',
};
