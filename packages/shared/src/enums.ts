export const WORKFLOW_STATES = [
  'RECEIVED',
  'CLASSIFYING',
  'VALIDATING',
  'BLOCKED_CLARIFICATION',
  'ANALYZING',
  'PLANNING',
  'BRANCH_CREATED',
  'DEVELOPING',
  'TESTING',
  'QUALITY_CHECK',
  'SECURITY_REVIEW',
  'AI_REVIEW',
  'PR_CREATED',
  'AWAITING_HUMAN_REVIEW',
  'CHANGES_REQUESTED',
  'APPROVED_FOR_MERGE',
  'MERGING',
  'POST_MERGE_VERIFY',
  'DOCUMENTING',
  'COMPLETED',
  'FAILED',
  'CANCELLED'
] as const;

export type WorkflowState = (typeof WORKFLOW_STATES)[number];

export const TERMINAL_WORKFLOW_STATES: ReadonlySet<WorkflowState> = new Set<WorkflowState>([
  'COMPLETED',
  'FAILED',
  'CANCELLED'
]);

export const INTERRUPT_WORKFLOW_STATES: ReadonlySet<WorkflowState> = new Set<WorkflowState>([
  'BLOCKED_CLARIFICATION',
  'AWAITING_HUMAN_REVIEW'
]);

export const AGENT_ROLES = [
  'ORCHESTRATOR',
  'JIRA',
  'REQUIREMENT_ANALYSIS',
  'REPO_ANALYSIS',
  'ARCHITECTURE',
  'DEVELOPMENT',
  'TESTING',
  'SECURITY_QA',
  'CODE_REVIEW',
  'PR_MANAGEMENT',
  'DOCUMENTATION'
] as const;

export type AgentRole = (typeof AGENT_ROLES)[number];

export const TICKET_TYPES = [
  'UNCLASSIFIED',
  'TASK',
  'BUG',
  'FEATURE',
  'CHORE',
  'UNSUPPORTED'
] as const;

export type TicketType = (typeof TICKET_TYPES)[number];

export const SUPPORTED_TICKET_TYPES: ReadonlySet<TicketType> = new Set<TicketType>([
  'TASK',
  'BUG',
  'FEATURE',
  'CHORE'
]);

export const USER_ROLES = ['ADMIN', 'APPROVER', 'OPERATOR', 'VIEWER'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const TRIGGER_SOURCES = [
  'JIRA_WEBHOOK',
  'MANUAL_OPERATOR',
  'POLL_RECONCILE'
] as const;
export type TriggerSource = (typeof TRIGGER_SOURCES)[number];

export const ACTOR_TYPES = [
  'ORCHESTRATOR',
  'AGENT',
  'HUMAN',
  'WEBHOOK',
  'POLICY_ENGINE',
  'SYSTEM_WATCHDOG'
] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

export const POLICY_DECISIONS = ['ALLOWED', 'DENIED'] as const;
export type PolicyDecision = (typeof POLICY_DECISIONS)[number];

export const APPROVAL_SOURCES = [
  'GITHUB_PR_REVIEW',
  'DASHBOARD_CONFIRMATION'
] as const;
export type ApprovalSource = (typeof APPROVAL_SOURCES)[number];

export const APPROVAL_DECISIONS = [
  'APPROVED',
  'CHANGES_REQUESTED',
  'DISMISSED'
] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

export const AI_REVIEW_VERDICTS = [
  'PENDING',
  'PASS',
  'PASS_WITH_ADVISORIES',
  'BLOCK'
] as const;
export type AiReviewVerdict = (typeof AI_REVIEW_VERDICTS)[number];

export const ARTIFACT_TYPES = [
  'REQUIREMENT_CONTRACT',
  'REPO_CONTEXT_MAP',
  'IMPLEMENTATION_PLAN',
  'GIT_DIFF_PATCH',
  'TEST_JUNIT_XML',
  'COVERAGE_LCOV_SUMMARY',
  'SEMGREP_SARIF',
  'AI_REVIEW_REPORT',
  'PR_EVIDENCE_MARKDOWN',
  'RELEASE_DOCUMENTATION'
] as const;
export type ArtifactType = (typeof ARTIFACT_TYPES)[number];

export const TEST_SUITE_TYPES = [
  'UNIT',
  'INTEGRATION',
  'E2E_PLAYWRIGHT'
] as const;
export type TestSuiteType = (typeof TEST_SUITE_TYPES)[number];

export const PACKAGE_MANAGERS = ['PNPM', 'NPM', 'YARN'] as const;
export type PackageManager = (typeof PACKAGE_MANAGERS)[number];

export const CI_CHECKS_STATUSES = ['PENDING', 'SUCCESS', 'FAILURE'] as const;
export type CiChecksStatus = (typeof CI_CHECKS_STATUSES)[number];

export const GITHUB_PR_STATES = ['OPEN', 'MERGED', 'CLOSED'] as const;
export type GitHubPrState = (typeof GITHUB_PR_STATES)[number];

export const LLM_PROVIDER_NAMES = ['openai', 'anthropic', 'google', 'groq'] as const;
export type LlmProviderName = (typeof LLM_PROVIDER_NAMES)[number];

export const MODEL_TIERS = [
  'fast-structured',
  'deep-reasoning',
  'independent-critic'
] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];
