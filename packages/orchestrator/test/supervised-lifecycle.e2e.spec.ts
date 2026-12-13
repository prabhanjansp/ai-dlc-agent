import { describe, expect, it } from 'vitest';
import {
  DocumentationAgent,
  JiraAgent,
  PullRequestAgent
} from '@ai-dlc/agents';
import {
  ExecutionTransitionRepository,
  InMemoryGovernanceStore,
  verifyAuditHashChain
} from '@ai-dlc/database';
import type {
  GitHubAppClientPort,
  JiraClientPort,
  LivePullRequestGovernanceState
} from '@ai-dlc/integrations';
import { createJiraMcpServer } from '@ai-dlc/mcp';
import { assertStateTransition, POLICY_RULE_VERSION } from '@ai-dlc/policy-engine';
import type { QualityReportSummary, RequirementContract } from '@ai-dlc/shared';

const FEATURE_HEAD_SHA = '1'.repeat(40);
const STALE_SHA = '2'.repeat(40);
const MERGED_COMMIT_SHA = '9'.repeat(40);

const REQUIREMENT_CONTRACT: RequirementContract = {
  jiraKey: 'PROJ-1001',
  ticketType: 'FEATURE',
  classificationConfidence: 0.98,
  isComplete: true,
  summary: 'Support overdue filter on /api/invoices',
  criteria: [
    {
      id: 'AC-01',
      statement: 'GET /api/invoices?status=OVERDUE returns only overdue invoices',
      priority: 'MUST'
    }
  ],
  clarificationQuestions: [],
  uatExpectations: ['Verify overdue badge appears in invoice table']
};

const QUALITY_REPORT: QualityReportSummary = {
  commitSha: FEATURE_HEAD_SHA,
  lintPassed: true,
  typecheckPassed: true,
  buildPassed: true,
  testsPassed: true,
  coveragePolicyPassed: true,
  sastPassed: true,
  dependencyAuditPassed: true,
  secretScanPassed: true,
  traceabilityComplete: true,
  aiReviewVerdict: 'PASS',
  overallGatePassed: true
};

