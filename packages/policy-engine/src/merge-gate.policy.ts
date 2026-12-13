import { createHash } from 'node:crypto';
import {
  type GitHubReviewRecord,
  type MergeEligibilityInput,
  MergeEligibilityInputSchema
} from '@ai-dlc/shared';
import { POLICY_RULE_VERSION } from './state-transition.policy.js';

export interface MergeAuthorizationToken {
  readonly prNumber: number;
  readonly approvedCommitSha: string;
  readonly approvingReviewerIds: ReadonlyArray<number>;
  readonly policyRuleVersion: string;
  readonly issuedAtIso: string;
  readonly digest: string;
}

export type MergeEligibilityResult =
  | {
      readonly allowed: true;
      readonly authorizationToken: MergeAuthorizationToken;
      readonly reasons: ReadonlyArray<string>;
    }
  | {
      readonly allowed: false;
      readonly authorizationToken: null;
      readonly reasons: ReadonlyArray<string>;
    };

/**
 * Deterministically evaluates all 6 mandatory SHA-bound Merge-Gate Invariants:
 * 1. Authorized human identity (not Bot, not GitHub App bot user ID, in authorized list if set)
 * 2. Latest non-comment review state per reviewer has >= 1 active APPROVED and 0 active CHANGES_REQUESTED
 * 3. Strict SHA binding: livePrHeadSha === executionHeadSha AND review.commitSha === livePrHeadSha
 * 4. Passing GitHub CI checks & branch protection mergeability
 * 5. Passing internal QualityReport bound to livePrHeadSha
 * 6. Optional secondary Dashboard confirmation bound to livePrHeadSha
 */
export function evaluateMergeEligibility(
  rawInput: MergeEligibilityInput
): MergeEligibilityResult {
  const input = MergeEligibilityInputSchema.parse(rawInput);
  const denialReasons: string[] = [];

  // Invariant 3a: Execution head SHA must match live GitHub PR head SHA
  if (input.livePrHeadSha !== input.executionHeadSha) {
    denialReasons.push(
      `Execution head SHA (${input.executionHeadSha}) diverges from live GitHub PR head SHA (${input.livePrHeadSha})`
    );
  }

  // Collapse chronological review stream to each human reviewer's latest review state
  const sortedReviews = [...input.reviews].sort((a, b) => {
    const timeDiff =
      Date.parse(a.submittedAtIso) - Date.parse(b.submittedAtIso);
    return timeDiff !== 0 ? timeDiff : a.reviewId - b.reviewId;
  });

  const latestByReviewer = new Map<number, GitHubReviewRecord>();
  for (const rev of sortedReviews) {
    // Invariant 1: Exclude Bot accounts and the AI-DLC GitHub App itself
    if (
      rev.reviewerType === 'Bot' ||
      rev.reviewerNumericId === input.githubAppBotUserId
    ) {
      continue;
    }
    latestByReviewer.set(rev.reviewerNumericId, rev);
  }

  const authorizedSet =
    input.authorizedReviewerGithubIds &&
    input.authorizedReviewerGithubIds.length > 0
      ? new Set(input.authorizedReviewerGithubIds)
      : null;

  const shaMatchedApprovers: number[] = [];
  let staleShaApprovalFound = false;

  for (const [reviewerId, latestReview] of latestByReviewer.entries()) {
    const isAuthorizedReviewer =
      authorizedSet === null || authorizedSet.has(reviewerId);

    // Invariant 2a: Any authorized reviewer currently requesting changes blocks merge
    if (
      isAuthorizedReviewer &&
      latestReview.decision === 'CHANGES_REQUESTED'
    ) {
      denialReasons.push(
        `Reviewer '${latestReview.reviewerLogin}' (${reviewerId}) has an active CHANGES_REQUESTED review`
      );
    }

    if (latestReview.decision === 'APPROVED') {
      if (!isAuthorizedReviewer) {
        continue;
      }
      // Invariant 3b: Approval commit SHA must match live PR head SHA character-for-character
      if (latestReview.commitSha === input.livePrHeadSha) {
        shaMatchedApprovers.push(reviewerId);
      } else {
        staleShaApprovalFound = true;
      }
    }
  }

  if (shaMatchedApprovers.length === 0) {
    if (staleShaApprovalFound) {
      denialReasons.push(
        `Human approval exists only for an older commit SHA; re-approval required for head SHA ${input.livePrHeadSha}`
      );
    } else {
      denialReasons.push(
        'At least one authorized human APPROVED review on GitHub is required'
      );
    }
  }

  // Invariant 4: External GitHub CI checks & branch protection
  if (input.ciChecksStatus !== 'SUCCESS') {
    denialReasons.push(
      `GitHub CI checks on ${input.livePrHeadSha} are '${input.ciChecksStatus}' (must be SUCCESS)`
    );
  }
  if (!input.branchProtectionMergeable) {
    denialReasons.push(
      'GitHub branch protection reports Pull Request is not yet mergeable'
    );
  }

  // Invariant 5: Internal Quality & Security report bound to exact livePrHeadSha
  if (!input.qualityReport) {
    denialReasons.push('Missing internal QualityReport for execution');
  } else {
    if (input.qualityReport.commitSha !== input.livePrHeadSha) {
      denialReasons.push(
        `Internal QualityReport commit SHA (${input.qualityReport.commitSha}) does not match live PR head SHA (${input.livePrHeadSha})`
      );
    }
    if (!input.qualityReport.overallGatePassed) {
      denialReasons.push(
        `Internal QualityReport for ${input.qualityReport.commitSha} has overallGatePassed=false`
      );
    }
  }

  // Invariant 6: Optional secondary Dashboard confirmation bound to exact livePrHeadSha
  if (input.requireSecondaryDashboardConfirm) {
    if (input.secondaryDashboardConfirmedSha !== input.livePrHeadSha) {
      denialReasons.push(
        `Secondary Dashboard approval confirmation is required for exact commit SHA ${input.livePrHeadSha}`
      );
    }
  }

  if (denialReasons.length > 0) {
    return {
      allowed: false,
      authorizationToken: null,
      reasons: denialReasons
    };
  }

  const issuedAtIso = new Date().toISOString();
  const digest = createHash('sha256')
    .update(
      `${input.prNumber}:${input.livePrHeadSha}:${shaMatchedApprovers.sort().join(',')}:${POLICY_RULE_VERSION}:${issuedAtIso}`
    )
    .digest('hex');

  return {
    allowed: true,
    authorizationToken: {
      prNumber: input.prNumber,
      approvedCommitSha: input.livePrHeadSha,
      approvingReviewerIds: shaMatchedApprovers,
      policyRuleVersion: POLICY_RULE_VERSION,
      issuedAtIso,
      digest
    },
    reasons: ['All 6 SHA-bound human approval and CI/quality invariants satisfied']
  };
}
