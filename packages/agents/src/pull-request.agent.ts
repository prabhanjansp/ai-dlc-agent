import type { ExecutionTransitionRepository } from '@ai-dlc/database';
import type {
  GitHubAppClientPort,
  GitHubPrSummary
} from '@ai-dlc/integrations';
import {
  assertStateTransition,
  assertToolCallAuthorized,
  evaluateMergeEligibility,
  type MergeAuthorizationToken,
  POLICY_RULE_VERSION
} from '@ai-dlc/policy-engine';
import type { QualityReportSummary } from '@ai-dlc/shared';
import {
  type PrEvidenceInput,
  renderPullRequestEvidenceMarkdown
} from '@ai-dlc/skills';
import type { JiraAgent } from './jira.agent.js';

export interface OpenDraftPrResult {
  readonly state: 'AWAITING_HUMAN_REVIEW';
  readonly interrupt: true;
  readonly pr: GitHubPrSummary;
  readonly evidenceMarkdown: string;
}

export type HumanApprovalEvaluationOutcome =
  | {
      readonly approved: true;
      readonly state: 'APPROVED_FOR_MERGE';
      readonly authorizationToken: MergeAuthorizationToken;
    }
  | {
      readonly approved: false;
      readonly state: 'AWAITING_HUMAN_REVIEW';
      readonly reasons: ReadonlyArray<string>;
    };

export type ShaLockedMergeExecutionOutcome =
  | {
      readonly outcome: 'MERGED';
      readonly state: 'POST_MERGE_VERIFY';
      readonly mergeCommitSha: string;
    }
  | {
      readonly outcome: 'SHA_CONFLICT' | 'REVERTED_TO_AWAITING_REVIEW';
      readonly state: 'AWAITING_HUMAN_REVIEW';
      readonly reasons: ReadonlyArray<string>;
    }
  | {
      readonly outcome: 'FAILED';
      readonly state: 'FAILED';
      readonly reasons: ReadonlyArray<string>;
    };

export type PostMergeVerificationOutcome =
  | {
      readonly verified: true;
      readonly state: 'DOCUMENTING';
      readonly mergeCommitSha: string;
      readonly summary: string;
    }
  | {
      readonly verified: false;
      readonly state: 'FAILED';
      readonly summary: string;
    };

export class PullRequestAgent {
  private readonly githubClient: GitHubAppClientPort;
  private readonly jiraAgent: JiraAgent;
  private readonly transitionRepo: ExecutionTransitionRepository;

  constructor(deps: {
    readonly githubClient: GitHubAppClientPort;
    readonly jiraAgent: JiraAgent;
    readonly transitionRepo: ExecutionTransitionRepository;
  }) {
    this.githubClient = deps.githubClient;
    this.jiraAgent = deps.jiraAgent;
    this.transitionRepo = deps.transitionRepo;
  }

  public async openDraftPrAndPauseForHumanReview(params: {
    readonly executionId: string;
    readonly owner: string;
    readonly repo: string;
    readonly baseBranch: string;
    readonly title: string;
    readonly evidence: PrEvidenceInput;
  }): Promise<OpenDraftPrResult> {
    assertStateTransition('AI_REVIEW', 'PR_CREATED', {
      aiReviewVerdict: params.evidence.qualityReport.aiReviewVerdict,
      overallGatePassed: params.evidence.qualityReport.overallGatePassed
    });

    const evidenceMarkdown = renderPullRequestEvidenceMarkdown(params.evidence);
    const pr = await this.githubClient.createOrUpdateDraftPullRequest({
      owner: params.owner,
      repo: params.repo,
      headBranch: params.evidence.workingBranch,
      baseBranch: params.baseBranch,
      title: params.title,
      body: evidenceMarkdown
    });

    const { event } = await this.transitionRepo.recordTransition({
      executionId: params.executionId,
      expectedFromState: 'AI_REVIEW',
      toState: 'PR_CREATED',
      actorType: 'AGENT',
      actorId: 'PR_MANAGEMENT',
      policyRuleVersion: POLICY_RULE_VERSION,
      headCommitSha: pr.headSha,
      payload: { prNumber: pr.prNumber, prUrl: pr.url, isDraft: pr.isDraft }
    });

    await this.jiraAgent.postStatusUpdate({
      executionId: params.executionId,
      issueKey: params.evidence.jiraKey,
      workflowState: 'PR_CREATED',
      message: `Draft Pull Request #${pr.prNumber} opened for human review on commit \`${pr.headSha}\`: ${pr.url}`,
      sequenceNo: event.sequenceNo
    });

    assertStateTransition('PR_CREATED', 'AWAITING_HUMAN_REVIEW', {
      draftPrCreated: true
    });
    await this.transitionRepo.recordTransition({
      executionId: params.executionId,
      expectedFromState: 'PR_CREATED',
      toState: 'AWAITING_HUMAN_REVIEW',
      actorType: 'ORCHESTRATOR',
      actorId: 'human-review-interrupt',
      policyRuleVersion: POLICY_RULE_VERSION,
      headCommitSha: pr.headSha,
      payload: { prNumber: pr.prNumber }
    });

    return {
      state: 'AWAITING_HUMAN_REVIEW',
      interrupt: true,
      pr,
      evidenceMarkdown
    };
  }

