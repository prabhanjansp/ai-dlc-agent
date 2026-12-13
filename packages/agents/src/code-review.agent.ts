import * as z from 'zod';
import {
  type ExecutionBudgetTracker,
  type MultiProviderLLMClient,
  PromptRegistry,
  type RegisteredPromptTemplate,
  wrapUntrustedContent
} from '@ai-dlc/ai-core';
import {
  type AiReviewVerdict,
  type LlmProviderName,
  type RequirementContract
} from '@ai-dlc/shared';

export const IndependentReviewReportSchema = z.object({
  verdict: z.enum(['PASS', 'PASS_WITH_ADVISORIES', 'BLOCK']),
  summary: z.string().min(5),
  criteriaVerification: z.array(
    z.object({
      acId: z.string().regex(/^AC-\d{2,}$/),
      verified: z.boolean(),
      evidence: z.string().min(3)
    })
  ),
  blockingFindings: z.array(z.string()).default([]),
  advisories: z.array(z.string()).default([])
});

export type IndependentReviewReport = z.infer<
  typeof IndependentReviewReportSchema
> & {
  readonly reviewerProvider: LlmProviderName;
  readonly reviewerModelId: string;
  readonly traceabilityComplete: boolean;
};

export class CodeReviewAgent {
  private readonly llmClient: MultiProviderLLMClient;
  private readonly promptTemplate: RegisteredPromptTemplate;

  constructor(deps: { readonly llmClient: MultiProviderLLMClient }) {
    this.llmClient = deps.llmClient;
    const registry = new PromptRegistry();
    this.promptTemplate = registry.register({
      id: 'independent-code-reviewer',
      semver: '1.0.0',
      systemInstructions: [
        'You are the Independent Adversarial Code Review Agent.',
        'You have NO access to the author agent chain-of-thought. Audit the git diff strictly against every Acceptance Criterion (AC-01..AC-N), repository conventions, edge cases, error handling, and security.',
        'Verify each AC-XX explicitly in criteriaVerification. Return verdict=BLOCK if ANY acceptance criterion is unimplemented, untested, or contains a bug or security flaw.'
      ].join(' ')
    });
  }

  public async reviewDiff(params: {
    readonly executionId: string;
    readonly requirementContract: RequirementContract;
    readonly architecturalConventions: ReadonlyArray<string>;
    readonly gitDiff: string;
    readonly qualityAndSecuritySummary: Record<string, unknown>;
    readonly authorProvider?: LlmProviderName;
    readonly budgetTracker: ExecutionBudgetTracker;
  }): Promise<IndependentReviewReport> {
    const fencedDiff = wrapUntrustedContent(
      `git_diff_${params.requirementContract.jiraKey}`,
      params.gitDiff.slice(0, 16_000)
    );

    const userPrompt = [
      `RequirementContract:\n${JSON.stringify(params.requirementContract, null, 2)}`,
      '',
      `Repository Conventions:\n${JSON.stringify(params.architecturalConventions)}`,
      '',
      `Quality & Security Summary:\n${JSON.stringify(params.qualityAndSecuritySummary)}`,
      '',
      fencedDiff
    ].join('\n');

    const res = await this.llmClient.generateStructured({
      executionId: params.executionId,
      jiraKey: params.requirementContract.jiraKey,
      agentRole: 'CODE_REVIEW',
      workflowState: 'AI_REVIEW',
      promptTemplate: this.promptTemplate,
      userPrompt,
      schemaName: 'IndependentReviewReport',
      outputSchema: IndependentReviewReportSchema,
      budgetTracker: params.budgetTracker,
      overrideTier: 'independent-critic',
      authorProviderToDifferentiateFrom: params.authorProvider
    });

    // Deterministic Traceability Guard: EVERY required AC-XX must be explicitly verified=true
    const verifiedMap = new Map(
      res.data.criteriaVerification.map((c) => [c.acId, c.verified])
    );
    const unverifiedAcIds = params.requirementContract.criteria
      .map((c) => c.id)
      .filter((id) => verifiedMap.get(id) !== true);

    const traceabilityComplete = unverifiedAcIds.length === 0;
    const blockingFindings = [...res.data.blockingFindings];
    let verdict: AiReviewVerdict = res.data.verdict;

    if (!traceabilityComplete) {
      verdict = 'BLOCK';
      blockingFindings.push(
        `Unverified Acceptance Criteria: ${unverifiedAcIds.join(', ')}`
      );
    }

    return {
      ...res.data,
      verdict,
      blockingFindings,
      traceabilityComplete,
      reviewerProvider: res.provider,
      reviewerModelId: res.modelId
    };
  }
}
