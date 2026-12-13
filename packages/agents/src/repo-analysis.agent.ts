import * as z from 'zod';
import {
  type ExecutionBudgetTracker,
  type MultiProviderLLMClient,
  PromptRegistry,
  type RegisteredPromptTemplate,
  wrapUntrustedContent
} from '@ai-dlc/ai-core';
import type { RepoIntelMcpBundle } from '@ai-dlc/mcp';
import type { RequirementContract } from '@ai-dlc/shared';

export const RepositoryContextMapSchema = z.object({
  detectedFrameworks: z.array(z.string()),
  relevantFiles: z.array(
    z.object({
      path: z.string().min(1),
      role: z.string().min(2),
      reason: z.string().min(3)
    })
  ),
  architecturalConventions: z.array(z.string()),
  suggestedTestPatterns: z.array(z.string())
});
export type RepositoryContextMap = z.infer<typeof RepositoryContextMapSchema>;

export class RepositoryAnalysisAgent {
  private readonly repoMcp: RepoIntelMcpBundle;
  private readonly llmClient: MultiProviderLLMClient;
  private readonly promptTemplate: RegisteredPromptTemplate;

  constructor(deps: {
    readonly repoMcp: RepoIntelMcpBundle;
    readonly llmClient: MultiProviderLLMClient;
  }) {
    this.repoMcp = deps.repoMcp;
    this.llmClient = deps.llmClient;
    const registry = new PromptRegistry();
    this.promptTemplate = registry.register({
      id: 'repository-analysis-synthesizer',
      semver: '1.0.0',
      systemInstructions: [
        'You are the Repository Analysis Agent.',
        'Given deterministic manifest scans, lexical ripgrep matches, and TypeScript AST dependency graphs, identify the exact files relevant to the RequirementContract, the repository conventions to follow, and matching test patterns.'
      ].join(' ')
    });
  }

  public async analyzeRepository(params: {
    readonly executionId: string;
    readonly requirementContract: RequirementContract;
    readonly searchKeywords: ReadonlyArray<string>;
    readonly budgetTracker: ExecutionBudgetTracker;
  }): Promise<RepositoryContextMap> {
    const manifests = await this.repoMcp.handlers.scanManifests({
      agentRole: 'REPO_ANALYSIS',
      workflowState: 'ANALYZING'
    });

    const candidateFiles = new Set<string>();
    const lexicalSnippets: Array<{ path: string; line: number; text: string }> = [];

    for (const kw of params.searchKeywords.slice(0, 4)) {
      const matches = await this.repoMcp.handlers.searchLexical({
        agentRole: 'REPO_ANALYSIS',
        workflowState: 'ANALYZING',
        query: kw,
        maxMatches: 12
      });
      for (const m of matches) {
        if (m.relativePath.endsWith('.ts') || m.relativePath.endsWith('.tsx')) {
          candidateFiles.add(m.relativePath);
        }
        lexicalSnippets.push({
          path: m.relativePath,
          line: m.lineNumber,
          text: m.lineText
        });
      }
    }

    const astSlice =
      candidateFiles.size > 0
        ? await this.repoMcp.handlers.analyzeAst({
            agentRole: 'REPO_ANALYSIS',
            workflowState: 'ANALYZING',
            entryRelativePaths: Array.from(candidateFiles).slice(0, 12)
          })
        : { files: [], edges: [] };

    const fencedRepoFacts = wrapUntrustedContent(
      'repository_static_analysis',
      JSON.stringify(
        {
          detectedFrameworks: manifests.detectedFrameworks,
          conventionDocs: manifests.conventionDocs,
          workspaces: manifests.manifests.map((m) => ({
            name: m.name,
            path: m.relativePath,
            scripts: Object.keys(m.scripts)
          })),
          lexicalSnippets: lexicalSnippets.slice(0, 25),
          astFiles: astSlice.files,
          astEdges: astSlice.edges
        },
        null,
        2
      )
    );

    const userPrompt = [
      `Jira Key: ${params.requirementContract.jiraKey}`,
      `Summary: ${params.requirementContract.summary}`,
      `Acceptance Criteria: ${JSON.stringify(params.requirementContract.criteria)}`,
      '',
      fencedRepoFacts
    ].join('\n');

    const res = await this.llmClient.generateStructured({
      executionId: params.executionId,
      jiraKey: params.requirementContract.jiraKey,
      agentRole: 'REPO_ANALYSIS',
      workflowState: 'ANALYZING',
      promptTemplate: this.promptTemplate,
      userPrompt,
      schemaName: 'RepositoryContextMap',
      outputSchema: RepositoryContextMapSchema,
      budgetTracker: params.budgetTracker,
      overrideTier: 'deep-reasoning'
    });

    return res.data;
  }
}
