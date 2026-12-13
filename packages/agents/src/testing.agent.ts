import * as z from 'zod';
import {
  type ExecutionBudgetTracker,
  type MultiProviderLLMClient,
  PromptRegistry,
  type RegisteredPromptTemplate
} from '@ai-dlc/ai-core';
import type { HostGitBridge } from '@ai-dlc/execution-engine';
import type { SandboxFsMcpBundle } from '@ai-dlc/mcp';
import type { ImplementationPlan, RequirementContract } from '@ai-dlc/shared';

export const TestingSuitePatchSchema = z.object({
  summary: z.string().min(5),
  testFiles: z
    .array(
      z.object({
        relativePath: z.string().min(1),
        content: z.string(),
        linkedAcIds: z.array(z.string().regex(/^AC-\d{2,}$/)).min(1)
      })
    )
    .min(1)
});
export type TestingSuitePatch = z.infer<typeof TestingSuitePatchSchema>;

export interface TestingStageOutcome {
  readonly passed: boolean;
  readonly testFilesWritten: ReadonlyArray<string>;
  readonly commitSha: string;
  readonly exitCode: number;
  readonly diagnostics: string;
}

export class TestingAgent {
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
      id: 'testing-suite-author',
      semver: '1.0.0',
      systemInstructions: [
        'You are the Testing Agent.',
        'Author deterministic unit, integration, or Playwright tests covering 100% of extracted Acceptance Criteria (AC-01..AC-N).',
        'You may ONLY create or edit test files (*.spec.ts, *.test.ts, tests/**, e2e/**); NEVER modify production source files.'
      ].join(' ')
    });
  }

  public async authorAndRunTests(params: {
    readonly executionId: string;
    readonly requirementContract: RequirementContract;
    readonly plan: ImplementationPlan;
    readonly gitDiff: string;
    readonly budgetTracker: ExecutionBudgetTracker;
  }): Promise<TestingStageOutcome> {
    const userPrompt = [
      `RequirementContract:\n${JSON.stringify(params.requirementContract, null, 2)}`,
      '',
      `ImplementationPlan:\n${JSON.stringify(params.plan, null, 2)}`,
      '',
      `Current Git Diff:\n${params.gitDiff.slice(0, 8000)}`
    ].join('\n');

    const res = await this.llmClient.generateStructured({
      executionId: params.executionId,
      jiraKey: params.requirementContract.jiraKey,
      agentRole: 'TESTING',
      workflowState: 'TESTING',
      promptTemplate: this.promptTemplate,
      userPrompt,
      schemaName: 'TestingSuitePatch',
      outputSchema: TestingSuitePatchSchema,
      budgetTracker: params.budgetTracker,
      overrideTier: 'deep-reasoning'
    });

    const written: string[] = [];
    for (const tf of res.data.testFiles) {
      await this.sandboxMcp.handlers.writeFile({
        agentRole: 'TESTING',
        workflowState: 'TESTING',
        relativePath: tf.relativePath,
        content: tf.content
      });
      written.push(tf.relativePath);
    }

    const { commitSha } = await this.gitBridge.stageAndCommit(
      `test(${params.requirementContract.jiraKey}): add automated tests for ${params.requirementContract.criteria.map((c) => c.id).join(', ')}`
    );

    const execRes = await this.sandboxMcp.handlers.execCommand({
      agentRole: 'TESTING',
      workflowState: 'TESTING',
      executable: 'pnpm',
      args: ['test']
    });

    return {
      passed: execRes.exitCode === 0,
      testFilesWritten: written,
      commitSha,
      exitCode: execRes.exitCode,
      diagnostics:
        execRes.exitCode === 0
          ? 'All tests passed'
          : (execRes.stderr || execRes.stdout).slice(0, 2000)
    };
  }
}
