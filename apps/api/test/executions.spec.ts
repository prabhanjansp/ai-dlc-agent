import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';

describe('NestJS Executions & Clarification API', () => {
  let app: INestApplication;
  const savedKeys: Record<string, string | undefined> = {};

  beforeAll(async () => {
    for (const k of [
      'GROQ_API_KEY',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY'
    ]) {
      savedKeys[k] = process.env[k];
      delete process.env[k];
    }

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule]
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    for (const [k, v] of Object.entries(savedKeys)) {
      if (v !== undefined) process.env[k] = v;
    }
  });

  it('triggers an ambiguous ticket -> BLOCKED_CLARIFICATION and resumes -> ANALYZING on human clarify', async () => {
    const created = await request(app.getHttpServer())
      .post('/api/v1/executions/trigger')
      .send({
        jiraKey: 'PROJ-301',
        title: 'Add CSV export to invoices',
        description: 'Allow users to export invoices.',
        acceptanceCriteria: []
      })
      .expect(201);

    const execId = created.body.data.execution.id as string;
    expect(created.body.data.execution.status).toBe('BLOCKED_CLARIFICATION');
    expect(created.body.data.auditChainValid).toBe(true);
    expect(created.body.data.requirementContract.clarificationQuestions.length).toBeGreaterThan(0);

    // List endpoint includes the execution
    const list = await request(app.getHttpServer())
      .get('/api/v1/executions')
      .expect(200);
    expect(list.body.data.executions).toHaveLength(1);

    // Submit human clarification reply -> transitions to ANALYZING
    const clarified = await request(app.getHttpServer())
      .post(`/api/v1/executions/${execId}/clarify`)
      .send({
        replyText: 'Export RFC-4180 CSV; restrict to ADMIN role only (403 otherwise).'
      })
      .expect(200);

    expect(clarified.body.data.execution.status).toBe('ANALYZING');
    expect(clarified.body.data.auditChainValid).toBe(true);
  });
});
