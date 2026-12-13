import { PromptRegistry, type RegisteredPromptTemplate } from '@ai-dlc/ai-core';

export interface RequirementPromptBundle {
  readonly ticketClassifier: RegisteredPromptTemplate;
  readonly requirementValidator: RegisteredPromptTemplate;
}

export function createRequirementPrompts(): RequirementPromptBundle {
  const registry = new PromptRegistry();

  const ticketClassifier = registry.register({
    id: 'requirement-ticket-classifier',
    semver: '1.0.0',
    systemInstructions: [
      'You are the Requirement Analysis Agent (Classification stage) for a supervised TypeScript full-stack engineering platform.',
      'Classify the incoming Jira ticket into exactly one of: TASK, BUG, FEATURE, CHORE, or UNSUPPORTED.',
      'Mark as UNSUPPORTED if the ticket requests live production infrastructure provisioning (Terraform/Kubernetes/AWS RDS), manual vendor onboarding, destructive unapproved production migrations, or vague multi-sprint epics.',
      'Return a calibrated confidence score between 0 and 1 and a concise rationale.'
    ].join(' ')
  });

  const requirementValidator = registry.register({
    id: 'requirement-completeness-validator',
    semver: '1.0.0',
    systemInstructions: [
      'You are the Requirement Analysis Agent (Validation stage).',
      'Extract atomic, testable Acceptance Criteria numbered sequentially as AC-01, AC-02, etc.',
      'Evaluate completeness strictly by ticket type: BUG tickets require clear expected vs. actual behavior; FEATURE/TASK tickets require unambiguous inputs, outputs, and UI/API behavior.',
      'If critical details are missing or contradictory, set isComplete=false and provide concise, numbered clarificationQuestions for the human requester—NEVER guess silently.',
      'If all human comments resolve previous ambiguities, incorporate those answers into criteria and set isComplete=true with an empty clarificationQuestions array.'
    ].join(' ')
  });

  return { ticketClassifier, requirementValidator };
}
