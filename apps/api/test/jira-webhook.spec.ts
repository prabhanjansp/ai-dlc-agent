import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatAgentCorrelationTag } from '@ai-dlc/integrations';
import { AppModule } from '../src/app.module.js';
import { computeHmacSha256Hex } from '../src/webhooks/hmac.js';
import {
  InMemoryIntakeQueue,
  INTAKE_QUEUE_PORT
} from '../src/webhooks/intake-queue.port.js';
import { JIRA_WEBHOOK_CONFIG } from '../src/webhooks/jira-webhook.service.js';

describe('NestJS Jira Signed Webhook Ingress & Health API (TC-202-A)', () => {
  const TEST_SECRET = 'jira_test_hmac_secret_0123456789abcdef';
  let app: INestApplication;
  let intakeQueue: InMemoryIntakeQueue;

  beforeAll(async () => {
    intakeQueue = new InMemoryIntakeQueue();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule]
    })
      .overrideProvider(JIRA_WEBHOOK_CONFIG)
      .useValue({
        webhookSecret: TEST_SECRET,
        triggerLabel: 'ai-dlc-ready',
        triggerAssigneeAccountId: 'bot-account-id'
      })
      .overrideProvider(INTAKE_QUEUE_PORT)
      .useValue(intakeQueue)
      .compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves /api/v1/health/live and /api/v1/health/ready', async () => {
    const live = await request(app.getHttpServer())
      .get('/api/v1/health/live')
      .expect(200);
    expect(live.body.status).toBe('ok');

    const ready = await request(app.getHttpServer())
      .get('/api/v1/health/ready')
      .expect(200);
    expect(ready.body.status).toBe('ready');
  });

  it('rejects missing or tampered HMAC signatures with 401 Unauthorized', async () => {
    const payload = JSON.stringify({
      webhookEvent: 'jira:issue_updated',
      issue: { id: '1', key: 'PROJ-1', fields: { labels: ['ai-dlc-ready'] } }
    });

    await request(app.getHttpServer())
      .post('/api/v1/webhooks/jira')
      .set('Content-Type', 'application/json')
      .send(payload)
      .expect(401);

    await request(app.getHttpServer())
      .post('/api/v1/webhooks/jira')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', `sha256=${'0'.repeat(64)}`)
      .send(payload)
      .expect(401);
  });

  it('accepts signed Jira intake webhook (202) and deduplicates replayed delivery IDs (200 duplicate)', async () => {
    const rawPayload = JSON.stringify({
      webhookEvent: 'jira:issue_updated',
      issue: {
        id: '10042',
        key: 'PROJ-142',
        fields: { labels: ['ai-dlc-ready'] }
      }
    });
    const sig = `sha256=${computeHmacSha256Hex(Buffer.from(rawPayload), TEST_SECRET)}`;

    const first = await request(app.getHttpServer())
      .post('/api/v1/webhooks/jira')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sig)
      .set('X-Atlassian-Webhook-Identifier', 'deliv-001')
      .send(rawPayload)
      .expect(202);

    expect(first.body.data.status).toBe('enqueued');
    expect(intakeQueue.jobs).toHaveLength(1);

    // Replay exact same delivery ID -> 200 duplicate, NO second job enqueued
    const replay = await request(app.getHttpServer())
      .post('/api/v1/webhooks/jira')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sig)
      .set('X-Atlassian-Webhook-Identifier', 'deliv-001')
      .send(rawPayload)
      .expect(200);

    expect(replay.body.data.duplicate).toBe(true);
    expect(intakeQueue.jobs).toHaveLength(1);
  });

  it('ignores bot self-authored Jira comments and enqueues human clarification replies', async () => {
    const botCommentPayload = JSON.stringify({
      webhookEvent: 'comment_created',
      issue: { id: '10042', key: 'PROJ-142' },
      comment: {
        id: 'c-bot-1',
        author: { accountId: 'bot-account-id' },
        body: `Clarification question\n${formatAgentCorrelationTag('exec=1:step=BLOCKED')}`
      }
    });
    const botSig = `sha256=${computeHmacSha256Hex(Buffer.from(botCommentPayload), TEST_SECRET)}`;

    const botRes = await request(app.getHttpServer())
      .post('/api/v1/webhooks/jira')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', botSig)
      .set('X-Atlassian-Webhook-Identifier', 'deliv-bot-comment')
      .send(botCommentPayload)
      .expect(200);

    expect(botRes.body.data).toEqual({
      status: 'ignored',
      reason: 'AGENT_AUTHORED_COMMENT',
      deliveryId: 'deliv-bot-comment'
    });

    const humanCommentPayload = JSON.stringify({
      webhookEvent: 'comment_created',
      issue: { id: '10042', key: 'PROJ-142' },
      comment: {
        id: 'c-human-2',
        author: { accountId: 'human-lead-1' },
        body: 'Return JSON with totalCount and pageSize=25.'
      }
    });
    const humanSig = `sha256=${computeHmacSha256Hex(Buffer.from(humanCommentPayload), TEST_SECRET)}`;

    const humanRes = await request(app.getHttpServer())
      .post('/api/v1/webhooks/jira')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', humanSig)
      .set('X-Atlassian-Webhook-Identifier', 'deliv-human-comment')
      .send(humanCommentPayload)
      .expect(202);

    expect(humanRes.body.data.status).toBe('enqueued');
    expect(intakeQueue.jobs[intakeQueue.jobs.length - 1]?.jobType).toBe(
      'JIRA_CLARIFICATION_REPLY'
    );
  });
});
