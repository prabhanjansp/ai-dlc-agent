import {
  type AiReviewVerdict,
  SUPPORTED_TICKET_TYPES,
  type TicketType,
  TransitionDeniedError,
  type WorkflowState
} from '@ai-dlc/shared';

export const POLICY_RULE_VERSION = '1.0.0';

export interface TransitionGuardContext {
  readonly ticketType?: TicketType;
  readonly classificationConfidence?: number;
  readonly minClassificationConfidence?: number;
  readonly requirementsComplete?: boolean;
  readonly criteriaCount?: number;
  readonly clarificationQuestionsCount?: number;
  readonly hasHumanClarificationReply?: boolean;
  readonly planCoversAllCriteria?: boolean;
  readonly planTouchesProtectedPaths?: boolean;
  readonly hasAllowedCodeDiff?: boolean;
  readonly testsPassed?: boolean;
  readonly qualityGatePassed?: boolean;
  readonly securityGatePassed?: boolean;
  readonly realSecretDetectedInDiff?: boolean;
  readonly aiReviewVerdict?: AiReviewVerdict;
  readonly overallGatePassed?: boolean;
  readonly draftPrCreated?: boolean;
  readonly mergeAuthorizedByPolicy?: boolean;
  readonly mergeSucceeded?: boolean;
  readonly mergeShaConflict?: boolean;
  readonly postMergeVerified?: boolean;
  readonly documentationAndJiraClosed?: boolean;
  readonly repairAttemptCount?: number;
  readonly maxRepairAttempts?: number;
  readonly reviewCycleCount?: number;
  readonly maxReviewCycles?: number;
  readonly isOperatorRetry?: boolean;
}

export interface TransitionEvaluationResult {
  readonly allowed: boolean;
  readonly policyRuleVersion: string;
  readonly reason: string;
}

const ALLOWED_STATIC_EDGES: Readonly<
  Record<WorkflowState, ReadonlySet<WorkflowState>>
> = {
  RECEIVED: new Set(['CLASSIFYING', 'FAILED', 'CANCELLED']),
  CLASSIFYING: new Set(['VALIDATING', 'FAILED', 'CANCELLED']),
  VALIDATING: new Set([
    'ANALYZING',
    'BLOCKED_CLARIFICATION',
    'FAILED',
    'CANCELLED'
  ]),
  BLOCKED_CLARIFICATION: new Set(['VALIDATING', 'FAILED', 'CANCELLED']),
  ANALYZING: new Set(['PLANNING', 'FAILED', 'CANCELLED']),
  PLANNING: new Set([
    'BRANCH_CREATED',
    'BLOCKED_CLARIFICATION',
    'FAILED',
    'CANCELLED'
  ]),
  BRANCH_CREATED: new Set(['DEVELOPING', 'FAILED', 'CANCELLED']),
  DEVELOPING: new Set(['TESTING', 'FAILED', 'CANCELLED']),
  TESTING: new Set(['QUALITY_CHECK', 'DEVELOPING', 'FAILED', 'CANCELLED']),
  QUALITY_CHECK: new Set([
    'SECURITY_REVIEW',
    'DEVELOPING',
    'FAILED',
    'CANCELLED'
  ]),
  SECURITY_REVIEW: new Set(['AI_REVIEW', 'DEVELOPING', 'FAILED', 'CANCELLED']),
  AI_REVIEW: new Set(['PR_CREATED', 'DEVELOPING', 'FAILED', 'CANCELLED']),
  PR_CREATED: new Set(['AWAITING_HUMAN_REVIEW', 'FAILED', 'CANCELLED']),
  AWAITING_HUMAN_REVIEW: new Set([
    'APPROVED_FOR_MERGE',
    'CHANGES_REQUESTED',
    'FAILED',
    'CANCELLED'
  ]),
  CHANGES_REQUESTED: new Set(['DEVELOPING', 'FAILED', 'CANCELLED']),
  APPROVED_FOR_MERGE: new Set([
    'MERGING',
    'AWAITING_HUMAN_REVIEW',
    'FAILED',
    'CANCELLED'
  ]),
  MERGING: new Set(['POST_MERGE_VERIFY', 'AWAITING_HUMAN_REVIEW', 'FAILED']),
  POST_MERGE_VERIFY: new Set(['DOCUMENTING', 'FAILED']),
  DOCUMENTING: new Set(['COMPLETED', 'FAILED']),
  COMPLETED: new Set(),
  FAILED: new Set([
    'CLASSIFYING',
    'VALIDATING',
    'ANALYZING',
    'PLANNING',
    'BRANCH_CREATED',
    'DEVELOPING',
    'TESTING',
    'QUALITY_CHECK',
    'SECURITY_REVIEW',
    'AI_REVIEW',
    'PR_CREATED',
    'POST_MERGE_VERIFY',
    'DOCUMENTING'
  ]),
  CANCELLED: new Set()
};

