import type { CiChecksStatus, GitHubReviewRecord } from '@ai-dlc/shared';

export interface GitHubAppConfig {
  readonly appId: number;
  readonly privateKeyPem: string;
  readonly installationId: number;
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface CreateDraftPrInput {
  readonly owner: string;
  readonly repo: string;
  readonly headBranch: string;
  readonly baseBranch: string;
  readonly title: string;
  readonly body: string;
}

export interface GitHubPrSummary {
  readonly githubPrId: number;
  readonly prNumber: number;
  readonly url: string;
  readonly headSha: string;
  readonly isDraft: boolean;
  readonly state: 'OPEN' | 'MERGED' | 'CLOSED';
  readonly createdNew: boolean;
}

export interface LivePullRequestGovernanceState {
  readonly prNumber: number;
  readonly headSha: string;
  readonly isDraft: boolean;
  readonly mergeableState: string;
  readonly branchProtectionMergeable: boolean;
  readonly ciChecksStatus: CiChecksStatus;
  readonly reviews: ReadonlyArray<GitHubReviewRecord>;
}

export interface ShaLockedMergeResult {
  readonly merged: boolean;
  readonly mergeCommitSha: string | null;
  readonly shaConflict: boolean;
  readonly message: string;
}

/**
 * Least-privilege GitHub App client port.
 * GOVERNANCE INVARIANT: Intentionally OMITS approvePullRequest and updateBranchProtection.
 */
export interface GitHubAppClientPort {
  createOrUpdateDraftPullRequest(
    input: CreateDraftPrInput
  ): Promise<GitHubPrSummary>;
  postPrEvidenceComment(params: {
    owner: string;
    repo: string;
    prNumber: number;
    body: string;
  }): Promise<{ commentId: number }>;
  getLivePullRequestGovernanceState(params: {
    owner: string;
    repo: string;
    prNumber: number;
  }): Promise<LivePullRequestGovernanceState>;
  mergePullRequestWithShaLock(params: {
    owner: string;
    repo: string;
    prNumber: number;
    expectedHeadSha: string;
    commitTitle?: string;
    mergeMethod?: 'squash' | 'merge' | 'rebase';
  }): Promise<ShaLockedMergeResult>;
}
