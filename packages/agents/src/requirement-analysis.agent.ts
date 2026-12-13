import * as z from 'zod';
import type {
  ExecutionBudgetTracker,
  MultiProviderLLMClient,
  StructuredGenerationOutput
} from '@ai-dlc/ai-core';
import type { JiraIssueSnapshot } from '@ai-dlc/integrations';
import {
  type RequirementContract,
  RequirementContractSchema,
  TICKET_TYPES
} from '@ai-dlc/shared';
import { fenceJiraContentForAgent } from '@ai-dlc/skills';
import {
  createRequirementPrompts,
  type RequirementPromptBundle
} from './prompts.js';

export const TicketClassificationOutputSchema = z.object({
  ticketType: z.enum(TICKET_TYPES),
  confidence: z.number().min(0).max(1),
  rationale: z.string().min(5),
  scopeWarnings: z.array(z.string()).default([])
});
export type TicketClassificationOutput = z.infer<
  typeof TicketClassificationOutputSchema
>;

export class RequirementAnalysisAgent {
  private readonly llmClient: MultiProviderLLMClient;
  private readonly prompts: RequirementPromptBundle;

  constructor(deps: {
    readonly llmClient: MultiProviderLLMClient;
    readonly prompts?: RequirementPromptBundle;
  }) {
    this.llmClient = deps.llmClient;
    this.prompts = deps.prompts ?? createRequirementPrompts();
  }

  public async classifyTicket(params: {
    readonly executionId: string;
    readonly snapshot: JiraIssueSnapshot;
    readonly budgetTracker: ExecutionBudgetTracker;
  }): Promise<StructuredGenerationOutput<TicketClassificationOutput>> {
    const fencedContext = fenceJiraContentForAgent(
      params.snapshot.jiraKey,
      params.snapshot.title,
      params.snapshot.normalizedMarkdown,
      params.snapshot.comments.map((c) => ({
        author: c.authorDisplayName,
        body: c.bodyMarkdown
      }))
    );

    const userPrompt = [
      `Jira Issue Type Hint: ${params.snapshot.issueTypeName}`,
      `Labels: ${params.snapshot.labels.join(', ') || 'none'}`,
      `Attachments Count: ${params.snapshot.attachments.length}`,
      '',
      fencedContext
    ].join('\n');

    return this.llmClient.generateStructured({
      executionId: params.executionId,
      jiraKey: params.snapshot.jiraKey,
      agentRole: 'REQUIREMENT_ANALYSIS',
      workflowState: 'CLASSIFYING',
      promptTemplate: this.prompts.ticketClassifier,
      userPrompt,
      schemaName: 'TicketClassificationOutput',
      outputSchema: TicketClassificationOutputSchema,
      budgetTracker: params.budgetTracker,
      overrideTier: 'fast-structured'
    });
  }

  public async validateRequirements(params: {
    readonly executionId: string;
    readonly snapshot: JiraIssueSnapshot;
    readonly classification: TicketClassificationOutput;
    readonly budgetTracker: ExecutionBudgetTracker;
  }): Promise<StructuredGenerationOutput<RequirementContract>> {
    const fencedContext = fenceJiraContentForAgent(
      params.snapshot.jiraKey,
      params.snapshot.title,
      params.snapshot.normalizedMarkdown,
      params.snapshot.comments.map((c) => ({
        author: c.authorDisplayName,
        body: c.bodyMarkdown
      }))
    );

    const userPrompt = [
      `Jira Key: ${params.snapshot.jiraKey}`,
      `Classified Type: ${params.classification.ticketType} (confidence: ${params.classification.confidence})`,
      `Pre-extracted Acceptance Criteria Hints: ${JSON.stringify(params.snapshot.acceptanceCriteria)}`,
      `Pre-extracted Test Cases Hints: ${JSON.stringify(params.snapshot.testCases)}`,
      `Pre-extracted UAT Points Hints: ${JSON.stringify(params.snapshot.uatPoints)}`,
      '',
      fencedContext
    ].join('\n');

    return this.llmClient.generateStructured({
      executionId: params.executionId,
      jiraKey: params.snapshot.jiraKey,
      agentRole: 'REQUIREMENT_ANALYSIS',
      workflowState: 'VALIDATING',
      promptTemplate: this.prompts.requirementValidator,
      userPrompt,
      schemaName: 'RequirementContract',
      outputSchema: RequirementContractSchema,
      budgetTracker: params.budgetTracker,
      overrideTier: 'fast-structured'
    });
  }
}