describe('@ai-dlc/orchestrator End-to-End Supervised Lifecycle (RECEIVED -> COMPLETED)', () => {
  it('completes the full governed lifecycle including clarification pause, human approval gate, SHA-locked merge, post-merge verify, and Jira closure', async () => {
    const store = new InMemoryGovernanceStore();
    const repo = new ExecutionTransitionRepository(store);

    // 1. Intake -> RECEIVED
    const started = await repo.startExecution({
      jiraTicketId: 'ticket-1001',
      repositoryId: 'repo-primary',
      triggerSource: 'JIRA_WEBHOOK',
      baseBranch: 'main',
      traceId: 'trace-e2e-1001',
      actorType: 'WEBHOOK',
      actorId: 'jira-webhook',
      policyRuleVersion: POLICY_RULE_VERSION
    });
    const executionId = started.execution.id;

    // 2. Intake classification & clarification pause -> human reply -> analysis -> planning -> dev -> gates
    const prePrTransitions = [
      { from: 'RECEIVED', to: 'CLASSIFYING', ctx: {} },
      {
        from: 'CLASSIFYING',
        to: 'VALIDATING',
        ctx: { ticketType: 'FEATURE' as const, classificationConfidence: 0.98 }
      },
      {
        from: 'VALIDATING',
        to: 'BLOCKED_CLARIFICATION',
        ctx: { clarificationQuestionsCount: 1 }
      },
      {
        from: 'BLOCKED_CLARIFICATION',
        to: 'VALIDATING',
        ctx: { hasHumanClarificationReply: true }
      },
      {
        from: 'VALIDATING',
        to: 'ANALYZING',
        ctx: { requirementsComplete: true, criteriaCount: 1 }
      },
      { from: 'ANALYZING', to: 'PLANNING', ctx: {} },
      {
        from: 'PLANNING',
        to: 'BRANCH_CREATED',
        ctx: { planCoversAllCriteria: true, planTouchesProtectedPaths: false }
      },
      { from: 'BRANCH_CREATED', to: 'DEVELOPING', ctx: {} },
      {
        from: 'DEVELOPING',
        to: 'TESTING',
        ctx: { hasAllowedCodeDiff: true }
      },
      {
        from: 'TESTING',
        to: 'QUALITY_CHECK',
        ctx: { testsPassed: true }
      },
      {
        from: 'QUALITY_CHECK',
        to: 'SECURITY_REVIEW',
        ctx: { qualityGatePassed: true }
      },
      {
        from: 'SECURITY_REVIEW',
        to: 'AI_REVIEW',
        ctx: { securityGatePassed: true, realSecretDetectedInDiff: false }
      }
    ] as const;

    for (const step of prePrTransitions) {
      assertStateTransition(step.from, step.to, step.ctx);
      await repo.recordTransition({
        executionId,
        expectedFromState: step.from,
        toState: step.to,
        actorType: 'ORCHESTRATOR',
        actorId: 'e2e-pipeline',
        policyRuleVersion: POLICY_RULE_VERSION,
        headCommitSha:
          step.to === 'DEVELOPING' ||
          step.to === 'TESTING' ||
          step.to === 'QUALITY_CHECK' ||
          step.to === 'SECURITY_REVIEW' ||
          step.to === 'AI_REVIEW'
            ? FEATURE_HEAD_SHA
            : undefined
      });
    }

    // 3. Draft PR & hard pause for human review
    const jiraComments: string[] = [];
    const jiraTransitions: string[] = [];

    const jiraClient: JiraClientPort = {
      async getIssue() {
        throw new Error('unused');
      },
      async postIdempotentComment(input) {
        jiraComments.push(input.body);
        return {
          posted: true,
          commentId: `c-${jiraComments.length}`,
          correlationMarker: input.correlationMarker
        };
      },
      async getTransitions() {
        return [{ id: '41', name: 'Done', targetStatusName: 'Done' }];
      },
      async transitionIssue(_key, target) {
        jiraTransitions.push(target);
        return { transitioned: true, transitionId: '41', targetStatusName: target };
      },
      async searchIssues() {
        return [];
      }
    };

    let livePrState: LivePullRequestGovernanceState = {
      prNumber: 101,
      headSha: FEATURE_HEAD_SHA,
      isDraft: true,
      mergeableState: 'clean',
      branchProtectionMergeable: true,
      ciChecksStatus: 'SUCCESS',
      reviews: [
        // Stale approval on wrong SHA must be blocked
        {
          reviewId: 1,
          reviewerNumericId: 501,
          reviewerLogin: 'reviewer-alice',
          reviewerType: 'User',
          decision: 'APPROVED',
          source: 'GITHUB_PR_REVIEW',
          commitSha: STALE_SHA,
          submittedAtIso: '2026-12-13T10:00:00.000Z'
        }
      ]
    };

    const githubClient: GitHubAppClientPort = {
      async createOrUpdateDraftPullRequest() {
        return {
          githubPrId: 90101,
          prNumber: 101,
          url: 'https://github.com/org/repo/pull/101',
          headSha: FEATURE_HEAD_SHA,
          isDraft: true,
          state: 'OPEN',
          createdNew: true
        };
      },
      async postPrEvidenceComment() {
        return { commentId: 10 };
      },
      async getLivePullRequestGovernanceState() {
        return livePrState;
      },
      async mergePullRequestWithShaLock(params) {
        expect(params.expectedHeadSha).toBe(FEATURE_HEAD_SHA);
        return {
          merged: true,
          mergeCommitSha: MERGED_COMMIT_SHA,
          shaConflict: false,
          message: 'Squash merged'
        };
      }
    };

    const jiraMcp = createJiraMcpServer({ jiraClient });
    const prAgent = new PullRequestAgent({
      githubClient,
      jiraAgent: new JiraAgent({ jiraMcp }),
      transitionRepo: repo
    });
    const docAgent = new DocumentationAgent({
      jiraMcp,
      transitionRepo: repo
    });

    const draftResult = await prAgent.openDraftPrAndPauseForHumanReview({
      executionId,
      owner: 'org',
      repo: 'repo',
      baseBranch: 'main',
      title: '[PROJ-1001] Support overdue filter on /api/invoices',
      evidence: {
        jiraKey: 'PROJ-1001',
        summary: REQUIREMENT_CONTRACT.summary,
        workingBranch: 'ai-dlc/proj-1001',
        headCommitSha: FEATURE_HEAD_SHA,
        requirementContract: REQUIREMENT_CONTRACT,
        criteriaVerification: [
          { acId: 'AC-01', verified: true, evidence: 'test/invoices.spec.ts' }
        ],
        qualityReport: QUALITY_REPORT,
        coverageMetrics: null,
        reviewerProvider: 'anthropic',
        reviewerModelId: 'claude-3-7-sonnet',
        advisories: []
      }
    });
    expect(draftResult.interrupt).toBe(true);
    expect(draftResult.state).toBe('AWAITING_HUMAN_REVIEW');

    // Stale approval is rejected
    const blockedGate = await prAgent.evaluateHumanApprovalGate({
      executionId,
      owner: 'org',
      repo: 'repo',
      prNumber: 101,
      executionHeadSha: FEATURE_HEAD_SHA,
      githubAppBotUserId: 9999,
      qualityReport: QUALITY_REPORT
    });
    expect(blockedGate.approved).toBe(false);

    // 4. Human submits exact-SHA APPROVED review
    livePrState = {
      ...livePrState,
      isDraft: false,
      reviews: [
        ...livePrState.reviews,
        {
          reviewId: 2,
          reviewerNumericId: 501,
          reviewerLogin: 'reviewer-alice',
          reviewerType: 'User',
          decision: 'APPROVED',
          source: 'GITHUB_PR_REVIEW',
          commitSha: FEATURE_HEAD_SHA,
          submittedAtIso: '2026-12-13T10:15:00.000Z'
        }
      ]
    };

    const approvedGate = await prAgent.evaluateHumanApprovalGate({
      executionId,
      owner: 'org',
      repo: 'repo',
      prNumber: 101,
      executionHeadSha: FEATURE_HEAD_SHA,
      githubAppBotUserId: 9999,
      qualityReport: QUALITY_REPORT
    });
    expect(approvedGate.approved).toBe(true);
    if (!approvedGate.approved) throw new Error('Expected approval');

    // 5. Atomic SHA-locked merge -> POST_MERGE_VERIFY
    const mergeResult = await prAgent.executeShaLockedMerge({
      executionId,
      jiraKey: 'PROJ-1001',
      owner: 'org',
      repo: 'repo',
      prNumber: 101,
      authorizationToken: approvedGate.authorizationToken,
      executionHeadSha: FEATURE_HEAD_SHA,
      githubAppBotUserId: 9999,
      qualityReport: QUALITY_REPORT
    });
    expect(mergeResult.outcome).toBe('MERGED');
    if (mergeResult.outcome !== 'MERGED') throw new Error('Expected MERGED');

    // 6. Post-merge verification -> DOCUMENTING
    const postVerify = await prAgent.verifyPostMergeAndAdvanceToDocumenting({
      executionId,
      prNumber: 101,
      mergeCommitSha: mergeResult.mergeCommitSha,
      verifyBaseBranch: async () => ({
        verified: true,
        summary: 'Main CI green on merged SHA'
      })
    });
    expect(postVerify.verified).toBe(true);
    if (!postVerify.verified) throw new Error('Expected verified');

    // 7. DocumentationAgent -> Jira closure & COMPLETED
    const closure = await docAgent.finalizeDocumentationAndCloseJira({
      documentation: {
        jiraKey: 'PROJ-1001',
        jiraTitle: REQUIREMENT_CONTRACT.summary,
        executionId,
        prNumber: 101,
        prUrl: draftResult.pr.url,
        baseBranch: 'main',
        mergeCommitSha: mergeResult.mergeCommitSha,
        approvingReviewerIds: approvedGate.authorizationToken.approvingReviewerIds,
        changedFiles: ['apps/api/src/invoices.ts', 'apps/api/test/invoices.spec.ts'],
        acceptanceCriteria: [
          {
            id: 'AC-01',
            text: REQUIREMENT_CONTRACT.criteria[0]!.statement,
            verified: true
          }
        ],
        qualityReport: QUALITY_REPORT,
        postMergeVerificationSummary: postVerify.summary
      }
    });

    expect(closure.state).toBe('COMPLETED');
    expect(jiraTransitions).toEqual(['Done']);
    expect(jiraComments.some((c) => c.includes(MERGED_COMMIT_SHA))).toBe(true);
    expect(store.executions.get(executionId)?.status).toBe('COMPLETED');
    expect(verifyAuditHashChain(store.auditLogs).valid).toBe(true);
  });
});
