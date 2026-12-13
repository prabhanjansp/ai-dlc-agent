import { describe, expect, it } from 'vitest';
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
import {
  formatAgentCorrelationTag,
  type JiraClientPort,
  type JiraIssueSnapshot
} from '@ai-dlc/integrations';
import { createJiraMcpServer } from '@ai-dlc/mcp';
import {
  ClarificationLoopCoordinator,
  JiraAgent,
  RequirementAnalysisAgent
} from '../src/index.js';

function createMockJiraEnv(initialSnapshot: JiraIssueSnapshot) {
  let snapshot = { ...initialSnapshot, comments: [...initialSnapshot.comments] };
  const postedComments: Array<{ body: string; marker: string }> = [];

  const jiraClient: JiraClientPort = {
    async getIssue() {
      return snapshot;
    },
    async postIdempotentComment(input) {
      postedComments.push({ body: input.body, marker: input.correlationMarker });
      return {
        posted: true,
        commentId: `c-${postedComments.length}`,
        correlationMarker: input.correlationMarker
      };
    },
    async transitionIssue(_key, targetStatusName) {
      return { transitioned: true, transitionId: '10', targetStatusName };
    },
    async searchIssues() {
      return [];
    }
  };

  return {
    jiraClient,
    postedComments,
    appendHumanComment(body: string) {
      snapshot = {
        ...snapshot,
        comments: [
          ...snapshot.comments,
          {
            id: `c-human-${snapshot.comments.length + 1}`,
            authorAccountId: 'human-1',
            authorDisplayName: 'Tech Lead',
            bodyMarkdown: body,
            isAgentAuthored: false,
            createdAtIso: new Date().toISOString()
          }
        ]
      };
    }
  };
}

