import { describe, expect, it } from 'vitest';
import { ExecutionAlreadyActiveError } from '@ai-dlc/shared';
import {
  ExecutionTransitionRepository,
  InMemoryGovernanceStore,
  verifyAuditHashChain
} from '../src/index.js';

describe('ExecutionTransitionRepository & Audit Hash Chain (TC-103-A, TC-103-B)', () => {
  it('blocks concurrent active executions on the same (repositoryId, jiraTicketId)', async () => {
    const store = new InMemoryGovernanceStore();
    const repo = new ExecutionTransitionRepository(store);

    const first = await repo.startExecution({
      jiraTicketId: 'ticket-142',
      repositoryId: 'repo-1',
      triggerSource: 'JIRA_WEBHOOK',
      baseBranch: 'main',
      traceId: 'trace-001',
      actorType: 'WEBHOOK',
      actorId: 'jira-webhook',
      policyRuleVersion: '1.0.0'
    });
    expect(first.execution.status).toBe('RECEIVED');

    await expect(
      repo.startExecution({
        jiraTicketId: 'ticket-142',
        repositoryId: 'repo-1',
        triggerSource: 'MANUAL_OPERATOR',
        baseBranch: 'main',
        traceId: 'trace-002',
        actorType: 'HUMAN',
        actorId: 'operator-1',
        policyRuleVersion: '1.0.0'
      })
    ).rejects.toBeInstanceOf(ExecutionAlreadyActiveError);

    // Once terminal (COMPLETED), a new execution on the same ticket is permitted
    await repo.recordTransition({
      executionId: first.execution.id,
      expectedFromState: 'RECEIVED',
      toState: 'CANCELLED',
      actorType: 'HUMAN',
      actorId: 'operator-1',
      policyRuleVersion: '1.0.0'
    });

    const afterCancel = await repo.startExecution({
      jiraTicketId: 'ticket-142',
      repositoryId: 'repo-1',
      triggerSource: 'MANUAL_OPERATOR',
      baseBranch: 'main',
      traceId: 'trace-003',
      actorType: 'HUMAN',
      actorId: 'operator-1',
      policyRuleVersion: '1.0.0'
    });
    expect(afterCancel.execution.status).toBe('RECEIVED');
  });

  it('rolls back execution, workflow_events, and audit_logs atomically on mid-transaction failure', async () => {
    const store = new InMemoryGovernanceStore();
    const repo = new ExecutionTransitionRepository(store);

    const started = await repo.startExecution({
      jiraTicketId: 'ticket-200',
      repositoryId: 'repo-1',
      triggerSource: 'JIRA_WEBHOOK',
      baseBranch: 'main',
      traceId: 'trace-200',
      actorType: 'WEBHOOK',
      actorId: 'jira-webhook',
      policyRuleVersion: '1.0.0'
    });

    store.injectFaultOnAuditInsert = true;
    await expect(
      repo.recordTransition({
        executionId: started.execution.id,
        expectedFromState: 'RECEIVED',
        toState: 'CLASSIFYING',
        actorType: 'ORCHESTRATOR',
        actorId: 'langgraph',
        policyRuleVersion: '1.0.0'
      })
    ).rejects.toThrow(/Simulated PostgreSQL write failure/);

    // Verify atomic rollback: status remains RECEIVED and no orphaned workflow_event #2 exists
    expect(store.executions.get(started.execution.id)?.status).toBe('RECEIVED');
    expect(store.workflowEvents).toHaveLength(1);
    expect(store.auditLogs).toHaveLength(1);
  });

  it('maintains a verifiable SHA-256 audit hash chain and invalidates stale PR approvals on new SHA', async () => {
    const store = new InMemoryGovernanceStore();
    const repo = new ExecutionTransitionRepository(store);

    const started = await repo.startExecution({
      jiraTicketId: 'ticket-300',
      repositoryId: 'repo-1',
      triggerSource: 'JIRA_WEBHOOK',
      baseBranch: 'main',
      traceId: 'trace-300',
      actorType: 'WEBHOOK',
      actorId: 'jira-webhook',
      policyRuleVersion: '1.0.0'
    });

    const sha1 = 'a'.repeat(40);
    const sha2 = 'b'.repeat(40);
    store.approvals.push({
      id: 'app-1',
      pullRequestId: 'pr-1',
      executionId: started.execution.id,
      githubReviewId: 101n,
      githubReviewerId: 5001n,
      githubReviewerLogin: 'senior-reviewer',
      approvedCommitSha: sha1,
      isValid: true,
      invalidationReason: null,
      invalidatedAt: null
    });

    const invalidation = await repo.recordNewPullRequestHeadSha({
      executionId: started.execution.id,
      pullRequestId: 'pr-1',
      newHeadSha: sha2,
      actorId: 'github-webhook'
    });

    expect(invalidation.invalidatedApprovalCount).toBe(1);
    expect(store.approvals[0]?.isValid).toBe(false);
    expect(store.approvals[0]?.invalidationReason).toBe('NEW_COMMIT_PUSHED');

    // Verify cryptographic hash chain integrity across all audit entries
    const integrity = verifyAuditHashChain(store.auditLogs);
    expect(integrity.valid).toBe(true);

    // Tampering with any audit record breaks hash chain verification
    const tampered = store.auditLogs.map((r, idx) =>
      idx === 0 ? { ...r, action: 'TAMPERED_ACTION' } : r
    );
    expect(verifyAuditHashChain(tampered).valid).toBe(false);
  });
});