  /**
   * Re-fetches LIVE PR head.sha, human reviews, and CI checks directly from GitHub
   * and evaluates all 6 SHA-bound merge gate invariants via PolicyEngine.
   */
  public async evaluateHumanApprovalGate(params: {
    readonly executionId: string;
    readonly owner: string;
    readonly repo: string;
    readonly prNumber: number;
    readonly executionHeadSha: string;
    readonly githubAppBotUserId: number;
    readonly authorizedReviewerGithubIds?: number[];
    readonly qualityReport: QualityReportSummary;
    readonly requireSecondaryDashboardConfirm?: boolean;
    readonly secondaryDashboardConfirmedSha?: string | null;
  }): Promise<HumanApprovalEvaluationOutcome> {
    const live = await this.githubClient.getLivePullRequestGovernanceState({
      owner: params.owner,
      repo: params.repo,
      prNumber: params.prNumber
    });

    const eligibility = evaluateMergeEligibility({
      prNumber: params.prNumber,
      livePrHeadSha: live.headSha,
      executionHeadSha: params.executionHeadSha,
      githubAppBotUserId: params.githubAppBotUserId,
      authorizedReviewerGithubIds: params.authorizedReviewerGithubIds,
      reviews: [...live.reviews],
      ciChecksStatus: live.ciChecksStatus,
      branchProtectionMergeable: live.branchProtectionMergeable,
      qualityReport: params.qualityReport,
      requireSecondaryDashboardConfirm:
        params.requireSecondaryDashboardConfirm ?? false,
      secondaryDashboardConfirmedSha:
        params.secondaryDashboardConfirmedSha ?? null
    });

    if (!eligibility.allowed) {
      return {
        approved: false,
        state: 'AWAITING_HUMAN_REVIEW',
        reasons: eligibility.reasons
      };
    }

    assertStateTransition('AWAITING_HUMAN_REVIEW', 'APPROVED_FOR_MERGE', {
      mergeAuthorizedByPolicy: true
    });
    await this.transitionRepo.recordTransition({
      executionId: params.executionId,
      expectedFromState: 'AWAITING_HUMAN_REVIEW',
      toState: 'APPROVED_FOR_MERGE',
      actorType: 'POLICY_ENGINE',
      actorId: 'sha-bound-merge-gate',
      policyRuleVersion: POLICY_RULE_VERSION,
      headCommitSha: live.headSha,
      payload: {
        prNumber: params.prNumber,
        approvedCommitSha: eligibility.authorizationToken.approvedCommitSha,
        approvingReviewerIds: eligibility.authorizationToken.approvingReviewerIds
      }
    });

    return {
      approved: true,
      state: 'APPROVED_FOR_MERGE',
      authorizationToken: eligibility.authorizationToken
    };
  }

