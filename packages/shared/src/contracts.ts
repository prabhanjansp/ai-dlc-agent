import * as z from 'zod';
import {
  AI_REVIEW_VERDICTS,
  APPROVAL_DECISIONS,
  APPROVAL_SOURCES,
  CI_CHECKS_STATUSES,
  LLM_PROVIDER_NAMES,
  TICKET_TYPES
} from './enums.js';

const ModelSpecRegex = /^(openai|anthropic|google|groq):[a-zA-Z0-9._/-]+$/;

export const EnvConfigSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DASHBOARD_ORIGIN: z.url().default('http://localhost:5173'),
  SESSION_SECRET: z
    .string()
    .min(32, 'SESSION_SECRET must be at least 32 characters'),
  DATABASE_URL: z
    .string()
    .regex(/^postgres(?:ql)?:\/\/.+/, 'DATABASE_URL must be a PostgreSQL URL'),
  REDIS_URL: z
    .string()
    .regex(/^rediss?:\/\/.+/, 'REDIS_URL must be a Redis URL'),

  JIRA_BASE_URL: z.url().optional(),
  JIRA_USER_EMAIL: z.email().optional(),
  JIRA_API_TOKEN: z.string().optional(),
  JIRA_WEBHOOK_SECRET: z.string().optional(),

  GITHUB_APP_ID: z.coerce.number().int().positive().optional(),
  GITHUB_APP_BOT_USER_ID: z.coerce.number().int().positive().optional(),
  GITHUB_APP_PRIVATE_KEY_BASE64: z.string().optional(),
  GITHUB_WEBHOOK_SECRET: z.string().optional(),

  DEFAULT_FAST_MODEL: z
    .string()
    .regex(ModelSpecRegex, 'Expected provider:model format')
    .default('openai:gpt-4.1-mini'),
  DEFAULT_REASONING_MODEL: z
    .string()
    .regex(ModelSpecRegex, 'Expected provider:model format')
    .default('anthropic:claude-sonnet-4-20250514'),
  DEFAULT_REVIEWER_MODEL: z
    .string()
    .regex(ModelSpecRegex, 'Expected provider:model format')
    .default('google:gemini-2.5-pro'),
  OPENAI_API_KEY: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  GROQ_API_KEY: z.string().optional(),

  MAX_EXECUTION_BUDGET_USD: z.coerce.number().positive().max(100).default(2.5),
  MAX_EXECUTION_TOTAL_TOKENS: z.coerce
    .number()
    .int()
    .positive()
    .default(400_000),
  MAX_REPAIR_ATTEMPTS: z.coerce.number().int().min(0).max(10).default(3),
  MAX_REVIEW_CYCLES: z.coerce.number().int().min(1).max(20).default(5),
  REQUIRE_SECONDARY_DASHBOARD_CONFIRM: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  SANDBOX_IMAGE: z.string().min(1).default('ai-dlc-sandbox:local'),
  SANDBOX_CPU_CORES: z.coerce.number().min(0.5).max(16).default(2),
  SANDBOX_MEMORY_MB: z.coerce.number().int().min(512).max(32768).default(4096),
  SANDBOX_PIDS_LIMIT: z.coerce.number().int().min(32).max(2048).default(256),
  SANDBOX_COMMAND_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(5000)
    .max(1_800_000)
    .default(300_000),

  OTEL_SERVICE_NAME: z.string().min(1).default('ai-dlc-agent'),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
  LANGFUSE_BASE_URL: z.url().optional(),
  LANGFUSE_PUBLIC_KEY: z.string().optional(),
  LANGFUSE_SECRET_KEY: z.string().optional()
});

export type EnvConfig = z.infer<typeof EnvConfigSchema>;

export interface EnvValidationIssue {
  readonly path: string;
  readonly message: string;
}

export type EnvParseResult =
  | { readonly success: true; readonly data: EnvConfig }
  | { readonly success: false; readonly issues: ReadonlyArray<EnvValidationIssue> };

export function parseEnvConfig(
  rawEnv: Record<string, string | undefined>
): EnvParseResult {
  const normalized: Record<string, string | undefined> = {};
  for (const [key, val] of Object.entries(rawEnv)) {
    normalized[key] = val === '' ? undefined : val;
  }

  const parsed = EnvConfigSchema.safeParse(normalized);
  if (parsed.success) {
    return { success: true, data: parsed.data };
  }

  return {
    success: false,
    issues: parsed.error.issues.map((issue) => ({
      path: issue.path.join('.') || '<root>',
      message: issue.message
    }))
  };
}

export const AcceptanceCriterionSchema = z.object({
  id: z.string().regex(/^AC-\d{2,}$/, 'Acceptance criterion ID must match AC-01 format'),
  statement: z.string().min(5),
  priority: z.enum(['MUST', 'SHOULD']).default('MUST')
});
export type AcceptanceCriterion = z.infer<typeof AcceptanceCriterionSchema>;

export const RequirementContractSchema = z.object({
  jiraKey: z.string().regex(/^[A-Z][A-Z0-9_]*-\d+$/),
  ticketType: z.enum(TICKET_TYPES),
  classificationConfidence: z.number().min(0).max(1),
  isComplete: z.boolean(),
  summary: z.string().min(5),
  criteria: z.array(AcceptanceCriterionSchema),
  clarificationQuestions: z.array(z.string()),
  uatExpectations: z.array(z.string()).default([])
});
export type RequirementContract = z.infer<typeof RequirementContractSchema>;

