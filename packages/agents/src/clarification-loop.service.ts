import type { ExecutionBudgetTracker } from '@ai-dlc/ai-core';
import type { ExecutionTransitionRepository } from '@ai-dlc/database';
import { isAgentAuthoredComment } from '@ai-dlc/integrations';
import {
  assertStateTransition,
  POLICY_RULE_VERSION
} from '@ai-dlc/policy-engine';
import {
  type RequirementContract,
  SUPPORTED_TICKET_TYPES,
  type WorkflowState
} from '@ai-dlc/shared';
import type { JiraAgent } from './jira.agent.js';
import type {
  RequirementAnalysisAgent,
  TicketClassificationOutput
} from './requirement-analysis.agent.js';

export type IntakeValidationOutcome =
  | {
      readonly state: 'ANALYZING';
      readonly interrupt: false;
      readonly classification: TicketClassificationOutput;
      readonly requirementContract: RequirementContract;
    }
  | {
      readonly state: 'BLOCKED_CLARIFICATION';
      readonly interrupt: true;
      readonly classification: TicketClassificationOutput;
      readonly requirementContract: RequirementContract;
      readonly clarificationCommentId: string;
    }
  | {
      readonly state: 'FAILED';
      readonly interrupt: false;
      readonly failureCode: string;
      readonly failureReason: string;
      readonly classification: TicketClassificationOutput;
    };

export type ClarificationResumeOutcome =
  | {
      readonly resumed: false;
      readonly reason: 'AGENT_AUTHORED_COMMENT';
    }
  | {
      readonly resumed: true;
      readonly outcome: IntakeValidationOutcome;
    };

export class ClarificationLoopCoordinator {
  private readonly jiraAgent: JiraAgent;
  private readonly reqAgent: RequirementAnalysisAgent;
  private readonly transitionRepo: ExecutionTransitionRepository;
  private readonly minClassificationConfidence: number;

  constructor(deps: {
    readonly jiraAgent: JiraAgent;
    readonly requirementAnalysisAgent: RequirementAnalysisAgent;
    readonly transitionRepo: ExecutionTransitionRepository;
    readonly minClassificationConfidence?: number;
  }) {
    this.jiraAgent = deps.jiraAgent;
    this.reqAgent = deps.requirementAnalysisAgent;
    this.transitionRepo = deps.transitionRepo;
    this.minClassificationConfidence = deps.minClassificationConfidence ?? 0.7;
  }

  /**
   * Executes RECEIVED -> CLASSIFYING -> VALIDATING -> (ANALYZING | BLOCKED_CLARIFICATION | FAILED)
   * with PolicyEngine validation and atomic DB event/audit persistence at every step.
   */
  public async runIntakeClassificationAndValidation(params: {
    readonly executionId: string;
    readonly jiraKey: string;
    readonly budgetTracker: ExecutionBudgetTracker;
  }): Promise<IntakeValidationOutcome> {
    await this.transition('RECEIVED', 'CLASSIFYING', params.executionId, 'ORCHESTRATOR', 'orchestrator');

    const snapshot = await this.jiraAgent.fetchIssueSnapshot(
      params.jiraKey,
      'CLASSIFYING'
    );
    const classified = await this.reqAgent.classifyTicket({
      executionId: params.executionId,
      snapshot,
      budgetTracker: params.budgetTracker
    });

    const isSupported = SUPPORTED_TICKET_TYPES.has(classified.data.ticketType);
    const meetsConfidence =
      classified.data.confidence >= this.minClassificationConfidence;

    if (!isSupported || !meetsConfidence) {
      const failureCode = !isSupported
        ? 'UNSUPPORTED_TICKET_TYPE'
        : 'LOW_CLASSIFICATION_CONFIDENCE';
      const failureReason = !isSupported
        ? `Ticket classified as ${classified.data.ticketType}: ${classified.data.rationale}`
        : `Classification confidence ${classified.data.confidence} below threshold ${this.minClassificationConfidence}`;

      await this.transition(
        'CLASSIFYING',
        'FAILED',
        params.executionId,
        'AGENT',
        'REQUIREMENT_ANALYSIS',
        {},
        { failureCode, failureReason }
      );

      await this.jiraAgent.postStatusUpdate({
        executionId: params.executionId,
        issueKey: params.jiraKey,
        workflowState: 'FAILED',
        message: `AI-DLC Agent cannot process this ticket automatically (${failureCode}): ${failureReason}`,
        sequenceNo: 2
      });

      return {
        state: 'FAILED',
        interrupt: false,
        failureCode,
        failureReason,
        classification: classified.data
      };
    }

    await this.transition(
      'CLASSIFYING',
      'VALIDATING',
      params.executionId,
      'AGENT',
      'REQUIREMENT_ANALYSIS',
      {
        ticketType: classified.data.ticketType,
        classificationConfidence: classified.data.confidence,
        minClassificationConfidence: this.minClassificationConfidence
      }
    );

    return this.runValidationStage({
      executionId: params.executionId,
      jiraKey: params.jiraKey,
      classification: classified.data,
      budgetTracker: params.budgetTracker
    });
  }

