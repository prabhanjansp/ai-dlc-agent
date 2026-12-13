import { randomUUID } from 'node:crypto';
import {
  type ActorType,
  ExecutionAlreadyActiveError,
  type PolicyDecision,
  redactSensitiveObject,
  TERMINAL_WORKFLOW_STATES,
  TransitionDeniedError,
  type TriggerSource,
  type WorkflowState
} from '@ai-dlc/shared';
import {
  computeAuditRecordHash,
  type PersistedAuditRecord
} from './audit-hash.js';

export interface ExecutionRecord {
  readonly id: string;
  readonly jiraTicketId: string;
  readonly repositoryId: string;
  readonly status: WorkflowState;
  readonly triggerSource: TriggerSource;
  readonly baseBranch: string;
  readonly headCommitSha: string | null;
  readonly mergeCommitSha: string | null;
  readonly repairAttemptCount: number;
  readonly reviewCycleCount: number;
  readonly traceId: string;
  readonly failureCode: string | null;
  readonly failureReason: string | null;
  readonly updatedAt: Date;
}

export interface WorkflowEventRecord {
  readonly id: string;
  readonly executionId: string;
  readonly sequenceNo: number;
  readonly fromState: WorkflowState | null;
  readonly toState: WorkflowState;
  readonly actorType: ActorType;
  readonly actorId: string;
  readonly policyDecision: PolicyDecision;
  readonly policyRuleVersion: string;
  readonly payload: Record<string, unknown>;
  readonly createdAt: Date;
}

export interface ApprovalRecord {
  readonly id: string;
  readonly pullRequestId: string;
  readonly executionId: string;
  readonly githubReviewId: bigint;
  readonly githubReviewerId: bigint;
  readonly githubReviewerLogin: string;
  readonly approvedCommitSha: string;
  readonly isValid: boolean;
  readonly invalidationReason: string | null;
  readonly invalidatedAt: Date | null;
}

export interface GovernanceTransactionContext {
  findActiveExecution(
    repositoryId: string,
    jiraTicketId: string
  ): Promise<ExecutionRecord | null>;
  getExecutionById(executionId: string): Promise<ExecutionRecord | null>;
  insertExecution(record: ExecutionRecord): Promise<ExecutionRecord>;
  updateExecutionState(params: {
    executionId: string;
    expectedFromState: WorkflowState;
    toState: WorkflowState;
    headCommitSha?: string | null;
    mergeCommitSha?: string | null;
    incrementRepairAttempt?: boolean;
    resetRepairAttempt?: boolean;
    incrementReviewCycle?: boolean;
    failureCode?: string | null;
    failureReason?: string | null;
  }): Promise<ExecutionRecord>;
  getLatestWorkflowEventSeq(executionId: string): Promise<number>;
  insertWorkflowEvent(event: WorkflowEventRecord): Promise<WorkflowEventRecord>;
  getLatestAuditRecordHash(): Promise<string | null>;
  insertAuditRecord(record: PersistedAuditRecord): Promise<PersistedAuditRecord>;
  invalidateApprovalsForNewHeadSha(params: {
    pullRequestId: string;
    newHeadSha: string;
    reason: string;
    now: Date;
  }): Promise<number>;
}

export interface GovernanceStore {
  runInTransaction<T>(
    fn: (tx: GovernanceTransactionContext) => Promise<T>
  ): Promise<T>;
}

export interface StartExecutionInput {
  readonly id?: string;
  readonly jiraTicketId: string;
  readonly repositoryId: string;
  readonly triggerSource: TriggerSource;
  readonly baseBranch: string;
  readonly traceId: string;
  readonly actorType: ActorType;
  readonly actorId: string;
  readonly policyRuleVersion: string;
}

export interface TransitionExecutionInput {
  readonly executionId: string;
  readonly expectedFromState: WorkflowState;
  readonly toState: WorkflowState;
  readonly actorType: ActorType;
  readonly actorId: string;
  readonly policyRuleVersion: string;
  readonly headCommitSha?: string | null;
  readonly mergeCommitSha?: string | null;
  readonly incrementRepairAttempt?: boolean;
  readonly resetRepairAttempt?: boolean;
  readonly incrementReviewCycle?: boolean;
  readonly failureCode?: string | null;
  readonly failureReason?: string | null;
  readonly payload?: Record<string, unknown>;
}

export class ExecutionTransitionRepository {
  private readonly store: GovernanceStore;

  constructor(store: GovernanceStore) {
    this.store = store;
  }

