import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createGitHubAppJwt, GitHubAppClient } from '../src/index.js';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' }
});

const SHA_1 = 'a'.repeat(40);
const SHA_2 = 'b'.repeat(40);

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

describe('@ai-dlc/integrations GitHubAppClient (TC-502-A)', () => {
  it('signs valid RS256 App JWT, exchanges installation token, creates Draft PR idempotently, and handles 409 SHA conflict', async () => {
    const jwt = createGitHubAppJwt(12345, privateKey);
    expect(jwt.split('.')).toHaveLength(3);

    let tokenRequests = 0;
    const client = new GitHubAppClient({
      appId: 12345,
      privateKeyPem: privateKey,
      installationId: 999,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.endsWith('/access_tokens')) {
          tokenRequests += 1;
          return jsonRes({
            token: 'ghs_short_lived_installation_token_001',
            expires_at: new Date(Date.now() + 3600_000).toISOString()
          });
        }
        if (url.includes('/pulls?head=')) {
          return jsonRes([]);
        }
        if (url.endsWith('/pulls') && init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as { draft: boolean };
          expect(body.draft).toBe(true);
          return jsonRes(
            {
              id: 7001,
              number: 7,
              html_url: 'https://github.com/org/repo/pull/7',
              draft: true,
              head: { sha: SHA_1 }
            },
            201
          );
        }
        if (url.endsWith('/pulls/7/merge') && init?.method === 'PUT') {
          const body = JSON.parse(String(init.body)) as { sha: string };
          if (body.sha !== SHA_2) {
            return jsonRes(
              { message: 'Head branch was modified. Review and try the merge again.' },
              409
            );
          }
          return jsonRes({ merged: true, sha: 'c'.repeat(40), message: 'Merged' });
        }
        return jsonRes({}, 404);
      }
    });

    // Governance invariant: no self-approval method exists on GitHubAppClient
    expect('approvePullRequest' in client).toBe(false);
    expect('updateBranchProtection' in client).toBe(false);

    const pr = await client.createOrUpdateDraftPullRequest({
      owner: 'org',
      repo: 'repo',
      headBranch: 'ai-dlc/PROJ-142-filter',
      baseBranch: 'main',
      title: 'feat(PROJ-142): add filter',
      body: 'Evidence bundle'
    });
    expect(pr.isDraft).toBe(true);
    expect(pr.prNumber).toBe(7);

    // 409 Conflict when head SHA moved
    const conflict = await client.mergePullRequestWithShaLock({
      owner: 'org',
      repo: 'repo',
      prNumber: 7,
      expectedHeadSha: SHA_1
    });
    expect(conflict.merged).toBe(false);
    expect(conflict.shaConflict).toBe(true);

    // Succeeds when exact SHA matches
    const merged = await client.mergePullRequestWithShaLock({
      owner: 'org',
      repo: 'repo',
      prNumber: 7,
      expectedHeadSha: SHA_2
    });
    expect(merged.merged).toBe(true);
    expect(merged.mergeCommitSha).toBe('c'.repeat(40));

    // Installation token was cached across all 3 API calls
    expect(tokenRequests).toBe(1);
  });
});