function deny(reason: string): TransitionEvaluationResult {
  return {
    allowed: false,
    policyRuleVersion: POLICY_RULE_VERSION,
    reason
  };
}

function allow(reason = 'Transition satisfies workflow state contract'): TransitionEvaluationResult {
  return {
    allowed: true,
    policyRuleVersion: POLICY_RULE_VERSION,
    reason
  };
}

export function validateStateTransition(
  fromState: WorkflowState | null,
  toState: WorkflowState,
  ctx: TransitionGuardContext = {}
): TransitionEvaluationResult {
  if (fromState === null) {
    return toState === 'RECEIVED'
      ? allow('Initial intake transitions into RECEIVED')
      : deny(`Initial state must be RECEIVED, received ${toState}`);
  }

  const permittedTargets = ALLOWED_STATIC_EDGES[fromState];
  if (!permittedTargets.has(toState)) {
    return deny(`No permitted state-machine edge from ${fromState} to ${toState}`);
  }

  // Operator-only recovery from FAILED
  if (fromState === 'FAILED') {
    return ctx.isOperatorRetry === true
      ? allow('Authorized operator checkpoint retry from FAILED')
      : deny('Resuming from FAILED requires explicit operator retry authorization');
  }

  // Terminal failure & cancellation edges from active states are always permitted for fail-safe halt
  if (toState === 'FAILED' || toState === 'CANCELLED') {
    return allow(`Fail-safe transition from ${fromState} to ${toState}`);
  }

  const maxRepairs = ctx.maxRepairAttempts ?? 3;
  const currentRepairs = ctx.repairAttemptCount ?? 0;
  const maxReviews = ctx.maxReviewCycles ?? 5;
  const currentReviews = ctx.reviewCycleCount ?? 0;

  // Contextual precondition checks for forward and cyclic transitions
  if (fromState === 'CLASSIFYING' && toState === 'VALIDATING') {
    if (!ctx.ticketType || !SUPPORTED_TICKET_TYPES.has(ctx.ticketType)) {
      return deny(
        `Ticket type '${ctx.ticketType ?? 'UNKNOWN'}' is not supported for automated implementation`
      );
    }
    const minConf = ctx.minClassificationConfidence ?? 0.7;
    if ((ctx.classificationConfidence ?? 0) < minConf) {
      return deny(
        `Classification confidence ${ctx.classificationConfidence ?? 0} is below threshold ${minConf}`
      );
    }
  }

  if (fromState === 'VALIDATING' && toState === 'ANALYZING') {
    if (!ctx.requirementsComplete || (ctx.criteriaCount ?? 0) < 1) {
      return deny(
        'Requirements must be marked complete with at least 1 extracted Acceptance Criterion'
      );
    }
  }

  if (fromState === 'VALIDATING' && toState === 'BLOCKED_CLARIFICATION') {
    if ((ctx.clarificationQuestionsCount ?? 0) < 1) {
      return deny(
        'Transition to BLOCKED_CLARIFICATION requires at least 1 clarification question'
      );
    }
  }

  if (fromState === 'BLOCKED_CLARIFICATION' && toState === 'VALIDATING') {
    if (!ctx.hasHumanClarificationReply) {
      return deny(
        'Resuming from BLOCKED_CLARIFICATION requires an inbound human clarification response'
      );
    }
  }

  if (fromState === 'PLANNING' && toState === 'BRANCH_CREATED') {
    if (!ctx.planCoversAllCriteria) {
      return deny('Implementation plan must cover 100% of extracted Acceptance Criteria');
    }
    if (ctx.planTouchesProtectedPaths) {
      return deny('Implementation plan targets protected repository paths');
    }
  }

  if (fromState === 'DEVELOPING' && toState === 'TESTING') {
    if (!ctx.hasAllowedCodeDiff) {
      return deny('DEVELOPING -> TESTING requires a non-empty allowed code diff');
    }
  }

  // Self-repair loop transitions back into DEVELOPING
  if (
    (fromState === 'TESTING' ||
      fromState === 'QUALITY_CHECK' ||
      fromState === 'SECURITY_REVIEW' ||
      fromState === 'AI_REVIEW') &&
    toState === 'DEVELOPING'
  ) {
    if (fromState === 'SECURITY_REVIEW' && ctx.realSecretDetectedInDiff) {
      return deny(
        'Real secret detected in diff: must fail closed immediately rather than entering repair loop'
      );
    }
    if (currentRepairs >= maxRepairs) {
      return deny(
        `Repair budget exhausted (${currentRepairs}/${maxRepairs}); must transition to FAILED`
      );
    }
    return allow(
      `Bounded self-repair iteration ${currentRepairs + 1}/${maxRepairs} from ${fromState}`
    );
  }

  if (fromState === 'TESTING' && toState === 'QUALITY_CHECK') {
    if (!ctx.testsPassed) {
      return deny('All sandbox test suites must pass before QUALITY_CHECK');
    }
  }

  if (fromState === 'QUALITY_CHECK' && toState === 'SECURITY_REVIEW') {
    if (!ctx.qualityGatePassed) {
      return deny(
        'Lint, typecheck, build, diff coverage, and traceability must pass before SECURITY_REVIEW'
      );
    }
  }

  if (fromState === 'SECURITY_REVIEW' && toState === 'AI_REVIEW') {
    if (!ctx.securityGatePassed || ctx.realSecretDetectedInDiff) {
      return deny('SAST, dependency audit, and secret scan must pass before AI_REVIEW');
    }
  }

  if (fromState === 'AI_REVIEW' && toState === 'PR_CREATED') {
    const validVerdict =
      ctx.aiReviewVerdict === 'PASS' ||
      ctx.aiReviewVerdict === 'PASS_WITH_ADVISORIES';
    if (!validVerdict || !ctx.overallGatePassed) {
      return deny(
        'Independent AI review must PASS and overall quality report must pass before PR_CREATED'
      );
    }
  }

  if (fromState === 'PR_CREATED' && toState === 'AWAITING_HUMAN_REVIEW') {
    if (!ctx.draftPrCreated) {
      return deny('Draft GitHub Pull Request must exist before AWAITING_HUMAN_REVIEW');
    }
  }

  if (
    fromState === 'AWAITING_HUMAN_REVIEW' &&
    toState === 'APPROVED_FOR_MERGE'
  ) {
    if (!ctx.mergeAuthorizedByPolicy) {
      return deny(
        'Transition to APPROVED_FOR_MERGE requires PolicyEngine SHA-bound human approval authorization'
      );
    }
  }

  if (fromState === 'CHANGES_REQUESTED' && toState === 'DEVELOPING') {
    if (currentReviews >= maxReviews) {
      return deny(
        `Maximum human review remediation cycles exceeded (${currentReviews}/${maxReviews})`
      );
    }
  }

  if (fromState === 'APPROVED_FOR_MERGE' && toState === 'MERGING') {
    if (!ctx.mergeAuthorizedByPolicy) {
      return deny('Live SHA-bound merge eligibility re-check must pass before MERGING');
    }
  }

  if (fromState === 'MERGING' && toState === 'POST_MERGE_VERIFY') {
    if (!ctx.mergeSucceeded) {
      return deny('GitHub merge API must confirm merged=true before POST_MERGE_VERIFY');
    }
  }

  if (fromState === 'MERGING' && toState === 'AWAITING_HUMAN_REVIEW') {
    if (!ctx.mergeShaConflict) {
      return deny(
        'Reverting MERGING -> AWAITING_HUMAN_REVIEW is reserved for 409 SHA race conflicts'
      );
    }
  }

  if (fromState === 'POST_MERGE_VERIFY' && toState === 'DOCUMENTING') {
    if (!ctx.postMergeVerified) {
      return deny('Post-merge base branch verification must succeed before DOCUMENTING');
    }
  }

  if (fromState === 'DOCUMENTING' && toState === 'COMPLETED') {
    if (!ctx.documentationAndJiraClosed) {
      return deny(
        'Release documentation artifact and Jira closure must complete before COMPLETED'
      );
    }
  }

  return allow();
}

export function assertStateTransition(
  fromState: WorkflowState | null,
  toState: WorkflowState,
  ctx: TransitionGuardContext = {}
): void {
  const result = validateStateTransition(fromState, toState, ctx);
  if (!result.allowed) {
    throw new TransitionDeniedError(fromState, toState, result.reason);
  }
}
