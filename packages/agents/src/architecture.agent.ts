import {
  type ExecutionBudgetTracker,
  type MultiProviderLLMClient,
  PromptRegistry,
  type RegisteredPromptTemplate
} from '@ai-dlc/ai-core';
import { isProtectedRepositoryPath } from '@ai-dlc/policy-engine';
import {
  type ImplementationPlan,
  ImplementationPlanSchema,
  PolicyViolationError,
  type RequirementContract
} from '@ai-dlc/shared';
import type { RepositoryContextMap } from './repo-analysis.agent.js';

export interface PlanValidationResult {
  readonly plan: ImplementationPlan;
  readonly coveredAcIds: ReadonlyArray<string>;
  readonly missingAcIds: ReadonlyArray<string>;
  readonly protectedPathViolations: ReadonlyArray<string>;
}

export class ArchitectureAgent {
  private readonly llmClient: MultiProviderLLMClient;
  private readonly promptTemplate: RegisteredPromptTemplate;

  constructor(deps: { readonly llmClient: MultiProviderLLMClient }) {
    this.llmClient = deps.llmClient;
    const registry = new PromptRegistry();
    this.promptTemplate = registry.register({
      id: 'architecture-implementation-planner',
      semver: '1.0.0',
      systemInstructions: [
        'You are the Architecture & Planning Agent.',
        'Synthesize a step-by-step ImplementationPlan mapping 100% of extracted Acceptance Criteria (AC-01..AC-N) to concrete workspace-relative files to create/modify and verification tests.',
        'NEVER propose edits to protected governance files (.github/**, CODEOWNERS, .env*, Dockerfile*, *.pem, *.key).'
      ].join(' ')
    });
  }

  public async createValidatedPlan(params: {
    readonly executionId: string;
    readonly requirementContract: RequirementContract;
    readonly repoContext: RepositoryContextMap;
    readonly extraProtectedGlobs?: ReadonlyArray<string>;
    readonly budgetTracker: ExecutionBudgetTracker;
  }): Promise<PlanValidationResult> {
    const userPrompt = [
      `RequirementContract:\n${JSON.stringify(params.requirementContract, null, 2)}`,
      '',
      `RepositoryContextMap:\n${JSON.stringify(params.repoContext, null, 2)}`
    ].join('\n');

    const res = await this.llmClient.generateStructured({
      executionId: params.executionId,
      jiraKey: params.requirementContract.jiraKey,
      agentRole: 'ARCHITECTURE',
      workflowState: 'PLANNING',
      promptTemplate: this.promptTemplate,
      userPrompt,
      schemaName: 'ImplementationPlan',
      outputSchema: ImplementationPlanSchema,
      budgetTracker: params.budgetTracker,
      overrideTier: 'deep-reasoning'
    });

    const plan = res.data;

    // 1. Deterministic Protected-Path Pre-Flight Policy Check
    const protectedPathViolations: string[] = [];
    for (const task of plan.tasks) {
      for (const fileChange of task.targetFiles) {
        const check = isProtectedRepositoryPath(
          fileChange.path,
          params.extraProtectedGlobs
        );
        if (check.protected) {
          protectedPathViolations.push(
            `${fileChange.path}: ${check.reason ?? 'protected path'}`
          );
        }
      }
    }

    if (protectedPathViolations.length > 0) {
      throw new PolicyViolationError(
        'PLAN_PROTECTED_PATH_VIOLATION',
        `Implementation plan targets protected repository paths: ${protectedPathViolations.join('; ')}`,
        { protectedPathViolations }
      );
    }

    // 2. Deterministic 100% Acceptance Criteria Coverage Check
    const coveredSet = new Set<string>();
    for (const task of plan.tasks) {
      for (const acId of task.linkedAcIds) {
        coveredSet.add(acId);
      }
    }

    const requiredAcIds = params.requirementContract.criteria.map((c) => c.id);
    const missingAcIds = requiredAcIds.filter((id) => !coveredSet.has(id));
    if (missingAcIds.length > 0) {
      throw new PolicyViolationError(
        'PLAN_INCOMPLETE_AC_COVERAGE',
        `Implementation plan omits Acceptance Criteria: ${missingAcIds.join(', ')}`,
        { missingAcIds }
      );
    }

    return {
      plan,
      coveredAcIds: Array.from(coveredSet).sort(),
      missingAcIds: [],
      protectedPathViolations: []
    };
  }
}
