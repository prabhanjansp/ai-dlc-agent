import type { AgentRole, WorkflowState } from './enums.js';

export interface ErrorOptions {
  readonly code: string;
  readonly message: string;
  readonly httpStatus?: number;
  readonly retryable?: boolean;
  readonly details?: Record<string, unknown>;
  readonly cause?: unknown;
}

export class AiDlcError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;
  public readonly retryable: boolean;
  public readonly details: Record<string, unknown>;

  constructor(options: ErrorOptions) {
    super(options.message, options.cause ? { cause: options.cause } : undefined);
    this.name = this.constructor.name;
    this.code = options.code;
    this.httpStatus = options.httpStatus ?? 500;
    this.retryable = options.retryable ?? false;
    this.details = options.details ?? {};
  }
}

export class PolicyViolationError extends AiDlcError {
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super({
      code,
      message,
      httpStatus: 403,
      retryable: false,
      details
    });
  }
}

export class TransitionDeniedError extends PolicyViolationError {
  constructor(
    fromState: WorkflowState | null,
    toState: WorkflowState,
    reason: string
  ) {
    super(
      'WORKFLOW_TRANSITION_DENIED',
      `Workflow transition from ${fromState ?? 'INITIAL'} to ${toState} denied: ${reason}`,
      { fromState, toState, reason }
    );
  }
}

export class ToolAuthorizationDeniedError extends PolicyViolationError {
  constructor(
    agentRole: AgentRole,
    workflowState: WorkflowState,
    toolName: string,
    reason: string
  ) {
    super(
      'POLICY_TOOL_DENIED',
      `Tool '${toolName}' denied for role ${agentRole} in state ${workflowState}: ${reason}`,
      { agentRole, workflowState, toolName, reason }
    );
  }
}

export class ApprovalShaMismatchError extends AiDlcError {
  constructor(approvedSha: string, currentHeadSha: string) {
    super({
      code: 'APPROVAL_SHA_MISMATCH',
      message: `Approved commit SHA (${approvedSha}) does not match live PR head SHA (${currentHeadSha}).`,
      httpStatus: 409,
      retryable: false,
      details: { approvedSha, currentHeadSha }
    });
  }
}

export class ExecutionAlreadyActiveError extends AiDlcError {
  constructor(repositoryId: string, jiraTicketId: string) {
    super({
      code: 'EXECUTION_ALREADY_ACTIVE',
      message: `An active execution already exists for repository ${repositoryId} and ticket ${jiraTicketId}.`,
      httpStatus: 409,
      retryable: false,
      details: { repositoryId, jiraTicketId }
    });
  }
}

export class BudgetExceededError extends AiDlcError {
  constructor(
    reason: string,
    details: {
      currentCostUsd: number;
      maxBudgetUsd: number;
      currentTotalTokens: number;
      maxTotalTokens: number;
    }
  ) {
    super({
      code: 'BUDGET_EXCEEDED',
      message: `Execution LLM budget exceeded: ${reason}`,
      httpStatus: 429,
      retryable: false,
      details
    });
  }
}

export class StructuredOutputValidationError extends AiDlcError {
  constructor(message: string, validationIssues: ReadonlyArray<string>) {
    super({
      code: 'STRUCTURED_OUTPUT_VALIDATION_FAILED',
      message,
      httpStatus: 422,
      retryable: false,
      details: { validationIssues }
    });
  }
}

export class ExternalIntegrationError extends AiDlcError {
  constructor(options: {
    provider: string;
    message: string;
    statusCode?: number;
    retryable: boolean;
    cause?: unknown;
  }) {
    super({
      code: `EXTERNAL_INTEGRATION_${options.provider.toUpperCase()}_ERROR`,
      message: options.message,
      httpStatus: options.statusCode ?? 502,
      retryable: options.retryable,
      details: {
        provider: options.provider,
        upstreamStatus: options.statusCode
      },
      cause: options.cause
    });
  }
}
