import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import * as z from 'zod';
import {
  ClarificationLoopCoordinator,
  JiraAgent,
  RequirementAnalysisAgent,
  type IntakeValidationOutcome,
  type TicketClassificationOutput
} from '@ai-dlc/agents';
import {
  AnthropicProviderAdapter,
  ExecutionBudgetTracker,
  GeminiProviderAdapter,
  GroqProviderAdapter,
  type LLMProviderAdapter,
  MultiProviderLLMClient,
  OpenAIProviderAdapter
} from '@ai-dlc/ai-core';
import {
  ExecutionTransitionRepository,
  InMemoryGovernanceStore,
  verifyAuditHashChain
} from '@ai-dlc/database';
import type { JiraClientPort, JiraIssueSnapshot } from '@ai-dlc/integrations';
import { createJiraMcpServer } from '@ai-dlc/mcp';
import {
  ExecutionAlreadyActiveError,
  type RequirementContract
} from '@ai-dlc/shared';

export const TriggerExecutionDtoSchema = z.object({
  jiraKey: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]*-\d+$/, 'Jira key must match format e.g. PROJ-142'),
  title: z.string().min(4),
  description: z.string().min(4),
  acceptanceCriteria: z.array(z.string().min(2)).default([]),
  repositoryName: z.string().min(1).default('prabhanjansp/ai-dlc-agent')
});
export type TriggerExecutionDto = z.infer<typeof TriggerExecutionDtoSchema>;

export const ClarifyExecutionDtoSchema = z.object({
  replyText: z.string().min(3)
});
export type ClarifyExecutionDto = z.infer<typeof ClarifyExecutionDtoSchema>;

interface StoredExecutionRuntime {
  readonly jiraKey: string;
  readonly title: string;
  readonly repositoryName: string;
  readonly llmMode: string;
  snapshot: JiraIssueSnapshot;
  postedComments: Array<{ id: string; body: string; marker: string; createdAtIso: string }>;
  classification: TicketClassificationOutput | null;
  requirementContract: RequirementContract | null;
  budgetTracker: ExecutionBudgetTracker;
}

function buildLiveOrSimulatedLlmClient(): {
  client: MultiProviderLLMClient;
  mode: string;
  configuredProviders: string[];
} {
  const adapters: LLMProviderAdapter[] = [];
  const configuredProviders: string[] = [];

  if (process.env['GROQ_API_KEY']) {
    adapters.push(new GroqProviderAdapter({ apiKey: process.env['GROQ_API_KEY'] }));
    configuredProviders.push('groq');
  }
  if (process.env['OPENAI_API_KEY']) {
    adapters.push(new OpenAIProviderAdapter({ apiKey: process.env['OPENAI_API_KEY'] }));
    configuredProviders.push('openai');
  }
  if (process.env['ANTHROPIC_API_KEY']) {
    adapters.push(
      new AnthropicProviderAdapter({ apiKey: process.env['ANTHROPIC_API_KEY'] })
    );
    configuredProviders.push('anthropic');
  }
  if (process.env['GEMINI_API_KEY']) {
    adapters.push(new GeminiProviderAdapter({ apiKey: process.env['GEMINI_API_KEY'] }));
    configuredProviders.push('google');
  }

  if (adapters.length > 0) {
    const primary = configuredProviders[0];
    const defaultFast =
      process.env['DEFAULT_FAST_MODEL'] ??
      (primary === 'groq' ? 'groq:llama-3.3-70b-versatile' : 'openai:gpt-4.1-mini');
    return {
      client: new MultiProviderLLMClient(adapters, {
        fastModelSpec: defaultFast,
        reasoningModelSpec:
          process.env['DEFAULT_REASONING_MODEL'] ?? defaultFast,
        reviewerModelSpec:
          process.env['DEFAULT_REVIEWER_MODEL'] ?? defaultFast
      }),
      mode: `live:${configuredProviders.join(',')}`,
      configuredProviders
    };
  }

  // Deterministic offline simulation adapter when no API key is configured yet
  const simulatedAdapter: LLMProviderAdapter = {
    providerName: 'groq',
    async generateStructuredJson(req) {
      if (req.schemaName === 'TicketClassificationOutput') {
        const lower = req.userPrompt.toLowerCase();
        const isInfra =
          lower.includes('terraform') || lower.includes('production rds');
        const ticketType = isInfra
          ? 'UNSUPPORTED'
          : lower.includes('bug') || lower.includes('fix')
            ? 'BUG'
            : 'FEATURE';
        return {
          rawJsonText: JSON.stringify({
            ticketType,
            confidence: 0.92,
            rationale: isInfra
              ? 'Live production infrastructure provisioning is out of MVP scope.'
              : `Deterministic local classification as ${ticketType}.`,
            scopeWarnings: []
          }),
          inputTokens: 180,
          outputTokens: 60
        };
      }

      const keyMatch = req.userPrompt.match(/Jira Key:\s*([A-Z][A-Z0-9_]*-\d+)/);
      const jiraKey = keyMatch?.[1] ?? 'PROJ-100';
      const hasCriteria =
        !req.userPrompt.includes('Pre-extracted Acceptance Criteria Hints: []') ||
        req.userPrompt.includes('[Comment 1 by');

      if (!hasCriteria) {
        return {
          rawJsonText: JSON.stringify({
            jiraKey,
            ticketType: 'FEATURE',
            classificationConfidence: 0.92,
            isComplete: false,
            summary: 'Ticket missing explicit acceptance criteria',
            criteria: [],
            clarificationQuestions: [
              'What are the exact expected API/UI inputs and outputs?',
              'Which user roles should have access and what error status should unauthorized requests return?'
            ],
            uatExpectations: []
          }),
          inputTokens: 210,
          outputTokens: 90
        };
      }

      return {
        rawJsonText: JSON.stringify({
          jiraKey,
          ticketType: 'FEATURE',
          classificationConfidence: 0.92,
          isComplete: true,
          summary: 'Requirements validated and ready for repository analysis',
          criteria: [
            {
              id: 'AC-01',
              statement:
                'Implement the requested behavior verified by automated unit and integration tests.',
              priority: 'MUST'
            }
          ],
          clarificationQuestions: [],
          uatExpectations: []
        }),
        inputTokens: 220,
        outputTokens: 95
      };
    }
  };

  return {
    client: new MultiProviderLLMClient([simulatedAdapter], {
      fastModelSpec: 'groq:llama-3.3-70b-versatile',
      reasoningModelSpec: 'groq:llama-3.3-70b-versatile',
      reviewerModelSpec: 'groq:llama-3.3-70b-versatile',
      retryBaseDelayMs: 1
    }),
    mode: 'simulated-local',
    configuredProviders: []
  };
}

