import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ArchitectureAgent,
  ClarificationLoopCoordinator,
  JiraAgent,
  RepositoryAnalysisAgent,
  RequirementAnalysisAgent
} from '@ai-dlc/agents';
import {
  ExecutionBudgetTracker,
  MultiProviderLLMClient,
  OpenAIProviderAdapter
} from '@ai-dlc/ai-core';
import {
  ExecutionTransitionRepository,
  InMemoryGovernanceStore,
  verifyAuditHashChain
} from '@ai-dlc/database';
import type { JiraClientPort, JiraIssueSnapshot } from '@ai-dlc/integrations';
import {
  createJiraMcpServer,
  createRepoIntelMcpServer
} from '@ai-dlc/mcp';
import { createOrchestratorGraph } from '../src/index.js';

const REPO_ROOT = path.resolve(__dirname, '../../..');

describe('@ai-dlc/orchestrator LangGraph StateGraph & Checkpoint Resume (TC-401-A)', () => {
  it('executes full RECEIVED -> PLANNING graph and persists retrievable LangGraph checkpoints by thread_id', async () => {
    const store = new InMemoryGovernanceStore();
    const transitionRepo = new ExecutionTransitionRepository(store);
    const started = await transitionRepo.startExecution({
      jiraTicketId: 'ticket-401',
      repositoryId: 'repo-1',
      triggerSource: 'JIRA_WEBHOOK',
      baseBranch: 'main',
      traceId: 'trace-401',
      actorType: 'WEBHOOK',
      actorId: 'jira-webhook',
      policyRuleVersion: '1.0.0'
    });

    const snapshot: JiraIssueSnapshot = {
      issueId: '401',
      jiraKey: 'PROJ-401',
      title: 'Add health metadata to JiraWebhookController',
      issueTypeName: 'Task',
      statusName: 'To Do',
      assigneeAccountId: 'bot',
      assigneeDisplayName: 'AI-DLC Bot',
      labels: ['ai-dlc-ready'],
      rawDescriptionAdf: null,
      normalizedMarkdown: 'Include service version in JiraWebhookController response.',
      acceptanceCriteria: ['Return serviceVersion field in webhook response'],
      testCases: [],
      uatPoints: [],
      comments: [],
      attachments: []
    };

    const jiraClient: JiraClientPort = {
      async getIssue() {
        return snapshot;
      },
      async postIdempotentComment(input) {
        return {
          posted: true,
          commentId: 'c-1',
          correlationMarker: input.correlationMarker
        };
      },
      async transitionIssue(_key, targetStatusName) {
        return { transitioned: true, transitionId: '1', targetStatusName };
      },
      async searchIssues() {
        return [];
      }
    };

    const scriptedPayloads: Record<string, Record<string, unknown>> = {
      TicketClassificationOutput: {
        ticketType: 'TASK',
        confidence: 0.95,
        rationale: 'Clear scoped NestJS task',
        scopeWarnings: []
      },
      RequirementContract: {
        jiraKey: 'PROJ-401',
        ticketType: 'TASK',
        classificationConfidence: 0.95,
        isComplete: true,
        summary: 'JiraWebhookController metadata update',
        criteria: [
          {
            id: 'AC-01',
            statement: 'Return serviceVersion field in webhook response',
            priority: 'MUST'
          }
        ],
        clarificationQuestions: [],
        uatExpectations: []
      },
      RepositoryContextMap: {
        detectedFrameworks: ['NestJS', 'Vitest'],
        relevantFiles: [
          {
            path: 'apps/api/src/webhooks/jira-webhook.controller.ts',
            role: 'controller',
            reason: 'Handles Jira webhook HTTP responses'
          }
        ],
        architecturalConventions: ['Return { data, meta } envelope'],
        suggestedTestPatterns: ['Supertest spec in apps/api/test/']
      },
      ImplementationPlan: {
        jiraKey: 'PROJ-401',
        architecturalSummary: 'Add serviceVersion to response meta in JiraWebhookController.',
        tasks: [
          {
            orderIndex: 0,
            title: 'Add serviceVersion to webhook response meta',
            description: 'Include version string in meta envelope.',
            linkedAcIds: ['AC-01'],
            targetFiles: [
              {
                path: 'apps/api/src/webhooks/jira-webhook.controller.ts',
                operation: 'MODIFY',
                rationale: 'Add meta.serviceVersion'
              }
            ],
            verificationTests: ['apps/api/test/jira-webhook.spec.ts']
          }
        ],
        requiresNewDependencies: false,
        proposedDependencies: [],
        risksAndMitigations: []
      }
    };

    const adapter = new OpenAIProviderAdapter({
      client: {
        chat: {
          completions: {
            create: async (params) => {
              const name = params.response_format.json_schema.name;
              return {
                choices: [
                  {
                    message: {
                      content: JSON.stringify(scriptedPayloads[name] ?? {})
                    }
                  }
                ],
                usage: { prompt_tokens: 200, completion_tokens: 90 }
              };
            }
          }
        }
      }
    });

    const llmClient = new MultiProviderLLMClient([adapter], {
      fastModelSpec: 'openai:gpt-4.1-mini',
      reasoningModelSpec: 'openai:gpt-4.1',
      reviewerModelSpec: 'openai:gpt-4.1',
      retryBaseDelayMs: 1
    });

    const budget = new ExecutionBudgetTracker({
      maxBudgetUsd: 2.0,
      maxTotalTokens: 100_000
    });

    const graph = createOrchestratorGraph({
      clarificationCoordinator: new ClarificationLoopCoordinator({
        jiraAgent: new JiraAgent({
          jiraMcp: createJiraMcpServer({ jiraClient })
        }),
        requirementAnalysisAgent: new RequirementAnalysisAgent({ llmClient }),
        transitionRepo
      }),
      repoAnalysisAgent: new RepositoryAnalysisAgent({
        repoMcp: createRepoIntelMcpServer({ repoRoot: REPO_ROOT }),
        llmClient
      }),
      architectureAgent: new ArchitectureAgent({ llmClient }),
      transitionRepo,
      budgetTrackerFactory: () => budget
    });

    const threadConfig = { configurable: { thread_id: started.execution.id } };
    const finalState = await graph.invoke(
      {
        executionId: started.execution.id,
        jiraKey: 'PROJ-401'
      },
      threadConfig
    );

    expect(finalState.workflowState).toBe('PLANNING');
    expect(finalState.interrupted).toBe(false);
    expect(finalState.implementationPlan?.tasks).toHaveLength(1);
    expect(store.executions.get(started.execution.id)?.status).toBe('PLANNING');
    expect(verifyAuditHashChain(store.auditLogs).valid).toBe(true);

    // Verify durable checkpoint state is retrievable by thread_id
    const checkpointState = await graph.getState(threadConfig);
    expect(checkpointState.values.workflowState).toBe('PLANNING');
    expect(checkpointState.values.implementationPlan?.jiraKey).toBe('PROJ-401');
  });
});