  /**
   * Executes an atomic SHA-locked merge (APPROVED_FOR_MERGE -> MERGING -> POST_MERGE_VERIFY).
   * Re-verifies live GitHub governance invariants right before calling GitHub's PUT /merge?sha=...
   * and reverts cleanly to AWAITING_HUMAN_REVIEW if a concurrent push causes a 409 SHA conflict.
   */
  public async executeShaLockedMerge(params: {
    readonly executionId: string;
    readonly jiraKey: string;
    readonly owner: string;
    readonly repo: string;
    readonly prNumber: number;
    readonly authorizationToken: MergeAuthorizationToken;
    readonly executionHeadSha: string;
    readonly githubAppBotUserId: number;
    readonly authorizedReviewerGithubIds?: number[];
    readonly qualityReport: QualityReportSummary;
    readonly requireSecondaryDashboardConfirm?: boolean;
    readonly secondaryDashboardConfirmedSha?: string | null;
    readonly commitTitle?: string;
    readonly mergeMethod?: 'squash' | 'merge' | 'rebase';
  }): Promise<ShaLockedMergeExecutionOutcome> {
    const live = await this.githubClient.getLivePullRequestGovernanceState({
      owner: params.owner,
      repo: params.repo,
      prNumber: params.prNumber
    });

    const recheck = evaluateMergeEligibility({
      prNumber: params.prNumber,
      livePrHeadSha: live.headSha,
      executionHeadSha: params.executionHeadSha,
      githubAppBotUserId: params.githubAppBotUserId,
      authorizedReviewerGithubIds: params.authorizedReviewerGithubIds,
      reviews: [...live.reviews],
      ciChecksStatus: live.ciChecksStatus,
      branchProtectionMergeable: live.branchProtectionMergeable,
      qualityReport: params.qualityReport,
      requireSecondaryDashboardConfirm:
        params.requireSecondaryDashboardConfirm ?? false,
      secondaryDashboardConfirmedSha:
        params.secondaryDashboardConfirmedSha ?? null
    });

    if (
      !recheck.allowed ||
      recheck.authorizationToken.approvedCommitSha !==
        params.authorizationToken.approvedCommitSha
    ) {
      const reasons = !recheck.allowed
        ? recheck.reasons
        : [
            `Approved commit SHA drifted before merge (token: ${params.authorizationToken.approvedCommitSha}, live: ${recheck.authorizationToken.approvedCommitSha})`
          ];

      assertStateTransition('APPROVED_FOR_MERGE', 'AWAITING_HUMAN_REVIEW');
      await this.transitionRepo.recordTransition({
        executionId: params.executionId,
        expectedFromState: 'APPROVED_FOR_MERGE',
        toState: 'AWAITING_HUMAN_REVIEW',
        actorType: 'POLICY_ENGINE',
        actorId: 'pre-merge-live-recheck',
        policyRuleVersion: POLICY_RULE_VERSION,
        headCommitSha: live.headSha,
        payload: { prNumber: params.prNumber, reasons }
      });

      return {
        outcome: 'REVERTED_TO_AWAITING_REVIEW',
        state: 'AWAITING_HUMAN_REVIEW',
        reasons
      };
    }

    assertStateTransition('APPROVED_FOR_MERGE', 'MERGING', {
      mergeAuthorizedByPolicy: true
    });
    await this.transitionRepo.recordTransition({
      executionId: params.executionId,
      expectedFromState: 'APPROVED_FOR_MERGE',
      toState: 'MERGING',
      actorType: 'AGENT',
      actorId: 'PR_MANAGEMENT',
      policyRuleVersion: POLICY_RULE_VERSION,
      headCommitSha: params.authorizationToken.approvedCommitSha,
      payload: {
        prNumber: params.prNumber,
        approvedCommitSha: params.authorizationToken.approvedCommitSha,
        approvingReviewerIds: params.authorizationToken.approvingReviewerIds
      }
    });

    assertToolCallAuthorized({
      agentRole: 'PR_MANAGEMENT',
      workflowState: 'MERGING',
      toolName: 'github.mergePullRequest',
      hasValidMergeAuthorizationToken: true
    });

    const mergeResult = await this.githubClient.mergePullRequestWithShaLock({
      owner: params.owner,
      repo: params.repo,
      prNumber: params.prNumber,
      expectedHeadSha: params.authorizationToken.approvedCommitSha,
      commitTitle: params.commitTitle,
      mergeMethod: params.mergeMethod ?? 'squash'
    });

    if (mergeResult.shaConflict) {
      assertStateTransition('MERGING', 'AWAITING_HUMAN_REVIEW', {
        mergeShaConflict: true
      });
      const { event } = await this.transitionRepo.recordTransition({
        executionId: params.executionId,
        expectedFromState: 'MERGING',
        toState: 'AWAITING_HUMAN_REVIEW',
        actorType: 'POLICY_ENGINE',
        actorId: 'github-sha-lock-409',
        policyRuleVersion: POLICY_RULE_VERSION,
        headCommitSha: params.authorizationToken.approvedCommitSha,
        payload: {
          prNumber: params.prNumber,
          shaConflict: true,
          message: mergeResult.message
        }
      });

      await this.jiraAgent.postStatusUpdate({
        executionId: params.executionId,
        issueKey: params.jiraKey,
        workflowState: 'AWAITING_HUMAN_REVIEW',
        message: `Merge of PR #${params.prNumber} was aborted by GitHub SHA lock (409 Conflict) because new commits were pushed after approval. Fresh human review is required.`,
        sequenceNo: event.sequenceNo
      });

      return {
        outcome: 'SHA_CONFLICT',
        state: 'AWAITING_HUMAN_REVIEW',
        reasons: [mergeResult.message]
      };
    }

    if (!mergeResult.merged || !mergeResult.mergeCommitSha) {
      assertStateTransition('MERGING', 'FAILED');
      await this.transitionRepo.recordTransition({
        executionId: params.executionId,
        expectedFromState: 'MERGING',
        toState: 'FAILED',
        actorType: 'AGENT',
        actorId: 'PR_MANAGEMENT',
        policyRuleVersion: POLICY_RULE_VERSION,
        headCommitSha: params.authorizationToken.approvedCommitSha,
        payload: {
          prNumber: params.prNumber,
          message: mergeResult.message
        }
      });

      return {
        outcome: 'FAILED',
        state: 'FAILED',
        reasons: [mergeResult.message]
      };
    }

    assertStateTransition('MERGING', 'POST_MERGE_VERIFY', {
      mergeSucceeded: true
    });
    await this.transitionRepo.recordTransition({
      executionId: params.executionId,
      expectedFromState: 'MERGING',
      toState: 'POST_MERGE_VERIFY',
      actorType: 'AGENT',
      actorId: 'PR_MANAGEMENT',
      policyRuleVersion: POLICY_RULE_VERSION,
      headCommitSha: mergeResult.mergeCommitSha,
      payload: {
        prNumber: params.prNumber,
        mergeCommitSha: mergeResult.mergeCommitSha
      }
    });

    return {
      outcome: 'MERGED',
      state: 'POST_MERGE_VERIFY',
      mergeCommitSha: mergeResult.mergeCommitSha
    };
  }