  public async startExecution(
    input: StartExecutionInput
  ): Promise<{ execution: ExecutionRecord; event: WorkflowEventRecord }> {
    return this.store.runInTransaction(async (tx) => {
      const existingActive = await tx.findActiveExecution(
        input.repositoryId,
        input.jiraTicketId
      );
      if (existingActive !== null) {
        throw new ExecutionAlreadyActiveError(
          input.repositoryId,
          input.jiraTicketId
        );
      }

      const now = new Date();
      const executionId = input.id ?? randomUUID();
      const execution = await tx.insertExecution({
        id: executionId,
        jiraTicketId: input.jiraTicketId,
        repositoryId: input.repositoryId,
        status: 'RECEIVED',
        triggerSource: input.triggerSource,
        baseBranch: input.baseBranch,
        headCommitSha: null,
        mergeCommitSha: null,
        repairAttemptCount: 0,
        reviewCycleCount: 0,
        traceId: input.traceId,
        failureCode: null,
        failureReason: null,
        updatedAt: now
      });

      const event = await tx.insertWorkflowEvent({
        id: randomUUID(),
        executionId,
        sequenceNo: 1,
        fromState: null,
        toState: 'RECEIVED',
        actorType: input.actorType,
        actorId: input.actorId,
        policyDecision: 'ALLOWED',
        policyRuleVersion: input.policyRuleVersion,
        payload: { triggerSource: input.triggerSource },
        createdAt: now
      });

      const prevHash = await tx.getLatestAuditRecordHash();
      const createdAtIso = now.toISOString();
      const sanitizedMeta = redactSensitiveObject({
        triggerSource: input.triggerSource,
        baseBranch: input.baseBranch,
        traceId: input.traceId
      });
      const auditPayload = {
        executionId,
        userId: null,
        actorType: input.actorType,
        actorIdentifier: input.actorId,
        action: 'EXECUTION_STARTED',
        targetType: 'EXECUTION',
        targetId: executionId,
        commitSha: null,
        metadata: sanitizedMeta,
        prevRecordHash: prevHash,
        createdAtIso
      };
      await tx.insertAuditRecord({
        id: randomUUID(),
        ...auditPayload,
        recordHash: computeAuditRecordHash(auditPayload)
      });

      return { execution, event };
    });
  }

  public async recordTransition(
    input: TransitionExecutionInput
  ): Promise<{ execution: ExecutionRecord; event: WorkflowEventRecord }> {
    return this.store.runInTransaction(async (tx) => {
      const current = await tx.getExecutionById(input.executionId);
      if (!current) {
        throw new Error(`Execution ${input.executionId} not found.`);
      }
      if (current.status !== input.expectedFromState) {
        throw new TransitionDeniedError(
          current.status,
          input.toState,
          `Optimistic concurrency mismatch: expected state ${input.expectedFromState} but found ${current.status}`
        );
      }

      const updated = await tx.updateExecutionState({
        executionId: input.executionId,
        expectedFromState: input.expectedFromState,
        toState: input.toState,
        headCommitSha: input.headCommitSha,
        mergeCommitSha: input.mergeCommitSha,
        incrementRepairAttempt: input.incrementRepairAttempt,
        resetRepairAttempt: input.resetRepairAttempt,
        incrementReviewCycle: input.incrementReviewCycle,
        failureCode: input.failureCode,
        failureReason: input.failureReason
      });

      const lastSeq = await tx.getLatestWorkflowEventSeq(input.executionId);
      const now = new Date();
      const sanitizedPayload = redactSensitiveObject(input.payload ?? {});

      const event = await tx.insertWorkflowEvent({
        id: randomUUID(),
        executionId: input.executionId,
        sequenceNo: lastSeq + 1,
        fromState: input.expectedFromState,
        toState: input.toState,
        actorType: input.actorType,
        actorId: input.actorId,
        policyDecision: 'ALLOWED',
        policyRuleVersion: input.policyRuleVersion,
        payload: sanitizedPayload,
        createdAt: now
      });

      const prevHash = await tx.getLatestAuditRecordHash();
      const createdAtIso = now.toISOString();
      const auditPayload = {
        executionId: input.executionId,
        userId: null,
        actorType: input.actorType,
        actorIdentifier: input.actorId,
        action: `STATE_TRANSITION_${input.toState}`,
        targetType: 'EXECUTION',
        targetId: input.executionId,
        commitSha: updated.headCommitSha,
        metadata: {
          fromState: input.expectedFromState,
          toState: input.toState,
          sequenceNo: event.sequenceNo,
          ...sanitizedPayload
        },
        prevRecordHash: prevHash,
        createdAtIso
      };
      await tx.insertAuditRecord({
        id: randomUUID(),
        ...auditPayload,
        recordHash: computeAuditRecordHash(auditPayload)
      });

      return { execution: updated, event };
    });
  }

