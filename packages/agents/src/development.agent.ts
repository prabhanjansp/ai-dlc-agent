import * as z from 'zod';
import {
  type ExecutionBudgetTracker,
  type MultiProviderLLMClient,
  PromptRegistry,
  type RegisteredPromptTemplate
} from '@ai-dlc/ai-core';
import type { HostGitBridge } from '@ai-dlc/execution-engine';
import type { SandboxFsMcpBundle } from '@ai-dlc/mcp';
import type { ImplementationPlan } from '@ai-dlc/shared';

export const DevelopmentPatchOutputSchema = z.object({
  summary: z.string().min(5),
  commitMessage: z.string().min(5),
  edits: z
    .array(
      z.object({
        relativePath: z.string().min(1),
        content: z.string(),
        rationale: z.string().min(3)
      })
    )
    .min(1)
});
export type DevelopmentPatchOutput = z.infer<typeof DevelopmentPatchOutputSchema>;

export interface DevelopmentExecutionResult {
  readonly summary: string;
  readonly commitSha: string;
  readonly diffStat: string;
  readonly modifiedFiles: ReadonlyArray<string>;
}

export class DevelopmentAgent {
  private readonly llmClient: MultiProviderLLMClient;
  private readonly sandboxMcp: SandboxFsMcpBundle;
  private readonly gitBridge: HostGitBridge;
  private readonly promptTemplate: RegisteredPromptTemplate;

  constructor(deps: {
    readonly llmClient: MultiProviderLLMClient;
    readonly sandboxMcp: SandboxFsMcpBundle;
    readonly gitBridge: HostGitBridge;
  }) {
    this.llmClient = deps.llmClient;
    this.sandboxMcp = deps.sandboxMcp;
    this.gitBridge = deps.gitBridge;
    const registry = new PromptRegistry();
    this.promptTemplate = registry.register({
      id: 'development-code-author',
      semver: '1.0.0',
      systemInstructions: [
        'You are the Development Agent for a strict TypeScript full-stack codebase.',
        'Generate clean, minimal, well-typed file edits implementing every task in the approved ImplementationPlan.',
        'Never emit hardcoded secrets or modify protected governance files (.github/**, CODEOWNERS, .env*).'
      ].join(' ')
    });
  }

  public async implementPlan(params: {
    readonly executionId: string;
    readonly plan: ImplementationPlan;
    readonly repairDiagnostics?: string;
    readonly humanReviewFeedback?: string;
    readonly budgetTracker: ExecutionBudgetTracker;
  }): Promise<DevelopmentExecutionResult> {
    const userPrompt = [
      `ImplementationPlan:\n${JSON.stringify(params.plan, null, 2)}`,
      ...(params.repairDiagnostics
        ? ['', `REPAIR DIAGNOSTICS TO FIX:\n${params.repairDiagnostics}`]
        : []),
      ...(params.humanReviewFeedback
        ? ['', `HUMAN REVIEW FEEDBACK TO ADDRESS:\n${params.humanReviewFeedback}`]
        : [])
    ].join('\n');

    const res = await this.llmClient.generateStructured({
      executionId: params.executionId,
      jiraKey: params.plan.jiraKey,
      agentRole: 'DEVELOPMENT',
      workflowState: 'DEVELOPING',
      promptTemplate: this.promptTemplate,
      userPrompt,
      schemaName: 'DevelopmentPatchOutput',
      outputSchema: DevelopmentPatchOutputSchema,
      budgetTracker: params.budgetTracker,
      overrideTier: 'deep-reasoning'
    });

    const modifiedFiles: string[] = [];
    for (const edit of res.data.edits) {
      await this.sandboxMcp.handlers.writeFile({
        agentRole: 'DEVELOPMENT',
        workflowState: 'DEVELOPING',
        relativePath: edit.relativePath,
        content: edit.content
      });
      modifiedFiles.push(edit.relativePath);
    }

    const { commitSha, diffStat } = await this.gitBridge.stageAndCommit(
      res.data.commitMessage
    );

    return {
      summary: res.data.summary,
      commitSha,
      diffStat,
      modifiedFiles
    };
  }
}
