import { createSign } from 'node:crypto';
import {
  type CiChecksStatus,
  ExternalIntegrationError,
  type GitHubReviewRecord
} from '@ai-dlc/shared';
import type {
  CreateDraftPrInput,
  GitHubAppClientPort,
  GitHubAppConfig,
  GitHubPrSummary,
  LivePullRequestGovernanceState,
  ShaLockedMergeResult
} from './types.js';

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

/**
 * Generates a short-lived RS256 GitHub App JWT (max 10 min lifetime per GitHub spec)
 * using Node's native `node:crypto` with zero external JWT dependencies.
 */
export function createGitHubAppJwt(
  appId: number,
  privateKeyPem: string,
  nowEpochSeconds = Math.floor(Date.now() / 1000)
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iat: nowEpochSeconds - 60,
      exp: nowEpochSeconds + 540,
      iss: String(appId)
    })
  );
  const signingInput = `${header}.${payload}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(privateKeyPem));
  return `${signingInput}.${signature}`;
}

export class GitHubAppClient implements GitHubAppClientPort {
  private readonly appId: number;
  private readonly privateKeyPem: string;
  private readonly installationId: number;
  private readonly apiBaseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private cachedToken: { token: string; expiresAtMs: number } | null = null;

  constructor(config: GitHubAppConfig) {
    if (!config.appId || !config.privateKeyPem || !config.installationId) {
      throw new Error(
        'GitHubAppClient requires appId, privateKeyPem, and installationId.'
      );
    }
    this.appId = config.appId;
    this.privateKeyPem = config.privateKeyPem;
    this.installationId = config.installationId;
    this.apiBaseUrl = (config.apiBaseUrl ?? 'https://api.github.com').replace(
      /\/+$/,
      ''
    );
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  public async getInstallationAccessToken(): Promise<string> {
    const now = Date.now();
    if (this.cachedToken && this.cachedToken.expiresAtMs - 60_000 > now) {
      return this.cachedToken.token;
    }

    const jwt = createGitHubAppJwt(this.appId, this.privateKeyPem);
    const response = await this.fetchImpl(
      `${this.apiBaseUrl}/app/installations/${this.installationId}/access_tokens`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${jwt}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28'
        }
      }
    );

    if (!response.ok) {
      throw new ExternalIntegrationError({
        provider: 'github',
        message: `Failed to exchange GitHub App installation token (HTTP ${response.status})`,
        statusCode: response.status,
        retryable: response.status >= 500 || response.status === 429
      });
    }

    const data = (await response.json()) as {
      token: string;
      expires_at: string;
    };
    this.cachedToken = {
      token: data.token,
      expiresAtMs: Date.parse(data.expires_at) || now + 50 * 60_000
    };
    return data.token;
  }

  public async createOrUpdateDraftPullRequest(
    input: CreateDraftPrInput
  ): Promise<GitHubPrSummary> {
    // Idempotency: adopt existing open PR for owner:headBranch if worker restarted mid-step
    const existingList = await this.authedJson<
      Array<{
        id: number;
        number: number;
        html_url: string;
        draft: boolean;
        state: string;
        head: { sha: string };
      }>
    >(
      `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls?head=${encodeURIComponent(`${input.owner}:${input.headBranch}`)}&state=open`,
      { method: 'GET' }
    );

    const existing = existingList[0];
    if (existing) {
      const updated = await this.authedJson<{
        id: number;
        number: number;
        html_url: string;
        draft: boolean;
        head: { sha: string };
      }>(
        `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls/${existing.number}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ title: input.title, body: input.body })
        }
      );

      return {
        githubPrId: updated.id,
        prNumber: updated.number,
        url: updated.html_url,
        headSha: updated.head.sha,
        isDraft: updated.draft,
        state: 'OPEN',
        createdNew: false
      };
    }

    const created = await this.authedJson<{
      id: number;
      number: number;
      html_url: string;
      draft: boolean;
      head: { sha: string };
    }>(
      `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls`,
      {
        method: 'POST',
        body: JSON.stringify({
          title: input.title,
          body: input.body,
          head: input.headBranch,
          base: input.baseBranch,
          draft: true
        })
      }
    );

    return {
      githubPrId: created.id,
      prNumber: created.number,
      url: created.html_url,
      headSha: created.head.sha,
      isDraft: created.draft,
      state: 'OPEN',
      createdNew: true
    };
  }

  public async postPrEvidenceComment(params: {
    owner: string;
    repo: string;
    prNumber: number;
    body: string;
  }): Promise<{ commentId: number }> {
    const created = await this.authedJson<{ id: number }>(
      `/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/issues/${params.prNumber}/comments`,
      {
        method: 'POST',
        body: JSON.stringify({ body: params.body })
      }
    );
    return { commentId: created.id };
  }

  public async getLivePullRequestGovernanceState(params: {
    owner: string;
    repo: string;
    prNumber: number;
  }): Promise<LivePullRequestGovernanceState> {
    const repoPath = `/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}`;
    const pr = await this.authedJson<{
      number: number;
      draft: boolean;
      mergeable_state?: string;
      head: { sha: string };
    }>(`${repoPath}/pulls/${params.prNumber}`, { method: 'GET' });

    const [rawReviews, checkRunsResp] = await Promise.all([
      this.authedJson<
        Array<{
          id: number;
          state: string;
          commit_id: string;
          submitted_at: string;
          user: { id: number; login: string; type: string };
        }>
      >(`${repoPath}/pulls/${params.prNumber}/reviews`, { method: 'GET' }),
      this.authedJson<{
        check_runs?: Array<{ status: string; conclusion: string | null }>;
      }>(`${repoPath}/commits/${pr.head.sha}/check-runs`, { method: 'GET' })
    ]);

    const reviews: GitHubReviewRecord[] = [];
    for (const r of rawReviews) {
      if (
        r.state === 'APPROVED' ||
        r.state === 'CHANGES_REQUESTED' ||
        r.state === 'DISMISSED'
      ) {
        reviews.push({
          reviewId: r.id,
          reviewerNumericId: r.user.id,
          reviewerLogin: r.user.login,
          reviewerType: r.user.type === 'Bot' ? 'Bot' : 'User',
          decision: r.state,
          source: 'GITHUB_PR_REVIEW',
          commitSha: r.commit_id,
          submittedAtIso: r.submitted_at
        });
      }
    }

    const runs = checkRunsResp.check_runs ?? [];
    let ciChecksStatus: CiChecksStatus = 'SUCCESS';
    if (runs.some((c) => c.status !== 'completed')) {
      ciChecksStatus = 'PENDING';
    } else if (
      runs.some(
        (c) =>
          c.conclusion !== 'success' &&
          c.conclusion !== 'neutral' &&
          c.conclusion !== 'skipped'
      )
    ) {
      ciChecksStatus = 'FAILURE';
    }

    const mergeableState = pr.mergeable_state ?? 'unknown';
    const branchProtectionMergeable =
      mergeableState === 'clean' || mergeableState === 'has_hooks';

    return {
      prNumber: pr.number,
      headSha: pr.head.sha,
      isDraft: pr.draft,
      mergeableState,
      branchProtectionMergeable,
      ciChecksStatus,
      reviews
    };
  }

  public async mergePullRequestWithShaLock(params: {
    owner: string;
    repo: string;
    prNumber: number;
    expectedHeadSha: string;
    commitTitle?: string;
    mergeMethod?: 'squash' | 'merge' | 'rebase';
  }): Promise<ShaLockedMergeResult> {
    const token = await this.getInstallationAccessToken();
    const url = `${this.apiBaseUrl}/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/pulls/${params.prNumber}/merge`;
    const response = await this.fetchImpl(url, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28'
      },
      body: JSON.stringify({
        sha: params.expectedHeadSha,
        commit_title: params.commitTitle,
        merge_method: params.mergeMethod ?? 'squash'
      })
    });

    const data = (await response.json()) as {
      merged?: boolean;
      sha?: string;
      message?: string;
    };

    if (response.status === 409) {
      return {
        merged: false,
        mergeCommitSha: null,
        shaConflict: true,
        message:
          data.message ??
          'GitHub rejected merge due to PR head SHA mismatch (409 Conflict)'
      };
    }

    if (!response.ok) {
      throw new ExternalIntegrationError({
        provider: 'github',
        message: `GitHub merge failed (HTTP ${response.status}): ${data.message ?? 'unknown'}`,
        statusCode: response.status,
        retryable: response.status >= 500
      });
    }

    return {
      merged: Boolean(data.merged),
      mergeCommitSha: data.sha ?? null,
      shaConflict: false,
      message: data.message ?? 'Pull request merged'
    };
  }

  private async authedJson<T>(
    path: string,
    init: { method: string; body?: string }
  ): Promise<T> {
    const token = await this.getInstallationAccessToken();
    const response = await this.fetchImpl(`${this.apiBaseUrl}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(init.body ? { 'Content-Type': 'application/json' } : {})
      },
      body: init.body
    });

    if (!response.ok) {
      throw new ExternalIntegrationError({
        provider: 'github',
        message: `GitHub API ${init.method} ${path} failed with HTTP ${response.status}`,
        statusCode: response.status,
        retryable: response.status >= 500 || response.status === 429
      });
    }

    return (await response.json()) as T;
  }
}