@Injectable()
export class ExecutionsService {
  private readonly store = new InMemoryGovernanceStore();
  private readonly transitionRepo = new ExecutionTransitionRepository(this.store);
  private readonly runtimes = new Map<string, StoredExecutionRuntime>();

  public getSystemInfo() {
    const { mode, configuredProviders } = buildLiveOrSimulatedLlmClient();
    return {
      llmMode: mode,
      configuredProviders,
      totalExecutions: this.store.executions.size
    };
  }

  public listExecutions() {
    const items = Array.from(this.store.executions.values())
      .map((exec) => {
        const rt = this.runtimes.get(exec.id);
        return {
          id: exec.id,
          jiraKey: rt?.jiraKey ?? exec.jiraTicketId,
          title: rt?.title ?? '',
          repositoryName: rt?.repositoryName ?? exec.repositoryId,
          status: exec.status,
          llmMode: rt?.llmMode ?? 'simulated-local',
          traceId: exec.traceId,
          repairAttemptCount: exec.repairAttemptCount,
          reviewCycleCount: exec.reviewCycleCount,
          failureCode: exec.failureCode,
          failureReason: exec.failureReason,
          updatedAt: exec.updatedAt.toISOString()
        };
      })
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

    return {
      executions: items,
      system: this.getSystemInfo()
    };
  }

  public getExecutionDetail(executionId: string) {
    const exec = this.store.executions.get(executionId);
    const rt = this.runtimes.get(executionId);
    if (!exec || !rt) {
      throw new NotFoundException(`Execution '${executionId}' not found.`);
    }

    const events = this.store.workflowEvents
      .filter((e) => e.executionId === executionId)
      .sort((a, b) => a.sequenceNo - b.sequenceNo)
      .map((e) => ({
        ...e,
        createdAt: e.createdAt.toISOString()
      }));

    const auditLogs = this.store.auditLogs
      .filter((a) => a.executionId === executionId);

    const chainCheck = verifyAuditHashChain(this.store.auditLogs);

    return {
      execution: {
        id: exec.id,
        jiraKey: rt.jiraKey,
        title: rt.title,
        repositoryName: rt.repositoryName,
        status: exec.status,
        llmMode: rt.llmMode,
        traceId: exec.traceId,
        failureCode: exec.failureCode,
        failureReason: exec.failureReason,
        updatedAt: exec.updatedAt.toISOString()
      },
      classification: rt.classification,
      requirementContract: rt.requirementContract,
      postedComments: rt.postedComments,
      budget: rt.budgetTracker.getSnapshot(),
      workflowEvents: events,
      auditLogs,
      auditChainValid: chainCheck.valid
    };
  }