export const PlannedFileChangeSchema = z.object({
  path: z.string().min(1),
  operation: z.enum(['CREATE', 'MODIFY', 'DELETE']),
  rationale: z.string().min(3)
});

export const PlannedTaskSchema = z.object({
  orderIndex: z.number().int().nonnegative(),
  title: z.string().min(3),
  description: z.string().min(5),
  linkedAcIds: z.array(z.string().regex(/^AC-\d{2,}$/)).min(1),
  targetFiles: z.array(PlannedFileChangeSchema).min(1),
  verificationTests: z.array(z.string().min(1)).min(1)
});

export const ImplementationPlanSchema = z.object({
  jiraKey: z.string().regex(/^[A-Z][A-Z0-9_]*-\d+$/),
  architecturalSummary: z.string().min(10),
  tasks: z.array(PlannedTaskSchema).min(1),
  requiresNewDependencies: z.boolean().default(false),
  proposedDependencies: z.array(z.string()).default([]),
  risksAndMitigations: z.array(z.string()).default([])
});
export type ImplementationPlan = z.infer<typeof ImplementationPlanSchema>;

export const CoveragePolicyConfigSchema = z.object({
  lineTargetPct: z.number().min(0).max(100).default(90),
  branchTargetPct: z.number().min(0).max(100).default(85),
  functionTargetPct: z.number().min(0).max(100).default(90),
  criticalLogicTargetPct: z.number().min(0).max(100).default(95),
  criticalPathGlobs: z
    .array(z.string())
    .default(['**/auth/**', '**/policy/**', '**/billing/**', '**/security/**']),
  enforceOnChangedCode: z.boolean().default(true),
  preventOverallSuiteRegression: z.boolean().default(true),
  minimumOverallLineFloorPct: z.number().min(0).max(100).optional()
});
export type CoveragePolicyConfig = z.infer<typeof CoveragePolicyConfigSchema>;

export const CoverageMetricsSchema = z.object({
  changedLinePct: z.number().min(0).max(100),
  changedBranchPct: z.number().min(0).max(100),
  changedFunctionPct: z.number().min(0).max(100),
  criticalChangedLinePct: z.number().min(0).max(100).nullable(),
  preChangeOverallLinePct: z.number().min(0).max(100).nullable(),
  postChangeOverallLinePct: z.number().min(0).max(100)
});
export type CoverageMetrics = z.infer<typeof CoverageMetricsSchema>;

export const QualityReportSummarySchema = z.object({
  commitSha: z.string().regex(/^[0-9a-f]{40}$/),
  lintPassed: z.boolean(),
  typecheckPassed: z.boolean(),
  buildPassed: z.boolean(),
  testsPassed: z.boolean(),
  coveragePolicyPassed: z.boolean(),
  sastPassed: z.boolean(),
  dependencyAuditPassed: z.boolean(),
  secretScanPassed: z.boolean(),
  traceabilityComplete: z.boolean(),
  aiReviewVerdict: z.enum(AI_REVIEW_VERDICTS),
  overallGatePassed: z.boolean()
});
export type QualityReportSummary = z.infer<typeof QualityReportSummarySchema>;

export const GitHubReviewRecordSchema = z.object({
  reviewId: z.number().int().positive(),
  reviewerNumericId: z.number().int().positive(),
  reviewerLogin: z.string().min(1),
  reviewerType: z.enum(['User', 'Bot']),
  decision: z.enum(APPROVAL_DECISIONS),
  source: z.enum(APPROVAL_SOURCES).default('GITHUB_PR_REVIEW'),
  commitSha: z.string().regex(/^[0-9a-f]{40}$/),
  submittedAtIso: z.iso.datetime()
});
export type GitHubReviewRecord = z.infer<typeof GitHubReviewRecordSchema>;

export const MergeEligibilityInputSchema = z.object({
  prNumber: z.number().int().positive(),
  livePrHeadSha: z.string().regex(/^[0-9a-f]{40}$/),
  executionHeadSha: z.string().regex(/^[0-9a-f]{40}$/),
  githubAppBotUserId: z.number().int().positive(),
  authorizedReviewerGithubIds: z.array(z.number().int().positive()).optional(),
  reviews: z.array(GitHubReviewRecordSchema),
  ciChecksStatus: z.enum(CI_CHECKS_STATUSES),
  branchProtectionMergeable: z.boolean(),
  qualityReport: QualityReportSummarySchema.nullable(),
  requireSecondaryDashboardConfirm: z.boolean().default(false),
  secondaryDashboardConfirmedSha: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .nullable()
    .default(null)
});
export type MergeEligibilityInput = z.infer<typeof MergeEligibilityInputSchema>;

export const LlmProviderSpecSchema = z.object({
  provider: z.enum(LLM_PROVIDER_NAMES),
  modelId: z.string().min(1)
});
export type LlmProviderSpec = z.infer<typeof LlmProviderSpecSchema>;

export function parseModelSpec(spec: string): LlmProviderSpec {
  const separatorIdx = spec.indexOf(':');
  if (separatorIdx <= 0 || separatorIdx === spec.length - 1) {
    throw new Error(
      `Invalid model specification '${spec}'. Expected '<provider>:<modelId>' (e.g. 'openai:gpt-4.1-mini').`
    );
  }
  const provider = spec.slice(0, separatorIdx);
  const modelId = spec.slice(separatorIdx + 1);
  return LlmProviderSpecSchema.parse({ provider, modelId });
}
