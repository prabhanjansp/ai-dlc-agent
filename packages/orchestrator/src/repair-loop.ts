import type { ExecutionTransitionRepository } from '@ai-dlc/database';
import {
  assertStateTransition,
  POLICY_RULE_VERSION
} from '@ai-dlc/policy-engine';
import type { QualityGateRunResult } from '@ai-dlc/quality-engine';

export interface RepairCycleHooks {
  runDevelop(params: {
    attemptIndex: number;
    diagnostics?: string;
  }): Promise<{ commitSha: string; hasAllowedCodeDiff: boolean }>;
  runTests(commitSha: string): Promise<{ passed: boolean; diagnostics: string; commitSha: string }>;
  runQualityCheck(commitSha: string): Promise<QualityGateRunResult>;
}

export type BoundedRepairOutcome =
  | {
      readonly state: 'SECURITY_REVIEW';
      readonly commitSha: string;
      readonly repairAttemptsUsed: number;
      readonly qualityResult: QualityGateRunResult;
    }
  | {
      readonly state: 'FAILED';
      readonly failureCode: 'REPAIR_BUDGET_EXHAUSTED';
      readonly failureReason: string;
      readonly repairAttemptsUsed: number;
      readonly lastDiagnostics: string;
    };

/**
 * Executes the policy-validated DEVELOPING -> TESTING -> QUALITY_CHECK -> SECURITY_REVIEW
 * pipeline with a strictly bounded self-repair loop (default maxRepairAttempts = 3).
 */
export class BoundedRepairLoopRunner {
  private readonly transitionRepo: ExecutionTransitionRepository;
  private readonly maxRepairAttempts: number;

  constructor(deps: {
    readonly transitionRepo: ExecutionTransitionRepository;
    readonly maxRepairAttempts?: number;
  }) {
    this.transitionRepo = deps.transitionRepo;
    this.maxRepairAttempts = deps.maxRepairAttempts ?? 3;
  }

  public async execute(params: {
    readonly executionId: string;
    readonly hooks: RepairCycleHooks;
  }): Promise<BoundedRepairOutcome> {
    let repairAttemptsUsed = 0;
    let lastDiagnostics: string | undefined;

    while (true) {
      const devRes = await params.hooks.runDevelop({
        attemptIndex: repairAttemptsUsed,
        diagnostics: lastDiagnostics
      });

      assertStateTransition('DEVELOPING', 'TESTING', {
        hasAllowedCodeDiff: devRes.hasAllowedCodeDiff
      });
      await this.transitionRepo.recordTransition({
        executionId: params.executionId,
        expectedFromState: 'DEVELOPING',
        toState: 'TESTING',
        actorType: 'AGENT',
        actorId: 'DEVELOPMENT',
        policyRuleVersion: POLICY_RULE_VERSION,
        headCommitSha: devRes.commitSha
      });

      const testRes = await params.hooks.runTests(devRes.commitSha);
      if (!testRes.passed) {
        lastDiagnostics = testRes.diagnostics;
        if (repairAttemptsUsed < this.maxRepairAttempts) {
          assertStateTransition('TESTING', 'DEVELOPING', {
            repairAttemptCount: repairAttemptsUsed,
            maxRepairAttempts: this.maxRepairAttempts
          });
          await this.transitionRepo.recordTransition({
            executionId: params.executionId,
            expectedFromState: 'TESTING',
            toState: 'DEVELOPING',
            actorType: 'ORCHESTRATOR',
            actorId: 'repair-loop',
            policyRuleVersion: POLICY_RULE_VERSION,
            incrementRepairAttempt: true,
            payload: { reason: 'TEST_FAILURE' }
          });
          repairAttemptsUsed += 1;
          continue;
        }

        const failureReason = `Tests failed after ${repairAttemptsUsed}/${this.maxRepairAttempts} repair attempts.`;
        assertStateTransition('TESTING', 'FAILED');
        await this.transitionRepo.recordTransition({
          executionId: params.executionId,
          expectedFromState: 'TESTING',
          toState: 'FAILED',
          actorType: 'ORCHESTRATOR',
          actorId: 'repair-loop',
          policyRuleVersion: POLICY_RULE_VERSION,
          failureCode: 'REPAIR_BUDGET_EXHAUSTED',
          failureReason
        });
        return {
          state: 'FAILED',
          failureCode: 'REPAIR_BUDGET_EXHAUSTED',
          failureReason,
          repairAttemptsUsed,
          lastDiagnostics
        };
      }

      assertStateTransition('TESTING', 'QUALITY_CHECK', { testsPassed: true });
      await this.transitionRepo.recordTransition({
        executionId: params.executionId,
        expectedFromState: 'TESTING',
        toState: 'QUALITY_CHECK',
        actorType: 'AGENT',
        actorId: 'TESTING',
        policyRuleVersion: POLICY_RULE_VERSION,
        headCommitSha: testRes.commitSha
      });

      const qualRes = await params.hooks.runQualityCheck(testRes.commitSha);
      if (!qualRes.overallPassed) {
        lastDiagnostics = qualRes.diagnostics.join('\n');
        if (repairAttemptsUsed < this.maxRepairAttempts) {
          assertStateTransition('QUALITY_CHECK', 'DEVELOPING', {
            repairAttemptCount: repairAttemptsUsed,
            maxRepairAttempts: this.maxRepairAttempts
          });
          await this.transitionRepo.recordTransition({
            executionId: params.executionId,
            expectedFromState: 'QUALITY_CHECK',
            toState: 'DEVELOPING',
            actorType: 'ORCHESTRATOR',
            actorId: 'repair-loop',
            policyRuleVersion: POLICY_RULE_VERSION,
            incrementRepairAttempt: true,
            payload: { reason: 'QUALITY_GATE_FAILURE' }
          });
          repairAttemptsUsed += 1;
          continue;
        }

        const failureReason = `Quality gates failed after ${repairAttemptsUsed}/${this.maxRepairAttempts} repair attempts.`;
        assertStateTransition('QUALITY_CHECK', 'FAILED');
        await this.transitionRepo.recordTransition({
          executionId: params.executionId,
          expectedFromState: 'QUALITY_CHECK',
          toState: 'FAILED',
          actorType: 'ORCHESTRATOR',
          actorId: 'repair-loop',
          policyRuleVersion: POLICY_RULE_VERSION,
          failureCode: 'REPAIR_BUDGET_EXHAUSTED',
          failureReason
        });
        return {
          state: 'FAILED',
          failureCode: 'REPAIR_BUDGET_EXHAUSTED',
          failureReason,
          repairAttemptsUsed,
          lastDiagnostics
        };
      }

      assertStateTransition('QUALITY_CHECK', 'SECURITY_REVIEW', {
        qualityGatePassed: true
      });
      await this.transitionRepo.recordTransition({
        executionId: params.executionId,
        expectedFromState: 'QUALITY_CHECK',
        toState: 'SECURITY_REVIEW',
        actorType: 'AGENT',
        actorId: 'SECURITY_QA',
        policyRuleVersion: POLICY_RULE_VERSION,
        headCommitSha: testRes.commitSha
      });

      return {
        state: 'SECURITY_REVIEW',
        commitSha: testRes.commitSha,
        repairAttemptsUsed,
        qualityResult: qualRes
      };
    }
  }
}
