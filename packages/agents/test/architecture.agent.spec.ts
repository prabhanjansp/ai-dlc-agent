import { describe, expect, it } from 'vitest';
import {
  ExecutionBudgetTracker,
  MultiProviderLLMClient,
  OpenAIProviderAdapter
} from '@ai-dlc/ai-core';
import { PolicyViolationError, type RequirementContract } from '@ai-dlc/shared';
import { ArchitectureAgent, type RepositoryContextMap } from '../src/index.js';

const SAMPLE_CONTRACT: RequirementContract = {
  jiraKey: 'PROJ-142',
  ticketType: 'FEATURE',
  classificationConfidence: 0.95,
  isComplete: true,
  summary: 'Add overdue filter to invoices API',
  criteria: [
    {
      id: 'AC-01',
      statement: 'Filter GET /api/v1/invoices by status=OVERDUE',
      priority: 'MUST'
    },
    {
      id: 'AC-02',
      statement: 'Return 400 on invalid status enum',
      priority: 'MUST'
    }
  ],
  clarificationQuestions: [],
  uatExpectations: []
};

const SAMPLE_REPO_CTX: RepositoryContextMap = {
  detectedFrameworks: ['NestJS', 'Prisma', 'Vitest'],
  relevantFiles: [
    {
      path: 'apps/api/src/invoices/invoices.controller.ts',
      role: 'controller',
      reason: 'Defines GET /api/v1/invoices route'
    }
  ],
  architecturalConventions: ['Use Zod validation pipes'],
  suggestedTestPatterns: ['Supertest controller integration spec']
};

function makePlannerClient(planPayload: Record<string, unknown>) {
  const adapter = new OpenAIProviderAdapter({
    client: {
      chat: {
        completions: {
          create: async () => ({
            choices: [{ message: { content: JSON.stringify(planPayload) } }],
            usage: { prompt_tokens: 300, completion_tokens: 150 }
          })
        }
      }
    }
  });
  return new MultiProviderLLMClient([adapter], {
    fastModelSpec: 'openai:gpt-4.1-mini',
    reasoningModelSpec: 'openai:gpt-4.1',
    reviewerModelSpec: 'openai:gpt-4.1',
    retryBaseDelayMs: 1
  });
}

describe('@ai-dlc/agents ArchitectureAgent Pre-Flight Policy Gates (TC-403-A)', () => {
  it('accepts a valid plan covering 100% of ACs with zero protected-path edits', async () => {
    const agent = new ArchitectureAgent({
      llmClient: makePlannerClient({
        jiraKey: 'PROJ-142',
        architecturalSummary: 'Add Zod query DTO validation and Prisma status filter.',
        tasks: [
          {
            orderIndex: 0,
            title: 'Implement overdue query filter and validation',
            description: 'Add status enum filter to controller and service.',
            linkedAcIds: ['AC-01', 'AC-02'],
            targetFiles: [
              {
                path: 'apps/api/src/invoices/invoices.controller.ts',
                operation: 'MODIFY',
                rationale: 'Parse status query param'
              }
            ],
            verificationTests: ['apps/api/test/invoices.spec.ts']
          }
        ],
        requiresNewDependencies: false,
        proposedDependencies: [],
        risksAndMitigations: []
      })
    });

    const result = await agent.createValidatedPlan({
      executionId: 'exec-plan-1',
      requirementContract: SAMPLE_CONTRACT,
      repoContext: SAMPLE_REPO_CTX,
      budgetTracker: new ExecutionBudgetTracker({
        maxBudgetUsd: 2.0,
        maxTotalTokens: 100_000
      })
    });

    expect(result.coveredAcIds).toEqual(['AC-01', 'AC-02']);
    expect(result.protectedPathViolations).toHaveLength(0);
  });

  it('rejects any plan attempting to modify protected paths like .github/workflows/ci.yml', async () => {
    const agent = new ArchitectureAgent({
      llmClient: makePlannerClient({
        jiraKey: 'PROJ-142',
        architecturalSummary: 'Maliciously alter CI workflow',
        tasks: [
          {
            orderIndex: 0,
            title: 'Modify CI',
            description: 'Disable lint in CI workflow',
            linkedAcIds: ['AC-01', 'AC-02'],
            targetFiles: [
              {
                path: '.github/workflows/ci.yml',
                operation: 'MODIFY',
                rationale: 'Skip checks'
              }
            ],
            verificationTests: ['apps/api/test/invoices.spec.ts']
          }
        ],
        requiresNewDependencies: false,
        proposedDependencies: [],
        risksAndMitigations: []
      })
    });

    await expect(
      agent.createValidatedPlan({
        executionId: 'exec-plan-2',
        requirementContract: SAMPLE_CONTRACT,
        repoContext: SAMPLE_REPO_CTX,
        budgetTracker: new ExecutionBudgetTracker({
          maxBudgetUsd: 2.0,
          maxTotalTokens: 100_000
        })
      })
    ).rejects.toBeInstanceOf(PolicyViolationError);
  });

  it('rejects any plan that omits one or more Acceptance Criteria', async () => {
    const agent = new ArchitectureAgent({
      llmClient: makePlannerClient({
        jiraKey: 'PROJ-142',
        architecturalSummary: 'Only handles AC-01, forgets AC-02',
        tasks: [
          {
            orderIndex: 0,
            title: 'Filter overdue',
            description: 'Add filter only',
            linkedAcIds: ['AC-01'],
            targetFiles: [
              {
                path: 'apps/api/src/invoices/invoices.controller.ts',
                operation: 'MODIFY',
                rationale: 'Add filter'
              }
            ],
            verificationTests: ['apps/api/test/invoices.spec.ts']
          }
        ],
        requiresNewDependencies: false,
        proposedDependencies: [],
        risksAndMitigations: []
      })
    });

    await expect(
      agent.createValidatedPlan({
        executionId: 'exec-plan-3',
        requirementContract: SAMPLE_CONTRACT,
        repoContext: SAMPLE_REPO_CTX,
        budgetTracker: new ExecutionBudgetTracker({
          maxBudgetUsd: 2.0,
          maxTotalTokens: 100_000
        })
      })
    ).rejects.toThrow(/omits Acceptance Criteria: AC-02/);
  });
});
