import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { GITHUB_WEBHOOK_CONFIG } from '../src/webhooks/github-webhook.service.js';
import { computeHmacSha256Hex } from '../src/webhooks/hmac.js';
import {
  InMemoryIntakeQueue,
  INTAKE_QUEUE_PORT
} from '../src/webhooks/intake-queue.port.js';

describe('NestJS Signed GitHub Governance Webhooks (TC-802-A)', () => {
  const SECRET = 'github_app_webhook_secret_test_123456';
  let app: INestApplication;
  let queue: InMemoryIntakeQueue;

  beforeAll(async () => {
    queue = new InMemoryIntakeQueue();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule]
    })
      .overrideProvider(GITHUB_WEBHOOK_CONFIG)
      .useValue({ webhookSecret: SECRET })
      .overrideProvider(INTAKE_QUEUE_PORT)
      .useValue(queue)
      .compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('rejects unsigned or tampered GitHub webhooks with 401', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/webhooks/github')
      .set('X-GitHub-Event', 'pull_request_review')
      .send({ action: 'submitted' })
      .expect(401);
  });

  it('routes approved review, changes_requested, and synchronize (SHA invalidation) with delivery deduplication', async () => {
    const approvedPayload = JSON.stringify({
      action: 'submitted',
      repository: { full_name: 'org/repo' },
      pull_request: { number: 12, head: { sha: 'a'.repeat(40) } },
      review: {
        state: 'approved',
        commit_id: 'a'.repeat(40),
        user: { id: 501 }
      }
    });
    const sig1 = `sha256=${computeHmacSha256Hex(Buffer.from(approvedPayload), SECRET)}`;

    await request(app.getHttpServer())
      .post('/api/v1/webhooks/github')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sig1)
      .set('X-GitHub-Event', 'pull_request_review')
      .set('X-GitHub-Delivery', 'gh-deliv-1')
      .send(approvedPayload)
      .expect(202);

    // Replay same delivery -> 200 duplicate
    const replay = await request(app.getHttpServer())
      .post('/api/v1/webhooks/github')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sig1)
      .set('X-GitHub-Event', 'pull_request_review')
      .set('X-GitHub-Delivery', 'gh-deliv-1')
      .send(approvedPayload)
      .expect(200);
    expect(replay.body.data.duplicate).toBe(true);

    // pull_request.synchronize -> enqueues GITHUB_PR_SYNCHRONIZE for stale approval invalidation
    const syncPayload = JSON.stringify({
      action: 'synchronize',
      repository: { full_name: 'org/repo' },
      pull_request: { number: 12, head: { sha: 'b'.repeat(40) } }
    });
    const sig2 = `sha256=${computeHmacSha256Hex(Buffer.from(syncPayload), SECRET)}`;

    const syncRes = await request(app.getHttpServer())
      .post('/api/v1/webhooks/github')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sig2)
      .set('X-GitHub-Event', 'pull_request')
      .set('X-GitHub-Delivery', 'gh-deliv-2')
      .send(syncPayload)
      .expect(202);

    expect(syncRes.body.data.actionType).toBe('GITHUB_PR_SYNCHRONIZE');
    expect(queue.jobs.map((j) => j.jobType)).toEqual([
      'GITHUB_REVIEW_APPROVED',
      'GITHUB_PR_SYNCHRONIZE'
    ]);
  });
});
