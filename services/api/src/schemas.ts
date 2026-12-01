import { z, type ZodTypeAny } from 'zod';

const IsoDateSchema = z
  .union([z.date(), z.string()])
  .transform((val) => (val instanceof Date ? val.toISOString() : val));

const NullableIsoDateSchema = z
  .union([z.date(), z.string(), z.null()])
  .optional()
  .transform((val) => (val === undefined ? null : val instanceof Date ? val.toISOString() : val));

// ---------- Strict Input Allowlist Schemas (.strict() rejects any unallowlisted keys) ----------

export const SiweNonceInputSchema = z
  .object({
    address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    chainId: z.number().int().positive().default(31337),
  })
  .strict();

export const SiweVerifyInputSchema = z
  .object({
    message: z.string().min(20),
    signature: z.string().regex(/^0x[0-9a-fA-F]+$/),
    nonce: z.string().min(8),
  })
  .strict();

export const StaffLoginInputSchema = z
  .object({
    username: z.string().min(1),
    password: z.string().min(1),
    totpCode: z.string().regex(/^\d{6}$/),
  })
  .strict();

export const CandidateLoginInputSchema = z
  .object({
    examId: z.string().min(1),
    seatId: z.string().min(1),
    admitCode: z.string().min(1),
  })
  .strict();

export const CsvImportInputSchema = z
  .object({
    csv: z.string().min(1),
  })
  .strict();

export const AttendancePatchInputSchema = z
  .object({
    status: z.enum(['registered', 'present', 'absent']),
  })
  .strict();

export const SubmissionInputSchema = z
  .object({
    centreIndex: z.number().int().min(0),
    seatId: z.string().min(1),
    scoreEarned: z.number().min(0),
    scoreTotal: z.number().positive(),
    answeredCount: z.number().int().min(0),
  })
  .strict();

// ---------- Explicit Response Allowlist Schemas (strip any extra / secret fields) ----------

export const ErrorResponseSchema = z.object({
  error: z.string(),
});

export const HealthResponseSchema = z.object({
  ok: z.boolean(),
  service: z.literal('api'),
  version: z.string(),
  db: z.string(),
  redis: z.string(),
});

export const ServiceStatusEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.string(),
  port: z.number().int().positive(),
  url: z.string(),
  healthy: z.boolean(),
  version: z.string().nullable(),
  latencyMs: z.number().nonnegative(),
  detail: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
  lastLogLines: z.array(z.string()),
});

export const SystemStatusResponseSchema = z.object({
  checkedAt: z.string(),
  healthyCount: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
  logsDir: z.string(),
  services: z.array(ServiceStatusEntrySchema),
});

export const SiweNonceResponseSchema = z.object({
  nonce: z.string(),
  message: z.string(),
});

export const SiweVerifyResponseSchema = z.object({
  token: z.string(),
  role: z.string(),
  address: z.string(),
});

export const StaffLoginResponseSchema = z.object({
  token: z.string(),
  role: z.string(),
  username: z.string().nullable(),
});

export const CandidateLoginResponseSchema = z.object({
  token: z.string(),
  role: z.literal('candidate'),
  examId: z.string(),
  centreIndex: z.number().int().min(0),
  seatId: z.string(),
  candidateName: z.string(),
});

export const SessionMeResponseSchema = z.object({
  userId: z.string(),
  role: z.string(),
  subject: z.string(),
});

export const ExamRecordResponseSchema = z.object({
  examId: z.string(),
  title: z.string(),
  paperHash: z.string(),
  codewordMerkleRoot: z.string().nullable(),
  commitmentMerkleRoot: z.string().nullable(),
  variantMerkleRoot: z.string().nullable(),
  tracingReferenceHash: z.string().nullable(),
  sectionCount: z.number().int(),
  centreCount: z.number().int(),
  releaseWindowStart: z.number().int(),
  releaseWindowEnd: z.number().int(),
  startTime: z.number().int(),
  endTime: z.number().int(),
  state: z.string(),
  approvalCount: z.number().int(),
  abortVoteCount: z.number().int(),
  updatedAt: IsoDateSchema,
});

export const ExamsListResponseSchema = z.object({
  exams: z.array(ExamRecordResponseSchema),
});

export const ExamSingleResponseSchema = z.object({
  exam: ExamRecordResponseSchema,
});

export const CustodianRecordResponseSchema = z.object({
  address: z.string(),
  label: z.string(),
  x25519PublicKey: z.string(),
  stakeWei: z.string(),
  totalSlashedWei: z.string(),
  registeredTxHash: z.string().nullable(),
  updatedAt: IsoDateSchema,
});

export const CustodiansListResponseSchema = z.object({
  custodians: z.array(CustodianRecordResponseSchema),
});

export const CentreRecordResponseSchema = z.object({
  centreIndex: z.number().int(),
  code: z.string(),
  name: z.string(),
  city: z.string(),
  accountAddress: z.string(),
  x25519PublicKey: z.string(),
  registeredTxHash: z.string().nullable(),
  updatedAt: IsoDateSchema,
});

export const CentresListResponseSchema = z.object({
  centres: z.array(CentreRecordResponseSchema),
});

export const ChainEventResponseSchema = z.object({
  id: z.string(),
  txHash: z.string(),
  logIndex: z.number().int(),
  blockNumber: z.number().int(),
  contractName: z.string(),
  eventName: z.string(),
  argsJson: z.string(),
  createdAt: IsoDateSchema,
});

