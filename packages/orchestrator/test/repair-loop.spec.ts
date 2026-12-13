import { describe, expect, it } from 'vitest';
import {
  ExecutionTransitionRepository,
  InMemoryGovernanceStore,
  verifyAuditHashChain
} from '@ai-dlc/database';
import { BoundedRepairLoopRunner } from '../src/index.js';

async function bootstrapInDevelopingState(store: InMemoryGovernanceStore) {
  const repo = new ExecutionTransitionRepository(store);
  const started = await repo.startExecution({
    jiraTicketId: 'ticket-602',
    repositoryId: 'repo-1',
    triggerSource: 'MANUAL_OPERATOR',
    baseBranch: 'main',
    traceId: 'trace-602',
    actorType: 'HUMAN',
    actorId: 'op-1',
    policyRuleVersion: '1.0.0'
  });

  const chain: Array<['RECEIVED' | 'CLASSIFYING' | 'VALIDATING' | 'ANALYZING' | 'PLANNING' | 'BRANCH_CREATED', 'CLASSIFYING' | 'VALIDATING' | 'ANALYZING' | 'PLANNING' | 'BRANCH_CREATED' | 'DEVELOPING']> = [
    ['RECEIVED', 'CLASSIFYING'],
    ['CLASSIFYING', 'VALIDATING'],
    ['VALIDATING', 'ANALYZING'],
    ['ANALYZING', 'PLANNING'],
    ['PLANNING', 'BRANCH_CREATED'],
    ['BRANCH_CREATED', 'DEVELOPING']
  ];
  for (const [from, to] of chain) {
    await repo.recordTransition({
      executionId: started.execution.id,
      expectedFromState: from,
      toState: to,
      actorType: 'ORCHESTRATOR',
      actorId: 'test-setup',
      policyRuleVersion: '1.0.0'
    });
  }
  return { repo, executionId: started.execution.id };
}

describe('@ai-dlc/orchestrator BoundedRepairLoopRunner (TC-602-A, TC-602-B)', () => {
  it('recovers cleanly on repair attempt 2 and advances to SECURITY_REVIEW (TC-602-A)', async () => {
    const store = new InMemoryGovernanceStore();
    const { repo, executionId } = await bootstrapInDevelopingState(store);
    const runner = new BoundedRepairLoopRunner({
      transitionRepo: repo,
      maxRepairAttempts: 3
    });

    const outcome = await runner.execute({
      executionId,
      hooks: {
        async runDevelop({ attemptIndex }) {
          return {
            commitSha: String(attemptIndex + 1).repeat(40),
            hasAllowedCodeDiff: true
          };
        },
        async runTests(commitSha) {
          if (commitSha.startsWith('1')) {
            return {
              passed: false,
              commitSha,
              diagnostics: 'FAIL src/overdue.spec.ts: expected true to be false'
            };
          }
          return { passed: true, commitSha, diagnostics: 'All tests passed' };
        },
        async runQualityCheck() {
          return {
            lintPassed: true,
            typecheckPassed: true,
            buildPassed: true,
            testsPassed: true,
            coveragePolicyPassed: true,
            coverageMetrics: null,
            overallPassed: true,
            diagnostics: []
          };
        }
      }
    });

    expect(outcome.state).toBe('SECURITY_REVIEW');
    expect(outcome.repairAttemptsUsed).toBe(1);
    expect(store.executions.get(executionId)?.status).toBe('SECURITY_REVIEW');
    expect(verifyAuditHashChain(store.auditLogs).valid).toBe(true);
  });

  it('halts deterministically in FAILED state when all 3 repair attempts are exhausted (TC-602-B)', async () => {
    const store = new InMemoryGovernanceStore();
    const { repo, executionId } = await bootstrapInDevelopingState(store);
    const runner = new BoundedRepairLoopRunner({
      transitionRepo: repo,
      maxRepairAttempts: 3
    });

    const outcome = await runner.execute({
      executionId,
      hooks: {
        async runDevelop({ attemptIndex }) {
          return {
            commitSha: String(attemptIndex + 1).repeat(40),
            hasAllowedCodeDiff: true
          };
        },
        async runTests(commitSha) {
          return { passed: true, commitSha, diagnostics: 'ok' };
        },
        async runQualityCheck() {
          return {
            lintPassed: false,
            typecheckPassed: true,
            buildPassed: true,
            testsPassed: true,
            coveragePolicyPassed: false,
            coverageMetrics: null,
            overallPassed: false,
            diagnostics: ['Changed-code line coverage 72.0% is below target 90%']
          };
        }
      }
    });

    expect(outcome.state).toBe('FAILED');
    if (outcome.state === 'FAILED') {
      expect(outcome.failureCode).toBe('REPAIR_BUDGET_EXHAUSTED');
      expect(outcome.repairAttemptsUsed).toBe(3);
    }
    expect(store.executions.get(executionId)?.status).toBe('FAILED');
    expect(verifyAuditHashChain(store.auditLogs).valid).toBe(true);
  });
});
