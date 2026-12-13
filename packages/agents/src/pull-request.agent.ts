import type { ExecutionTransitionRepository } from '@ai-dlc/database';
import type {
  GitHubAppClientPort,
  GitHubPrSummary
} from '@ai-dlc/integrations';
import {
  assertStateTransition,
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
}