function createScriptedLlmClient(responses: Array<Record<string, unknown>>) {
  let idx = 0;
  const adapter = new OpenAIProviderAdapter({
    client: {
      chat: {
        completions: {
          create: async () => {
            const payload = responses[idx] ?? responses[responses.length - 1];
            idx += 1;
            return {
              choices: [{ message: { content: JSON.stringify(payload) } }],
              usage: { prompt_tokens: 200, completion_tokens: 80 }
            };
          }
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

const BASE_SNAPSHOT: JiraIssueSnapshot = {
  issueId: '10042',
  jiraKey: 'PROJ-142',
  title: 'Add overdue filter to invoices endpoint',
  issueTypeName: 'Story',
  statusName: 'To Do',
  assigneeAccountId: 'bot-1',
  assigneeDisplayName: 'AI-DLC Bot',
  labels: ['ai-dlc-ready'],
  rawDescriptionAdf: null,
  normalizedMarkdown: 'Add an overdue status filter to GET /api/v1/invoices.',
  acceptanceCriteria: ['Filter invoices by status=OVERDUE'],
  testCases: [],
  uatPoints: [],
  comments: [],
  attachments: []
};

describe('@ai-dlc/agents Requirement Analysis & Clarification Loop (TC-301-A, TC-302-A)', () => {
  it('advances a complete FEATURE ticket cleanly from RECEIVED -> CLASSIFYING -> VALIDATING -> ANALYZING', async () => {
    const store = new InMemoryGovernanceStore();
    const transitionRepo = new ExecutionTransitionRepository(store);
    const started = await transitionRepo.startExecution({
      jiraTicketId: 'ticket-142',
      repositoryId: 'repo-1',
      triggerSource: 'JIRA_WEBHOOK',
      baseBranch: 'main',
      traceId: 'trace-142',
      actorType: 'WEBHOOK',
      actorId: 'jira-webhook',
      policyRuleVersion: '1.0.0'
    });

    const jiraEnv = createMockJiraEnv(BASE_SNAPSHOT);
    const jiraAgent = new JiraAgent({
      jiraMcp: createJiraMcpServer({ jiraClient: jiraEnv.jiraClient })
    });
    const llmClient = createScriptedLlmClient([
      {
        ticketType: 'FEATURE',
        confidence: 0.94,
        rationale: 'Scoped NestJS query filter feature with clear API target',
        scopeWarnings: []
      },
      {
        jiraKey: 'PROJ-142',
        ticketType: 'FEATURE',
        classificationConfidence: 0.94,
        isComplete: true,
        summary: 'Filter invoices by OVERDUE status',
        criteria: [
          {
            id: 'AC-01',
            statement: 'GET /api/v1/invoices?status=OVERDUE returns matching overdue invoices',
            priority: 'MUST'
          }
        ],
        clarificationQuestions: [],
        uatExpectations: []
      }
    ]);

    const coordinator = new ClarificationLoopCoordinator({
      jiraAgent,
      requirementAnalysisAgent: new RequirementAnalysisAgent({ llmClient }),
      transitionRepo
    });

    const result = await coordinator.runIntakeClassificationAndValidation({
      executionId: started.execution.id,
      jiraKey: 'PROJ-142',
      budgetTracker: new ExecutionBudgetTracker({
        maxBudgetUsd: 2.0,
        maxTotalTokens: 100_000
      })
    });

    expect(result.state).toBe('ANALYZING');
    expect(result.interrupt).toBe(false);
    expect(store.executions.get(started.execution.id)?.status).toBe('ANALYZING');
    expect(verifyAuditHashChain(store.auditLogs).valid).toBe(true);
  });

  it('halts UNSUPPORTED infrastructure tickets in FAILED state and notifies Jira', async () => {
    const store = new InMemoryGovernanceStore();
    const transitionRepo = new ExecutionTransitionRepository(store);
    const started = await transitionRepo.startExecution({
      jiraTicketId: 'ticket-999',
      repositoryId: 'repo-1',
      triggerSource: 'MANUAL_OPERATOR',
      baseBranch: 'main',
      traceId: 'trace-999',
      actorType: 'HUMAN',
      actorId: 'op-1',
      policyRuleVersion: '1.0.0'
    });

    const jiraEnv = createMockJiraEnv({
      ...BASE_SNAPSHOT,
      jiraKey: 'PROJ-999',
      title: 'Provision new AWS production RDS cluster'
    });
    const jiraAgent = new JiraAgent({
      jiraMcp: createJiraMcpServer({ jiraClient: jiraEnv.jiraClient })
    });
    const llmClient = createScriptedLlmClient([
      {
        ticketType: 'UNSUPPORTED',
        confidence: 0.98,
        rationale: 'Live cloud production infrastructure provisioning is out of scope.',
        scopeWarnings: ['Requires Terraform / AWS admin access']
      }
    ]);

    const coordinator = new ClarificationLoopCoordinator({
      jiraAgent,
      requirementAnalysisAgent: new RequirementAnalysisAgent({ llmClient }),
      transitionRepo
    });

    const result = await coordinator.runIntakeClassificationAndValidation({
      executionId: started.execution.id,
      jiraKey: 'PROJ-999',
      budgetTracker: new ExecutionBudgetTracker({
        maxBudgetUsd: 2.0,
        maxTotalTokens: 100_000
      })
    });

    expect(result.state).toBe('FAILED');
    if (result.state === 'FAILED') {
      expect(result.failureCode).toBe('UNSUPPORTED_TICKET_TYPE');
    }
    expect(jiraEnv.postedComments).toHaveLength(1);
    expect(jiraEnv.postedComments[0]?.body).toContain('UNSUPPORTED_TICKET_TYPE');
  });

  it('pauses ambiguous tickets in BLOCKED_CLARIFICATION, ignores bot self-comments, and resumes on human reply (TC-302-A)', async () => {
    const store = new InMemoryGovernanceStore();
    const transitionRepo = new ExecutionTransitionRepository(store);
    const started = await transitionRepo.startExecution({
      jiraTicketId: 'ticket-200',
      repositoryId: 'repo-1',
      triggerSource: 'JIRA_WEBHOOK',
      baseBranch: 'main',
      traceId: 'trace-200',
      actorType: 'WEBHOOK',
      actorId: 'jira-webhook',
      policyRuleVersion: '1.0.0'
    });

    const jiraEnv = createMockJiraEnv({
      ...BASE_SNAPSHOT,
      jiraKey: 'PROJ-200',
      title: 'Add export endpoint',
      normalizedMarkdown: 'Users need to export invoices.',
      acceptanceCriteria: []
    });
    const jiraAgent = new JiraAgent({
      jiraMcp: createJiraMcpServer({ jiraClient: jiraEnv.jiraClient })
    });
    const llmClient = createScriptedLlmClient([
      // 1. Classification
      {
        ticketType: 'FEATURE',
        confidence: 0.9,
        rationale: 'API export feature',
        scopeWarnings: []
      },
      // 2. Initial validation -> Incomplete!
      {
        jiraKey: 'PROJ-200',
        ticketType: 'FEATURE',
        classificationConfidence: 0.9,
        isComplete: false,
        summary: 'Export invoices',
        criteria: [],
        clarificationQuestions: [
          'Should the export format be CSV, JSON, or both?',
          'Which user roles are authorized to export invoices?'
        ],
        uatExpectations: []
      },
      // 3. Re-validation after human reply -> Complete!
      {
        jiraKey: 'PROJ-200',
        ticketType: 'FEATURE',
        classificationConfidence: 0.9,
        isComplete: true,
        summary: 'Export invoices as CSV for ADMIN and FINANCE roles',
        criteria: [
          {
            id: 'AC-01',
            statement: 'GET /api/v1/invoices/export returns RFC-4180 CSV',
            priority: 'MUST'
          },
          {
            id: 'AC-02',
            statement: 'Endpoint requires ADMIN or FINANCE role (403 otherwise)',
            priority: 'MUST'
          }
        ],
        clarificationQuestions: [],
        uatExpectations: []
      }
    ]);

    const coordinator = new ClarificationLoopCoordinator({
      jiraAgent,
      requirementAnalysisAgent: new RequirementAnalysisAgent({ llmClient }),
      transitionRepo
    });

    const budgetTracker = new ExecutionBudgetTracker({
      maxBudgetUsd: 2.0,
      maxTotalTokens: 100_000
    });

    // Step A: Initial intake pauses at BLOCKED_CLARIFICATION & posts numbered questions
    const initial = await coordinator.runIntakeClassificationAndValidation({
      executionId: started.execution.id,
      jiraKey: 'PROJ-200',
      budgetTracker
    });
    expect(initial.state).toBe('BLOCKED_CLARIFICATION');
    expect(initial.interrupt).toBe(true);
    expect(jiraEnv.postedComments).toHaveLength(1);
    expect(jiraEnv.postedComments[0]?.body).toContain('1. Should the export format be CSV');

    // Step B: Bot's own Jira comment webhook arrives -> MUST be ignored!
    const botSelfReply = await coordinator.handleInboundClarificationComment({
      executionId: started.execution.id,
      jiraKey: 'PROJ-200',
      commentBodyMarkdown: `Clarification posted\n${formatAgentCorrelationTag('exec=200')}`,
      priorClassification: initial.classification,
      budgetTracker
    });
    expect(botSelfReply).toEqual({
      resumed: false,
      reason: 'AGENT_AUTHORED_COMMENT'
    });
    expect(store.executions.get(started.execution.id)?.status).toBe(
      'BLOCKED_CLARIFICATION'
    );

    // Step C: Human replies on Jira -> resumes BLOCKED_CLARIFICATION -> VALIDATING -> ANALYZING!
    jiraEnv.appendHumanComment('Export as CSV only. Restrict to ADMIN and FINANCE roles.');
    const humanResume = await coordinator.handleInboundClarificationComment({
      executionId: started.execution.id,
      jiraKey: 'PROJ-200',
      commentBodyMarkdown: 'Export as CSV only. Restrict to ADMIN and FINANCE roles.',
      priorClassification: initial.classification,
      budgetTracker
    });
    expect(humanResume.resumed).toBe(true);
    if (humanResume.resumed) {
      expect(humanResume.outcome.state).toBe('ANALYZING');
    }
    expect(store.executions.get(started.execution.id)?.status).toBe('ANALYZING');
    expect(verifyAuditHashChain(store.auditLogs).valid).toBe(true);
  });
});
