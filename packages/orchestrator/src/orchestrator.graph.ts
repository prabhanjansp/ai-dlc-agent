import {
  Annotation,
  type BaseCheckpointSaver,
  END,
  MemorySaver,
  START,
  StateGraph
} from '@langchain/langgraph';
import type {
  ArchitectureAgent,
  ClarificationLoopCoordinator,
  RepositoryAnalysisAgent,
  RepositoryContextMap,
  TicketClassificationOutput
} from '@ai-dlc/agents';
import type { ExecutionBudgetTracker } from '@ai-dlc/ai-core';
import type { ExecutionTransitionRepository } from '@ai-dlc/database';
import {
  assertStateTransition,
  POLICY_RULE_VERSION
} from '@ai-dlc/policy-engine';
import type {
  ImplementationPlan,
  RequirementContract,
  WorkflowState
} from '@ai-dlc/shared';

export const AiDlcGraphAnnotation = Annotation.Root({
  executionId: Annotation<string>(),
  jiraKey: Annotation<string>(),
  workflowState: Annotation<WorkflowState>({
    reducer: (_prev, next) => next,
    default: () => 'RECEIVED'
  }),
  classification: Annotation<TicketClassificationOutput | null>({
    reducer: (_prev, next) => next,
    default: () => null
  }),
  requirementContract: Annotation<RequirementContract | null>({
    reducer: (_prev, next) => next,
    default: () => null
  }),
  repoContext: Annotation<RepositoryContextMap | null>({
    reducer: (_prev, next) => next,
    default: () => null
  }),
  implementationPlan: Annotation<ImplementationPlan | null>({
    reducer: (_prev, next) => next,
    default: () => null
  }),
  interrupted: Annotation<boolean>({
    reducer: (_prev, next) => next,
    default: () => false
  }),
  inboundClarificationReply: Annotation<string | null>({
    reducer: (_prev, next) => next,
    default: () => null
  }),
  failureReason: Annotation<string | null>({
    reducer: (_prev, next) => next,
    default: () => null
  })
});

export type AiDlcGraphState = typeof AiDlcGraphAnnotation.State;

export interface OrchestratorGraphDeps {
  readonly clarificationCoordinator: ClarificationLoopCoordinator;
  readonly repoAnalysisAgent: RepositoryAnalysisAgent;
  readonly architectureAgent: ArchitectureAgent;
  readonly transitionRepo: ExecutionTransitionRepository;
  readonly budgetTrackerFactory: (executionId: string) => ExecutionBudgetTracker;
  readonly checkpointer?: BaseCheckpointSaver;
}

export function createOrchestratorGraph(deps: OrchestratorGraphDeps) {
  const checkpointer = deps.checkpointer ?? new MemorySaver();

  const graph = new StateGraph(AiDlcGraphAnnotation)
    .addNode('intake_and_validate', async (state) => {
      const budgetTracker = deps.budgetTrackerFactory(state.executionId);

      // Resuming from BLOCKED_CLARIFICATION with human reply
      if (
        state.workflowState === 'BLOCKED_CLARIFICATION' &&
        state.inboundClarificationReply &&
        state.classification
      ) {
        const resumed =
          await deps.clarificationCoordinator.handleInboundClarificationComment({
            executionId: state.executionId,
            jiraKey: state.jiraKey,
            commentBodyMarkdown: state.inboundClarificationReply,
            priorClassification: state.classification,
            budgetTracker
          });

        if (!resumed.resumed) {
          return {
            interrupted: true,
            inboundClarificationReply: null
          };
        }

        const out = resumed.outcome;
        return {
          workflowState: out.state,
          interrupted: out.interrupt,
          inboundClarificationReply: null,
          classification: out.classification,
          requirementContract:
            out.state === 'FAILED' ? null : out.requirementContract,
          failureReason: out.state === 'FAILED' ? out.failureReason : null
        };
      }

      // Fresh RECEIVED intake
      const outcome =
        await deps.clarificationCoordinator.runIntakeClassificationAndValidation({
          executionId: state.executionId,
          jiraKey: state.jiraKey,
          budgetTracker
        });

      return {
        workflowState: outcome.state,
        interrupted: outcome.interrupt,
        classification: outcome.classification,
        requirementContract:
          outcome.state === 'FAILED' ? null : outcome.requirementContract,
        failureReason: outcome.state === 'FAILED' ? outcome.failureReason : null
      };
    })
    .addNode('analyze_repository', async (state) => {
      if (!state.requirementContract) {
        throw new Error('Cannot run analyze_repository without RequirementContract');
      }
      const budgetTracker = deps.budgetTrackerFactory(state.executionId);
      const keywords = state.requirementContract.summary
        .split(/\s+/)
        .filter((w) => w.length >= 4)
        .slice(0, 4);

      const repoContext = await deps.repoAnalysisAgent.analyzeRepository({
        executionId: state.executionId,
        requirementContract: state.requirementContract,
        searchKeywords: keywords.length > 0 ? keywords : ['Controller'],
        budgetTracker
      });

      assertStateTransition('ANALYZING', 'PLANNING');
      await deps.transitionRepo.recordTransition({
        executionId: state.executionId,
        expectedFromState: 'ANALYZING',
        toState: 'PLANNING',
        actorType: 'AGENT',
        actorId: 'REPO_ANALYSIS',
        policyRuleVersion: POLICY_RULE_VERSION
      });

      return {
        workflowState: 'PLANNING' as WorkflowState,
        repoContext
      };
    })
    .addNode('plan_architecture', async (state) => {
      if (!state.requirementContract || !state.repoContext) {
        throw new Error(
          'Cannot run plan_architecture without RequirementContract and RepositoryContextMap'
        );
      }
      const budgetTracker = deps.budgetTrackerFactory(state.executionId);
      const validatedPlan = await deps.architectureAgent.createValidatedPlan({
        executionId: state.executionId,
        requirementContract: state.requirementContract,
        repoContext: state.repoContext,
        budgetTracker
      });

      return {
        implementationPlan: validatedPlan.plan
      };
    })
    .addEdge(START, 'intake_and_validate')
    .addConditionalEdges('intake_and_validate', (state) => {
      if (state.workflowState === 'ANALYZING') {
        return 'analyze_repository';
      }
      return END;
    })
    .addEdge('analyze_repository', 'plan_architecture')
    .addEdge('plan_architecture', END);

  return graph.compile({ checkpointer });
}