  public async recordNewPullRequestHeadSha(params: {
    executionId: string;
    pullRequestId: string;
    newHeadSha: string;
    actorId: string;
  }): Promise<{ invalidatedApprovalCount: number }> {
    return this.store.runInTransaction(async (tx) => {
      const now = new Date();
      const invalidatedCount = await tx.invalidateApprovalsForNewHeadSha({
        pullRequestId: params.pullRequestId,
        newHeadSha: params.newHeadSha,
        reason: 'NEW_COMMIT_PUSHED',
        now
      });

      const prevHash = await tx.getLatestAuditRecordHash();
      const createdAtIso = now.toISOString();
      const auditPayload = {
        executionId: params.executionId,
        userId: null,
        actorType: 'POLICY_ENGINE' as const,
        actorIdentifier: params.actorId,
        action:
          invalidatedCount > 0
            ? 'APPROVALS_INVALIDATED_ON_NEW_SHA'
            : 'PR_HEAD_SHA_ADVANCED',
        targetType: 'PULL_REQUEST',
        targetId: params.pullRequestId,
        commitSha: params.newHeadSha,
        metadata: {
          newHeadSha: params.newHeadSha,
          invalidatedApprovalCount: invalidatedCount
        },
        prevRecordHash: prevHash,
        createdAtIso
      };
      await tx.insertAuditRecord({
        id: randomUUID(),
        ...auditPayload,
        recordHash: computeAuditRecordHash(auditPayload)
      });

      return { invalidatedApprovalCount: invalidatedCount };
    });
  }
}

/**
 * Deterministic ACID-semantics in-memory GovernanceStore for fast unit/contract testing
 * (snapshots all collections before transaction and restores atomically on any thrown error).
 */
export class InMemoryGovernanceStore implements GovernanceStore {
  public executions: Map<string, ExecutionRecord> = new Map();
  public workflowEvents: WorkflowEventRecord[] = [];
  public auditLogs: PersistedAuditRecord[] = [];
  public approvals: ApprovalRecord[] = [];
  public injectFaultOnAuditInsert = false;

  public async runInTransaction<T>(
    fn: (tx: GovernanceTransactionContext) => Promise<T>
  ): Promise<T> {
    const snapshotExecutions = new Map(this.executions);
    const snapshotEvents = [...this.workflowEvents];
    const snapshotAudits = [...this.auditLogs];
    const snapshotApprovals = this.approvals.map((a) => ({ ...a }));

    const tx: GovernanceTransactionContext = {
      findActiveExecution: async (repositoryId, jiraTicketId) => {
        for (const exec of this.executions.values()) {
          if (
            exec.repositoryId === repositoryId &&
            exec.jiraTicketId === jiraTicketId &&
            !TERMINAL_WORKFLOW_STATES.has(exec.status)
          ) {
            return exec;
          }
        }
        return null;
      },
      getExecutionById: async (executionId) =>
        this.executions.get(executionId) ?? null,
      insertExecution: async (record) => {
        this.executions.set(record.id, record);
        return record;
      },
      updateExecutionState: async (params) => {
        const existing = this.executions.get(params.executionId);
        if (!existing) {
          throw new Error(`Execution ${params.executionId} not found`);
        }
        const updated: ExecutionRecord = {
          ...existing,
          status: params.toState,
          headCommitSha:
            params.headCommitSha !== undefined
              ? params.headCommitSha
              : existing.headCommitSha,
          mergeCommitSha:
            params.mergeCommitSha !== undefined
              ? params.mergeCommitSha
              : existing.mergeCommitSha,
          repairAttemptCount: params.resetRepairAttempt
            ? 0
            : params.incrementRepairAttempt
              ? existing.repairAttemptCount + 1
              : existing.repairAttemptCount,
          reviewCycleCount: params.incrementReviewCycle
            ? existing.reviewCycleCount + 1
            : existing.reviewCycleCount,
          failureCode:
            params.failureCode !== undefined
              ? params.failureCode
              : existing.failureCode,
          failureReason:
            params.failureReason !== undefined
              ? params.failureReason
              : existing.failureReason,
          updatedAt: new Date()
        };
        this.executions.set(updated.id, updated);
        return updated;
      },
      getLatestWorkflowEventSeq: async (executionId) => {
        let max = 0;
        for (const ev of this.workflowEvents) {
          if (ev.executionId === executionId && ev.sequenceNo > max) {
            max = ev.sequenceNo;
          }
        }
        return max;
      },
      insertWorkflowEvent: async (event) => {
        this.workflowEvents.push(event);
        return event;
      },
      getLatestAuditRecordHash: async () => {
        const last = this.auditLogs[this.auditLogs.length - 1];
        return last ? last.recordHash : null;
      },
      insertAuditRecord: async (record) => {
        if (this.injectFaultOnAuditInsert) {
          throw new Error('Simulated PostgreSQL write failure on audit_logs');
        }
        this.auditLogs.push(record);
        return record;
      },
      invalidateApprovalsForNewHeadSha: async ({
        pullRequestId,
        newHeadSha,
        reason,
        now
      }) => {
        let count = 0;
        this.approvals = this.approvals.map((approval) => {
          if (
            approval.pullRequestId === pullRequestId &&
            approval.isValid &&
            approval.approvedCommitSha !== newHeadSha
          ) {
            count += 1;
            return {
              ...approval,
              isValid: false,
              invalidationReason: reason,
              invalidatedAt: now
            };
          }
          return approval;
        });
        return count;
      }
    };

    try {
      return await fn(tx);
    } catch (error) {
      this.executions = snapshotExecutions;
      this.workflowEvents = snapshotEvents;
      this.auditLogs = snapshotAudits;
      this.approvals = snapshotApprovals;
      throw error;
    }
  }
}