export const EventsListResponseSchema = z.object({
  events: z.array(ChainEventResponseSchema),
});

export const DeliveryRecordResponseSchema = z.object({
  id: z.string(),
  examId: z.string(),
  custodianAddress: z.string(),
  centreIndex: z.number().int(),
  deliveryHash: z.string(),
  txHash: z.string(),
  createdAt: IsoDateSchema,
});

export const DeliveriesListResponseSchema = z.object({
  deliveries: z.array(DeliveryRecordResponseSchema),
});

export const PublicStatusExamSchema = z.object({
  examId: z.string(),
  title: z.string(),
  state: z.string(),
  approvalCount: z.number().int(),
  abortVoteCount: z.number().int(),
  releaseWindowStart: z.number().int(),
  releaseWindowEnd: z.number().int(),
  startTime: z.number().int(),
  endTime: z.number().int(),
  sectionCount: z.number().int(),
  centreCount: z.number().int(),
  paperHash: z.string(),
  codewordMerkleRoot: z.string().nullable(),
});

export const PublicStatusResponseSchema = z.object({
  exams: z.array(PublicStatusExamSchema),
});

export const CandidateSeatPublicSchema = z.object({
  id: z.string(),
  examId: z.string(),
  centreIndex: z.number().int(),
  seatId: z.string(),
  candidateName: z.string(),
  email: z.string().nullable(),
  allocated: z.boolean(),
  conflictReason: z.string().nullable(),
  attendanceStatus: z.string(),
  attendanceMarkedAt: NullableIsoDateSchema,
  printedAt: NullableIsoDateSchema,
});

export const SeatsListResponseSchema = z.object({
  seats: z.array(CandidateSeatPublicSchema),
  total: z.number().int(),
  page: z.number().int(),
  totalPages: z.number().int(),
  conflictCount: z.number().int(),
  presentCount: z.number().int(),
  printedCount: z.number().int(),
});

export const CsvImportResponseSchema = z.object({
  importedCount: z.number().int(),
  conflictCount: z.number().int(),
  errorCount: z.number().int(),
  errors: z.array(
    z.object({
      rowNumber: z.number().int(),
      seatId: z.string(),
      field: z.string(),
      reason: z.string(),
    }),
  ),
  generatedAdmitCodes: z.array(
    z.object({
      seatId: z.string(),
      admitCode: z.string(),
      centreIndex: z.number().int(),
    }),
  ),
});

export const AttendanceResponseSchema = z.object({
  seat: z.object({
    id: z.string(),
    examId: z.string(),
    centreIndex: z.number().int(),
    seatId: z.string(),
    candidateName: z.string(),
    attendanceStatus: z.string(),
    attendanceMarkedAt: NullableIsoDateSchema,
    printedAt: NullableIsoDateSchema,
    conflictReason: z.string().nullable(),
  }),
});

export const PrintedResponseSchema = z.object({
  seat: z.object({
    id: z.string(),
    examId: z.string(),
    seatId: z.string(),
    printedAt: NullableIsoDateSchema,
  }),
});

export const AdmitCardJsonResponseSchema = z.object({
  examId: z.string(),
  seatId: z.string(),
  candidateName: z.string(),
  centreCode: z.string(),
  centreName: z.string(),
  signedToken: z.string(),
  qrPayload: z.string(),
  qrDataUrl: z.string(),
});

export const SubmissionSummarySchema = z.object({
  id: z.string(),
  examId: z.string(),
  centreIndex: z.number().int(),
  seatId: z.string(),
  scoreEarned: z.number(),
  scoreTotal: z.number(),
  answeredCount: z.number().int(),
  submittedAt: IsoDateSchema,
});

export const SubmissionSingleResponseSchema = z.object({
  submission: SubmissionSummarySchema,
});

export const SubmissionsListResponseSchema = z.object({
  submissions: z.array(SubmissionSummarySchema),
});

export const AuditBatchSchema = z.object({
  id: z.string(),
  examId: z.string(),
  logType: z.number().int(),
  batchIndex: z.number().int(),
  batchMerkleRoot: z.string(),
  newAccumulator: z.string(),
  itemCount: z.number().int(),
  blockTimestamp: z.number().int(),
  loggerAddress: z.string(),
  txHash: z.string(),
  createdAt: IsoDateSchema,
});

export const AuditExamResponseSchema = z.object({
  batches: z.array(AuditBatchSchema),
  events: z.array(ChainEventResponseSchema),
});

export const AuditChainStatusSchema = z.object({
  logType: z.number().int(),
  label: z.string(),
  batchesCount: z.number().int(),
  computedAccumulator: z.string(),
  onChainAccumulator: z.string().nullable(),
  validChain: z.boolean(),
  matchesOnChain: z.boolean().nullable(),
  brokenAtBatchIndex: z.number().int().optional(),
});

export const AuditVerifyResponseSchema = z.object({
  examId: z.string(),
  verified: z.boolean(),
  chains: z.array(AuditChainStatusSchema),
  batches: z.array(AuditBatchSchema),
});

export function allowlistResponse<TSchema extends ZodTypeAny>(
  schema: TSchema,
  payload: unknown,
): z.infer<TSchema> {
  return schema.parse(payload);
}