  /**
   * Handles an inbound Jira comment while paused in BLOCKED_CLARIFICATION.
   * Ignores bot's own [ai-dlc:...] comments to prevent infinite self-reply loops;
   * resumes BLOCKED_CLARIFICATION -> VALIDATING -> (ANALYZING | BLOCKED_CLARIFICATION) on human reply.
   */
  public async handleInboundClarificationComment(params: {
    readonly executionId: string;
    readonly jiraKey: string;
    readonly commentBodyMarkdown: string;
    readonly priorClassification: TicketClassificationOutput;
    readonly budgetTracker: ExecutionBudgetTracker;
  }): Promise<ClarificationResumeOutcome> {
    if (isAgentAuthoredComment(params.commentBodyMarkdown)) {
      return { resumed: false, reason: 'AGENT_AUTHORED_COMMENT' };
    }

    await this.transition(
      'BLOCKED_CLARIFICATION',
      'VALIDATING',
      params.executionId,
      'HUMAN',
      'jira-human-comment',
      { hasHumanClarificationReply: true }
    );

    const outcome = await this.runValidationStage({
      executionId: params.executionId,
      jiraKey: params.jiraKey,
      classification: params.priorClassification,
      budgetTracker: params.budgetTracker
    });

    return { resumed: true, outcome };
  }

  private async runValidationStage(params: {
    readonly executionId: string;
    readonly jiraKey: string;
    readonly classification: TicketClassificationOutput;
    readonly budgetTracker: ExecutionBudgetTracker;
  }): Promise<IntakeValidationOutcome> {
    const freshSnapshot = await this.jiraAgent.fetchIssueSnapshot(
      params.jiraKey,
      'VALIDATING'
    );
    const validated = await this.reqAgent.validateRequirements({
      executionId: params.executionId,
      snapshot: freshSnapshot,
      classification: params.classification,
      budgetTracker: params.budgetTracker
    });

    const contract = validated.data;
    if (contract.isComplete && contract.criteria.length > 0) {
      await this.transition(
        'VALIDATING',
        'ANALYZING',
        params.executionId,
        'AGENT',
        'REQUIREMENT_ANALYSIS',
        {
          requirementsComplete: true,
          criteriaCount: contract.criteria.length
        }
      );

      return {
        state: 'ANALYZING',
        interrupt: false,
        classification: params.classification,
        requirementContract: contract
      };
    }

    const questions =
      contract.clarificationQuestions.length > 0
        ? contract.clarificationQuestions
        : ['Please provide explicit, testable acceptance criteria for this ticket.'];

    const { event } = await this.transition(
      'VALIDATING',
      'BLOCKED_CLARIFICATION',
      params.executionId,
      'AGENT',
      'REQUIREMENT_ANALYSIS',
      { clarificationQuestionsCount: questions.length }
    );

    const commentRes = await this.jiraAgent.postClarificationQuestions({
      executionId: params.executionId,
      issueKey: params.jiraKey,
      questions,
      sequenceNo: event.sequenceNo
    });

    return {
      state: 'BLOCKED_CLARIFICATION',
      interrupt: true,
      classification: params.classification,
      requirementContract: { ...contract, clarificationQuestions: questions },
      clarificationCommentId: commentRes.commentId
    };
  }

  private async transition(
    fromState: WorkflowState,
    toState: WorkflowState,
    executionId: string,
    actorType: 'ORCHESTRATOR' | 'AGENT' | 'HUMAN',
    actorId: string,
    guardCtx: Parameters<typeof assertStateTransition>[2] = {},
    failureMeta?: { failureCode: string; failureReason: string }
  ) {
    assertStateTransition(fromState, toState, guardCtx);
    return this.transitionRepo.recordTransition({
      executionId,
      expectedFromState: fromState,
      toState,
      actorType,
      actorId,
      policyRuleVersion: POLICY_RULE_VERSION,
      failureCode: failureMeta?.failureCode,
      failureReason: failureMeta?.failureReason
    });
  }
}
