export interface ExecutionSummary {
  readonly id: string;
  readonly jiraKey: string;
  readonly title: string;
  readonly repositoryName: string;
  readonly status: string;
  readonly llmMode: string;
  readonly traceId: string;
  readonly failureCode: string | null;
  readonly failureReason: string | null;
  readonly updatedAt: string;
}

export interface WorkflowEventItem {
  readonly id: string;
  readonly sequenceNo: number;
  readonly fromState: string | null;
  readonly toState: string;
  readonly actorType: string;
  readonly actorId: string;
  readonly policyDecision: string;
  readonly policyRuleVersion: string;
  readonly createdAt: string;
}

export interface AuditLogItem {
  readonly id: string;
  readonly action: string;
  readonly actorType: string;
  readonly actorIdentifier: string;
  readonly recordHash: string;
  readonly prevRecordHash: string | null;
  readonly createdAtIso: string;
}

export interface ExecutionDetail {
  readonly execution: ExecutionSummary;
  readonly classification: {
    readonly ticketType: string;
    readonly confidence: number;
    readonly rationale: string;
  } | null;
  readonly requirementContract: {
    readonly jiraKey: string;
    readonly isComplete: boolean;
    readonly summary: string;
    readonly criteria: ReadonlyArray<{
      readonly id: string;
      readonly statement: string;
      readonly priority: string;
    }>;
    readonly clarificationQuestions: ReadonlyArray<string>;
  } | null;
  readonly budget: {
    readonly totalTokens: number;
    readonly totalCostUsd: number;
    readonly maxBudgetUsd: number;
    readonly maxTotalTokens: number;
  };
  readonly workflowEvents: ReadonlyArray<WorkflowEventItem>;
  readonly auditLogs: ReadonlyArray<AuditLogItem>;
  readonly auditChainValid: boolean;
}

export interface ExecutionsListResponse {
  readonly executions: ReadonlyArray<ExecutionSummary>;
  readonly system: {
    readonly llmMode: string;
    readonly configuredProviders: ReadonlyArray<string>;
    readonly totalExecutions: number;
  };
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...init
  });
  const payload = (await res.json()) as { data?: T; message?: string };
  if (!res.ok) {
    throw new Error(
      typeof payload.message === 'string'
        ? payload.message
        : `Request failed (${res.status})`
    );
  }
  return (payload.data ?? payload) as T;
}

export const dashboardApi = {
  checkHealth(): Promise<{ status: string; service: string }> {
    return requestJson('/api/v1/health/live');
  },
  listExecutions(): Promise<ExecutionsListResponse> {
    return requestJson('/api/v1/executions');
  },
  getExecution(id: string): Promise<ExecutionDetail> {
    return requestJson(`/api/v1/executions/${encodeURIComponent(id)}`);
  },
  triggerExecution(body: {
    jiraKey: string;
    title: string;
    description: string;
    acceptanceCriteria: string[];
  }): Promise<ExecutionDetail> {
    return requestJson('/api/v1/executions/trigger', {
      method: 'POST',
      body: JSON.stringify(body)
    });
  },
  submitClarification(id: string, replyText: string): Promise<ExecutionDetail> {
    return requestJson(`/api/v1/executions/${encodeURIComponent(id)}/clarify`, {
      method: 'POST',
      body: JSON.stringify({ replyText })
    });
  }
};
