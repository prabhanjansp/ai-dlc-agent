import { describe, expect, it } from 'vitest';
import {
  ExecutionBudgetTracker,
  GeminiProviderAdapter,
  GroqProviderAdapter,
  MultiProviderLLMClient
} from '@ai-dlc/ai-core';
import type { RequirementContract } from '@ai-dlc/shared';
import { CodeReviewAgent } from '../src/index.js';

const CONTRACT: RequirementContract = {
  jiraKey: 'PROJ-702',
  ticketType: 'FEATURE',
  classificationConfidence: 0.95,
  isComplete: true,
  summary: 'Add overdue filter with 400 validation',
  criteria: [
    { id: 'AC-01', statement: 'Filter by status=OVERDUE', priority: 'MUST' },
    { id: 'AC-02', statement: 'Return 400 on invalid status', priority: 'MUST' }
  ],
  clarificationQuestions: [],
  uatExpectations: []
};

describe('@ai-dlc/agents Cross-Provider Independent CodeReviewAgent (TC-702-A)', () => {
  it('forces verdict=BLOCK when any AC is unverified and routes to a distinct provider from author', async () => {
    const groqAuthorAdapter = new GroqProviderAdapter({
      client: {
        chat: {
          completions: {
            create: async () => ({
              choices: [{ message: { content: '{}' } }],
              usage: { prompt_tokens: 10, completion_tokens: 10 }
            })
          }
        }
      }
    });

    const geminiCriticAdapter = new GeminiProviderAdapter({
      client: {
        models: {
          generateContent: async () => ({
            text: JSON.stringify({
              verdict: 'PASS', // Optimistic LLM says PASS, but omitted AC-02!
              summary: 'Looks clean for AC-01',
              criteriaVerification: [
                { acId: 'AC-01', verified: true, evidence: 'Covered in filter.spec.ts' }
              ],
              blockingFindings: [],
              advisories: []
            }),
            usageMetadata: { promptTokenCount: 250, candidatesTokenCount: 80 }
          })
        }
      }
    });

    const router = new MultiProviderLLMClient(
      [groqAuthorAdapter, geminiCriticAdapter],
      {
        fastModelSpec: 'groq:llama-3.3-70b-versatile',
        reasoningModelSpec: 'groq:llama-3.3-70b-versatile',
        reviewerModelSpec: 'groq:llama-3.3-70b-versatile',
        retryBaseDelayMs: 1
      }
    );

    const reviewer = new CodeReviewAgent({ llmClient: router });
    const report = await reviewer.reviewDiff({
      executionId: 'exec-702',
      requirementContract: CONTRACT,
      architecturalConventions: ['Strict Zod validation'],
      gitDiff: '+++ b/src/filter.ts\n+export const x = 1;',
      qualityAndSecuritySummary: { lintPassed: true, sastPassed: true },
      authorProvider: 'groq',
      budgetTracker: new ExecutionBudgetTracker({
        maxBudgetUsd: 2.0,
        maxTotalTokens: 100_000
      })
    });

    // Cross-provider independence: author was groq -> critic automatically selected google!
    expect(report.reviewerProvider).toBe('google');
    // Deterministic traceability guard overrode optimistic PASS -> BLOCK because AC-02 was omitted!
    expect(report.traceabilityComplete).toBe(false);
    expect(report.verdict).toBe('BLOCK');
    expect(report.blockingFindings.join(' ')).toContain('AC-02');
  });
});