  public async triggerExecution(rawBody: unknown) {
    const parsed = TriggerExecutionDtoSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_TRIGGER_PAYLOAD',
        issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
      });
    }
    const dto = parsed.data;
    const traceId = randomUUID().replace(/-/g, '');

    let started: Awaited<ReturnType<ExecutionTransitionRepository['startExecution']>>;
    try {
      started = await this.transitionRepo.startExecution({
        jiraTicketId: dto.jiraKey,
        repositoryId: dto.repositoryName,
        triggerSource: 'MANUAL_OPERATOR',
        baseBranch: 'main',
        traceId,
        actorType: 'HUMAN',
        actorId: 'dashboard-operator',
        policyRuleVersion: '1.0.0'
      });
    } catch (error) {
      if (error instanceof ExecutionAlreadyActiveError) {
        throw new ConflictException({
          code: error.code,
          message: error.message
        });
      }
      throw error;
    }

    const { client, mode } = buildLiveOrSimulatedLlmClient();
    const runtime: StoredExecutionRuntime = {
      jiraKey: dto.jiraKey,
      title: dto.title,
      repositoryName: dto.repositoryName,
      llmMode: mode,
      snapshot: {
        issueId: started.execution.id.slice(0, 8),
        jiraKey: dto.jiraKey,
        title: dto.title,
        issueTypeName: 'Story',
        statusName: 'To Do',
        assigneeAccountId: 'ai-dlc-bot',
        assigneeDisplayName: 'AI-DLC Bot',
        labels: ['ai-dlc-ready'],
        rawDescriptionAdf: null,
        normalizedMarkdown: dto.description,
        acceptanceCriteria: dto.acceptanceCriteria,
        testCases: [],
        uatPoints: [],
        comments: [],
        attachments: []
      },
      postedComments: [],
      classification: null,
      requirementContract: null,
      budgetTracker: new ExecutionBudgetTracker({
        maxBudgetUsd: Number(process.env['MAX_EXECUTION_BUDGET_USD'] ?? 2.5),
        maxTotalTokens: Number(
          process.env['MAX_EXECUTION_TOTAL_TOKENS'] ?? 400_000
        )
      })
    };
    this.runtimes.set(started.execution.id, runtime);

    const coordinator = this.buildCoordinator(runtime, client);
    const outcome = await coordinator.runIntakeClassificationAndValidation({
      executionId: started.execution.id,
      jiraKey: dto.jiraKey,
      budgetTracker: runtime.budgetTracker
    });
    this.applyOutcome(runtime, outcome);

    return this.getExecutionDetail(started.execution.id);
  }

  public async submitClarification(executionId: string, rawBody: unknown) {
    const parsed = ClarifyExecutionDtoSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_CLARIFICATION_PAYLOAD',
        issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
      });
    }

    const exec = this.store.executions.get(executionId);
    const runtime = this.runtimes.get(executionId);
    if (!exec || !runtime) {
      throw new NotFoundException(`Execution '${executionId}' not found.`);
    }
    if (exec.status !== 'BLOCKED_CLARIFICATION' || !runtime.classification) {
      throw new ConflictException(
        `Execution '${executionId}' is in state ${exec.status}, not BLOCKED_CLARIFICATION.`
      );
    }

    runtime.snapshot = {
      ...runtime.snapshot,
      comments: [
        ...runtime.snapshot.comments,
        {
          id: `c-human-${runtime.snapshot.comments.length + 1}`,
          authorAccountId: 'dashboard-operator',
          authorDisplayName: 'Human Operator',
          bodyMarkdown: parsed.data.replyText,
          isAgentAuthored: false,
          createdAtIso: new Date().toISOString()
        }
      ]
    };

    const { client } = buildLiveOrSimulatedLlmClient();
    const coordinator = this.buildCoordinator(runtime, client);
    const resumed = await coordinator.handleInboundClarificationComment({
      executionId,
      jiraKey: runtime.jiraKey,
      commentBodyMarkdown: parsed.data.replyText,
      priorClassification: runtime.classification,
      budgetTracker: runtime.budgetTracker
    });

    if (resumed.resumed) {
      this.applyOutcome(runtime, resumed.outcome);
    }

    return this.getExecutionDetail(executionId);
  }

  private buildCoordinator(
    runtime: StoredExecutionRuntime,
    llmClient: MultiProviderLLMClient
  ): ClarificationLoopCoordinator {
    const jiraClient: JiraClientPort = {
      async getIssue() {
        return runtime.snapshot;
      },
      async postIdempotentComment(input) {
        const id = `c-agent-${runtime.postedComments.length + 1}`;
        runtime.postedComments.push({
          id,
          body: input.body,
          marker: input.correlationMarker,
          createdAtIso: new Date().toISOString()
        });
        return {
          posted: true,
          commentId: id,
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

    return new ClarificationLoopCoordinator({
      jiraAgent: new JiraAgent({
        jiraMcp: createJiraMcpServer({ jiraClient })
      }),
      requirementAnalysisAgent: new RequirementAnalysisAgent({ llmClient }),
      transitionRepo: this.transitionRepo
    });
  }

  private applyOutcome(
    runtime: StoredExecutionRuntime,
    outcome: IntakeValidationOutcome
  ): void {
    runtime.classification = outcome.classification;
    if (outcome.state !== 'FAILED') {
      runtime.requirementContract = outcome.requirementContract;
    }
  }
}
