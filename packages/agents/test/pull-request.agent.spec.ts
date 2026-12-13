import { describe, expect, it } from 'vitest';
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
import type { QualityReportSummary, RequirementContract } from '@ai-dlc/shared';
import { JiraAgent, PullRequestAgent } from '../src/index.js';

const SHA_1 = '1'.repeat(40);
const SHA_2 = '2'.repeat(40);

const CONTRACT: RequirementContract = {
  jiraKey: 'PROJ-801',
  ticketType: 'FEATURE',
  classificationConfidence: 0.96,
  isComplete: true,
  summary: 'Add overdue invoice filter',
  criteria: [
    { id: 'AC-01', statement: 'Filter by status=OVERDUE', priority: 'MUST' }
  ],
  clarificationQuestions: [],
  uatExpectations: []
};

const PASSING_REPORT: QualityReportSummary = {
  commitSha: SHA_1,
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

async function setupExecutionInAiReview(store: InMemoryGovernanceStore) {
  const repo = new ExecutionTransitionRepository(store);
  const started = await repo.startExecution({
    jiraTicketId: 'ticket-801',
    repositoryId: 'repo-1',
    triggerSource: 'JIRA_WEBHOOK',
    baseBranch: 'main',
    traceId: 'trace-801',
    actorType: 'WEBHOOK',
    actorId: 'jira-webhook',
    policyRuleVersion: '1.0.0'
  });

  const edges: Array<[
    'RECEIVED' | 'CLASSIFYING' | 'VALIDATING' | 'ANALYZING' | 'PLANNING' | 'BRANCH_CREATED' | 'DEVELOPING' | 'TESTING' | 'QUALITY_CHECK' | 'SECURITY_REVIEW',
    'CLASSIFYING' | 'VALIDATING' | 'ANALYZING' | 'PLANNING' | 'BRANCH_CREATED' | 'DEVELOPING' | 'TESTING' | 'QUALITY_CHECK' | 'SECURITY_REVIEW' | 'AI_REVIEW'
  ]> = [
    ['RECEIVED', 'CLASSIFYING'],
    ['CLASSIFYING', 'VALIDATING'],
    ['VALIDATING', 'ANALYZING'],
    ['ANALYZING', 'PLANNING'],
    ['PLANNING', 'BRANCH_CREATED'],
    ['BRANCH_CREATED', 'DEVELOPING'],
    ['DEVELOPING', 'TESTING'],
    ['TESTING', 'QUALITY_CHECK'],
    ['QUALITY_CHECK', 'SECURITY_REVIEW'],
    ['SECURITY_REVIEW', 'AI_REVIEW']
  ];
  for (const [from, to] of edges) {
    await repo.recordTransition({
      executionId: started.execution.id,
      expectedFromState: from,
      toState: to,
      actorType: 'ORCHESTRATOR',
      actorId: 'setup',
      policyRuleVersion: '1.0.0'
    });
  }
  return { repo, executionId: started.execution.id };
}

describe('@ai-dlc/agents PullRequestAgent & SHA-Bound Approval Gate (TC-801-A)', () => {
  it('opens a Draft PR with traceability evidence, pauses at AWAITING_HUMAN_REVIEW, rejects stale SHA, and approves exact SHA', async () => {
    const store = new InMemoryGovernanceStore();
    const { repo, executionId } = await setupExecutionInAiReview(store);

    let liveState: LivePullRequestGovernanceState = {
      prNumber: 12,
      headSha: SHA_1,
      isDraft: true,
      mergeableState: 'clean',
      branchProtectionMergeable: true,
      ciChecksStatus: 'SUCCESS',
      reviews: [
        // Stale SHA_2 approval -> must be rejected!
        {
          reviewId: 1,
          reviewerNumericId: 501,
          reviewerLogin: 'lead-dev',
          reviewerType: 'User',
          decision: 'APPROVED',
          source: 'GITHUB_PR_REVIEW',
          commitSha: SHA_2,
          submittedAtIso: '2026-12-13T10:00:00.000Z'
        }
      ]
    };

    const githubClient: GitHubAppClientPort = {
      async createOrUpdateDraftPullRequest() {
        return {
          githubPrId: 1200,
          prNumber: 12,
          url: 'https://github.com/org/repo/pull/12',
          headSha: SHA_1,
          isDraft: true,
          state: 'OPEN',
          createdNew: true
        };
      },
      async postPrEvidenceComment() {
        return { commentId: 1 };
      },
      async getLivePullRequestGovernanceState() {
        return liveState;
      },
      async mergePullRequestWithShaLock() {
        return { merged: true, mergeCommitSha: 'f'.repeat(40), shaConflict: false, message: 'ok' };
      }
    };

    const jiraComments: string[] = [];
    const jiraClient: JiraClientPort = {
      async getIssue() {
        throw new Error('unused');
      },
      async postIdempotentComment(input) {
        jiraComments.push(input.body);
        return { posted: true, commentId: 'jc-1', correlationMarker: input.correlationMarker };
      },
      async transitionIssue(_k, t) {
        return { transitioned: true, transitionId: '1', targetStatusName: t };
      },
      async searchIssues() {
        return [];
      }
    };

    const prAgent = new PullRequestAgent({
      githubClient,
      jiraAgent: new JiraAgent({ jiraMcp: createJiraMcpServer({ jiraClient }) }),
      transitionRepo: repo
    });

    const opened = await prAgent.openDraftPrAndPauseForHumanReview({
      executionId,
      owner: 'org',
      repo: 'repo',
      baseBranch: 'main',
      title: 'feat(PROJ-801): add overdue filter',
      evidence: {
        jiraKey: 'PROJ-801',
        summary: 'Implemented overdue filter with tests',
        workingBranch: 'ai-dlc/PROJ-801-overdue-filter',
        headCommitSha: SHA_1,
        requirementContract: CONTRACT,
        criteriaVerification: [
          { acId: 'AC-01', verified: true, evidence: 'invoices.spec.ts passing' }
        ],
        qualityReport: PASSING_REPORT,
        coverageMetrics: {
          changedLinePct: 96,
          changedBranchPct: 90,
          changedFunctionPct: 100,
          criticalChangedLinePct: null,
          preChangeOverallLinePct: 80,
          postChangeOverallLinePct: 82
        },
        reviewerProvider: 'google',
        reviewerModelId: 'gemini-2.5-pro',
        advisories: []
      }
    });

    expect(opened.state).toBe('AWAITING_HUMAN_REVIEW');
    expect(opened.interrupt).toBe(true);
    expect(opened.evidenceMarkdown).toContain('Requirement Traceability Matrix');
    expect(opened.evidenceMarkdown).toContain(SHA_1);
    expect(jiraComments[0]).toContain('https://github.com/org/repo/pull/12');

    // Stale SHA review MUST stay blocked
    const staleEval = await prAgent.evaluateHumanApprovalGate({
      executionId,
      owner: 'org',
      repo: 'repo',
      prNumber: 12,
      executionHeadSha: SHA_1,
      githubAppBotUserId: 999,
      qualityReport: PASSING_REPORT
    });
    expect(staleEval.approved).toBe(false);
    expect(store.executions.get(executionId)?.status).toBe('AWAITING_HUMAN_REVIEW');

    // Exact SHA human approval -> transitions to APPROVED_FOR_MERGE with MergeAuthorizationToken!
    liveState = {
      ...liveState,
      reviews: [
        {
          reviewId: 2,
          reviewerNumericId: 501,
          reviewerLogin: 'lead-dev',
          reviewerType: 'User',
          decision: 'APPROVED',
          source: 'GITHUB_PR_REVIEW',
          commitSha: SHA_1,
          submittedAtIso: '2026-12-13T10:15:00.000Z'
        }
      ]
    };

    const validEval = await prAgent.evaluateHumanApprovalGate({
      executionId,
      owner: 'org',
      repo: 'repo',
      prNumber: 12,
      executionHeadSha: SHA_1,
      githubAppBotUserId: 999,
      qualityReport: PASSING_REPORT
    });
    expect(validEval.approved).toBe(true);
    if (validEval.approved) {
      expect(validEval.authorizationToken.approvedCommitSha).toBe(SHA_1);
    }
    expect(store.executions.get(executionId)?.status).toBe('APPROVED_FOR_MERGE');
    expect(verifyAuditHashChain(store.auditLogs).valid).toBe(true);
  });
});