  /**
   * Executes post-merge verification on the merged commit SHA and transitions
   * POST_MERGE_VERIFY -> DOCUMENTING (or FAILED on verification failure).
   */
  public async verifyPostMergeAndAdvanceToDocumenting(params: {
    readonly executionId: string;
    readonly prNumber: number;
    readonly mergeCommitSha: string;
    readonly verifyBaseBranch: (input: {
      readonly mergeCommitSha: string;
      readonly prNumber: number;
    }) => Promise<{ readonly verified: boolean; readonly summary: string }>;
  }): Promise<PostMergeVerificationOutcome> {
    const verification = await params.verifyBaseBranch({
      mergeCommitSha: params.mergeCommitSha,
      prNumber: params.prNumber
    });

    if (!verification.verified) {
      assertStateTransition('POST_MERGE_VERIFY', 'FAILED');
      await this.transitionRepo.recordTransition({
        executionId: params.executionId,
        expectedFromState: 'POST_MERGE_VERIFY',
        toState: 'FAILED',
        actorType: 'ORCHESTRATOR',
        actorId: 'post-merge-verifier',
        policyRuleVersion: POLICY_RULE_VERSION,
        headCommitSha: params.mergeCommitSha,
        payload: {
          prNumber: params.prNumber,
          mergeCommitSha: params.mergeCommitSha,
          summary: verification.summary
        }
      });

      return {
        verified: false,
        state: 'FAILED',
        summary: verification.summary
      };
    }

    assertStateTransition('POST_MERGE_VERIFY', 'DOCUMENTING', {
      postMergeVerified: true
    });
    await this.transitionRepo.recordTransition({
      executionId: params.executionId,
      expectedFromState: 'POST_MERGE_VERIFY',
      toState: 'DOCUMENTING',
      actorType: 'ORCHESTRATOR',
      actorId: 'post-merge-verifier',
      policyRuleVersion: POLICY_RULE_VERSION,
      headCommitSha: params.mergeCommitSha,
      payload: {
        prNumber: params.prNumber,
        mergeCommitSha: params.mergeCommitSha,
        summary: verification.summary
      }
    });

    return {
      verified: true,
      state: 'DOCUMENTING',
      mergeCommitSha: params.mergeCommitSha,
      summary: verification.summary
    };
  }
}
