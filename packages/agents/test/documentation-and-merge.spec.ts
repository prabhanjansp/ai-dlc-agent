import { describe, expect, it, vi } from 'vitest';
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
import type { MergeAuthorizationToken } from '@ai-dlc/policy-engine';
import type { QualityReportSummary } from '@ai-dlc/shared';
import {
  DocumentationAgent,
  JiraAgent,
  PullRequestAgent
} from '../src/index.js';

const HEAD_SHA = 'a'.repeat(40);
const DRIFT_SHA = 'b'.repeat(40);
const MERGE_SHA = 'f'.repeat(40);

const PASSING_REPORT: QualityReportSummary = {
  commitSha: HEAD_SHA,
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

const AUTH_TOKEN: MergeAuthorizationToken = {
  prNumber: 42,
  approvedCommitSha: HEAD_SHA,
  approvingReviewerIds: [701],
  issuedAtIso: '2026-12-13T12:00:00.000Z',
  policyRuleVersion: '1.0.0',
  digest: 'test-digest'
};

async function setupExecutionApprovedForMerge(store: InMemoryGovernanceStore) {
  const repo = new ExecutionTransitionRepository(store);
  const started = await repo.startExecution({
    jiraTicketId: 'ticket-901',
    repositoryId: 'repo-1',
    triggerSource: 'JIRA_WEBHOOK',
    baseBranch: 'main',
    traceId: 'trace-901',
    actorType: 'WEBHOOK',
    actorId: 'jira-webhook',
    policyRuleVersion: '1.0.0'
  });

  const path = [
    ['RECEIVED', 'CLASSIFYING'],
    ['CLASSIFYING', 'VALIDATING'],
    ['VALIDATING', 'ANALYZING'],
    ['ANALYZING', 'PLANNING'],
    ['PLANNING', 'BRANCH_CREATED'],
    ['BRANCH_CREATED', 'DEVELOPING'],
    ['DEVELOPING', 'TESTING'],
    ['TESTING', 'QUALITY_CHECK'],
    ['QUALITY_CHECK', 'SECURITY_REVIEW'],
    ['SECURITY_REVIEW', 'AI_REVIEW'],
    ['AI_REVIEW', 'PR_CREATED'],
    ['PR_CREATED', 'AWAITING_HUMAN_REVIEW'],
    ['AWAITING_HUMAN_REVIEW', 'APPROVED_FOR_MERGE']
  ] as const;

  for (const [from, to] of path) {
    await repo.recordTransition({
      executionId: started.execution.id,
      expectedFromState: from,
      toState: to,
      actorType: 'ORCHESTRATOR',
      actorId: 'setup',
      policyRuleVersion: '1.0.0',
      headCommitSha: HEAD_SHA
    });
  }

  return { repo, executionId: started.execution.id };
}

function makeLiveState(headSha = HEAD_SHA): LivePullRequestGovernanceState {
  return {
    prNumber: 42,
    headSha,
    isDraft: false,
    mergeableState: 'clean',
    branchProtectionMergeable: true,
    ciChecksStatus: 'SUCCESS',
    reviews: [
      {
        reviewId: 10,
        reviewerNumericId: 701,
        reviewerLogin: 'staff-eng',
        reviewerType: 'User',
        decision: 'APPROVED',
        source: 'GITHUB_PR_REVIEW',
        commitSha: HEAD_SHA,
        submittedAtIso: '2026-12-13T11:55:00.000Z'
      }
    ]
  };
}

describe('@ai-dlc/agents Phase 9: Atomic Merge, Post-Merge Verify & DocumentationAgent (AIDLC-901)', () => {
  it('merges with SHA lock, verifies post-merge, generates RELEASE_DOCUMENTATION, closes Jira, cleans up sandbox, and completes execution', async () => {
    const store = new InMemoryGovernanceStore();
    const { repo, executionId } = await setupExecutionApprovedForMerge(store);

    const postedComments: Array<{ issueKey: string; body: string; marker: string }> = [];
    const transitions: Array<{ issueKey: string; target: string }> = [];

    const jiraClient: JiraClientPort = {
      async getIssue() {
        throw new Error('unused');
      },
      async postIdempotentComment(input) {
        postedComments.push({
          issueKey: input.issueKey,
          body: input.body,
          marker: input.correlationMarker
        });
        return {
          posted: true,
          commentId: `c-${postedComments.length}`,
          correlationMarker: input.correlationMarker
        };
      },
      async getTransitions() {
        return [{ id: '31', name: 'Done', targetStatusName: 'Done' }];
      },
      async transitionIssue(issueKey, targetStatusName) {
        transitions.push({ issueKey, target: targetStatusName });
        return { transitioned: true, transitionId: '31', targetStatusName };
      },
      async searchIssues() {
        return [];
      }
    };

    const githubClient: GitHubAppClientPort = {
      async createOrUpdateDraftPullRequest() {
        throw new Error('unused');
      },
      async postPrEvidenceComment() {
        return { commentId: 1 };
      },
      async getLivePullRequestGovernanceState() {
        return makeLiveState(HEAD_SHA);
      },
      async mergePullRequestWithShaLock(params) {
        expect(params.expectedHeadSha).toBe(HEAD_SHA);
        return {
          merged: true,
          mergeCommitSha: MERGE_SHA,
          shaConflict: false,
          message: 'Pull Request successfully merged'
        };
      }
    };

    const jiraMcp = createJiraMcpServer({ jiraClient });
    const jiraAgent = new JiraAgent({ jiraMcp });
    const prAgent = new PullRequestAgent({
      githubClient,
      jiraAgent,
      transitionRepo: repo
    });
    const docAgent = new DocumentationAgent({
      jiraMcp,
      transitionRepo: repo
    });

    const mergeOutcome = await prAgent.executeShaLockedMerge({
      executionId,
      jiraKey: 'PROJ-901',
      owner: 'org',
      repo: 'app',
      prNumber: 42,
      authorizationToken: AUTH_TOKEN,
      executionHeadSha: HEAD_SHA,
      githubAppBotUserId: 9999,
      qualityReport: PASSING_REPORT
    });
    expect(mergeOutcome).toEqual({
      outcome: 'MERGED',
      state: 'POST_MERGE_VERIFY',
      mergeCommitSha: MERGE_SHA
    });

    const verifyOutcome = await prAgent.verifyPostMergeAndAdvanceToDocumenting({
      executionId,
      prNumber: 42,
      mergeCommitSha: MERGE_SHA,
      verifyBaseBranch: async ({ mergeCommitSha }) => ({
        verified: mergeCommitSha === MERGE_SHA,
        summary: 'Main branch CI checks and smoke tests passed'
      })
    });
    expect(verifyOutcome).toEqual({
      verified: true,
      state: 'DOCUMENTING',
      mergeCommitSha: MERGE_SHA,
      summary: 'Main branch CI checks and smoke tests passed'
    });

    const cleanupSandbox = vi.fn(async () => undefined);
    const closure = await docAgent.finalizeDocumentationAndCloseJira({
      documentation: {
        jiraKey: 'PROJ-901',
        jiraTitle: 'Add invoice export endpoint',
        executionId,
        prNumber: 42,
        prUrl: 'https://github.com/org/app/pull/42',
        baseBranch: 'main',
        mergeCommitSha: MERGE_SHA,
        approvingReviewerIds: [701],
        changedFiles: ['src/invoices/export.ts', 'test/export.spec.ts'],
        acceptanceCriteria: [
          { id: 'AC-01', text: 'Exports CSV of filtered invoices', verified: true }
        ],
        qualityReport: PASSING_REPORT,
        postMergeVerificationSummary: verifyOutcome.summary
      },
      targetJiraStatusName: 'Done',
      cleanupSandbox
    });

    expect(closure.state).toBe('COMPLETED');
    expect(closure.artifactType).toBe('RELEASE_DOCUMENTATION');
    expect(closure.documentationMarkdown).toContain(MERGE_SHA);
    expect(closure.documentationMarkdown).toContain('AC-01');
    expect(closure.jiraTransitionedTo).toBe('Done');
    expect(closure.sandboxCleanedUp).toBe(true);
    expect(cleanupSandbox).toHaveBeenCalledTimes(1);
    expect(postedComments).toHaveLength(1);
    expect(postedComments[0]?.body).toContain(MERGE_SHA);
    expect(transitions).toEqual([{ issueKey: 'PROJ-901', target: 'Done' }]);

    expect(store.executions.get(executionId)?.status).toBe('COMPLETED');
    expect(verifyAuditHashChain(store.auditLogs).valid).toBe(true);
  });

  it('reverts MERGING -> AWAITING_HUMAN_REVIEW and notifies Jira on GitHub 409 SHA conflict race', async () => {
    const store = new InMemoryGovernanceStore();
    const { repo, executionId } = await setupExecutionApprovedForMerge(store);
    const postedComments: string[] = [];

    const jiraClient: JiraClientPort = {
      async getIssue() {
        throw new Error('unused');
      },
      async postIdempotentComment(input) {
        postedComments.push(input.body);
        return {
          posted: true,
          commentId: 'c-409',
          correlationMarker: input.correlationMarker
        };
      },
      async getTransitions() {
        return [];
      },
      async transitionIssue() {
        throw new Error('unused');
      },
      async searchIssues() {
        return [];
      }
    };

    const githubClient: GitHubAppClientPort = {
      async createOrUpdateDraftPullRequest() {
        throw new Error('unused');
      },
      async postPrEvidenceComment() {
        return { commentId: 1 };
      },
      async getLivePullRequestGovernanceState() {
        return makeLiveState(HEAD_SHA);
      },
      async mergePullRequestWithShaLock() {
        return {
          merged: false,
          mergeCommitSha: null,
          shaConflict: true,
          message: 'Head branch was modified. Review and try the merge again.'
        };
      }
    };

    const jiraMcp = createJiraMcpServer({ jiraClient });
    const prAgent = new PullRequestAgent({
      githubClient,
      jiraAgent: new JiraAgent({ jiraMcp }),
      transitionRepo: repo
    });

    const outcome = await prAgent.executeShaLockedMerge({
      executionId,
      jiraKey: 'PROJ-901',
      owner: 'org',
      repo: 'app',
      prNumber: 42,
      authorizationToken: AUTH_TOKEN,
      executionHeadSha: HEAD_SHA,
      githubAppBotUserId: 9999,
      qualityReport: PASSING_REPORT
    });

    expect(outcome.outcome).toBe('SHA_CONFLICT');
    expect(outcome.state).toBe('AWAITING_HUMAN_REVIEW');
    expect(store.executions.get(executionId)?.status).toBe(
      'AWAITING_HUMAN_REVIEW'
    );
    expect(postedComments[0]).toContain('409 Conflict');
    expect(verifyAuditHashChain(store.auditLogs).valid).toBe(true);
  });

  it('reverts APPROVED_FOR_MERGE -> AWAITING_HUMAN_REVIEW without calling merge API when live head SHA drifted', async () => {
    const store = new InMemoryGovernanceStore();
    const { repo, executionId } = await setupExecutionApprovedForMerge(store);
    const mergeSpy = vi.fn();

    const jiraClient: JiraClientPort = {
      async getIssue() {
        throw new Error('unused');
      },
      async postIdempotentComment(input) {
        return {
          posted: true,
          commentId: 'c-1',
          correlationMarker: input.correlationMarker
        };
      },
      async getTransitions() {
        return [];
      },
      async transitionIssue() {
        throw new Error('unused');
      },
      async searchIssues() {
        return [];
      }
    };

    const githubClient: GitHubAppClientPort = {
      async createOrUpdateDraftPullRequest() {
        throw new Error('unused');
      },
      async postPrEvidenceComment() {
        return { commentId: 1 };
      },
      async getLivePullRequestGovernanceState() {
        return makeLiveState(DRIFT_SHA);
      },
      mergePullRequestWithShaLock: mergeSpy
    };

    const jiraMcp = createJiraMcpServer({ jiraClient });
    const prAgent = new PullRequestAgent({
      githubClient,
      jiraAgent: new JiraAgent({ jiraMcp }),
      transitionRepo: repo
    });

    const outcome = await prAgent.executeShaLockedMerge({
      executionId,
      jiraKey: 'PROJ-901',
      owner: 'org',
      repo: 'app',
      prNumber: 42,
      authorizationToken: AUTH_TOKEN,
      executionHeadSha: HEAD_SHA,
      githubAppBotUserId: 9999,
      qualityReport: PASSING_REPORT
    });

    expect(outcome.outcome).toBe('REVERTED_TO_AWAITING_REVIEW');
    expect(outcome.state).toBe('AWAITING_HUMAN_REVIEW');
    expect(mergeSpy).not.toHaveBeenCalled();
    expect(store.executions.get(executionId)?.status).toBe(
      'AWAITING_HUMAN_REVIEW'
    );
  });

  it('transitions POST_MERGE_VERIFY -> FAILED when base branch verification fails', async () => {
    const store = new InMemoryGovernanceStore();
    const { repo, executionId } = await setupExecutionApprovedForMerge(store);

    await repo.recordTransition({
      executionId,
      expectedFromState: 'APPROVED_FOR_MERGE',
      toState: 'MERGING',
      actorType: 'AGENT',
      actorId: 'PR_MANAGEMENT',
      policyRuleVersion: '1.0.0'
    });
    await repo.recordTransition({
      executionId,
      expectedFromState: 'MERGING',
      toState: 'POST_MERGE_VERIFY',
      actorType: 'AGENT',
      actorId: 'PR_MANAGEMENT',
      policyRuleVersion: '1.0.0',
      headCommitSha: MERGE_SHA
    });

    const jiraMcp = createJiraMcpServer({
      jiraClient: {
        async getIssue() {
          throw new Error('unused');
        },
        async postIdempotentComment(input) {
          return {
            posted: true,
            commentId: 'c-1',
            correlationMarker: input.correlationMarker
          };
        },
        async getTransitions() {
          return [];
        },
        async transitionIssue() {
          throw new Error('unused');
        },
        async searchIssues() {
          return [];
        }
      }
    });

    const prAgent = new PullRequestAgent({
      githubClient: {
        async createOrUpdateDraftPullRequest() {
          throw new Error('unused');
        },
        async postPrEvidenceComment() {
          return { commentId: 1 };
        },
        async getLivePullRequestGovernanceState() {
          return makeLiveState(HEAD_SHA);
        },
        async mergePullRequestWithShaLock() {
          throw new Error('unused');
        }
      },
      jiraAgent: new JiraAgent({ jiraMcp }),
      transitionRepo: repo
    });

    const verifyOutcome = await prAgent.verifyPostMergeAndAdvanceToDocumenting({
      executionId,
      prNumber: 42,
      mergeCommitSha: MERGE_SHA,
      verifyBaseBranch: async () => ({
        verified: false,
        summary: 'Post-merge smoke suite failed on /health/ready'
      })
    });

    expect(verifyOutcome.verified).toBe(false);
    expect(verifyOutcome.state).toBe('FAILED');
    expect(store.executions.get(executionId)?.status).toBe('FAILED');
  });
});
