import type { ExecutionTransitionRepository } from '@ai-dlc/database';
import type { JiraMcpBundle } from '@ai-dlc/mcp';
import {
  assertStateTransition,
  POLICY_RULE_VERSION
} from '@ai-dlc/policy-engine';
import {
  type ReleaseDocumentationInput,
  renderJiraClosureComment,
  renderReleaseDocumentationMarkdown
} from '@ai-dlc/skills';

export interface DocumentationClosureResult {
  readonly state: 'COMPLETED';
  readonly artifactType: 'RELEASE_DOCUMENTATION';
  readonly documentationMarkdown: string;
  readonly jiraCommentId: string;
  readonly jiraTransitionedTo: string;
  readonly sandboxCleanedUp: boolean;
}

export class DocumentationAgent {
  private readonly jiraMcp: JiraMcpBundle;
  private readonly transitionRepo: ExecutionTransitionRepository;

  constructor(deps: {
    readonly jiraMcp: JiraMcpBundle;
    readonly transitionRepo: ExecutionTransitionRepository;
  }) {
    this.jiraMcp = deps.jiraMcp;
    this.transitionRepo = deps.transitionRepo;
  }

  /**
   * Generates RELEASE_DOCUMENTATION, posts an idempotent closure summary with merge SHA to Jira,
   * transitions the Jira ticket to the target done status, tears down sandbox resources,
   * and finalizes the execution state (DOCUMENTING -> COMPLETED).
   */
  public async finalizeDocumentationAndCloseJira(params: {
    readonly documentation: ReleaseDocumentationInput;
    readonly targetJiraStatusName?: string;
    readonly cleanupSandbox?: () => Promise<void>;
  }): Promise<DocumentationClosureResult> {
    const targetStatus = params.targetJiraStatusName ?? 'Done';
    const documentationMarkdown = renderReleaseDocumentationMarkdown(
      params.documentation
    );
    const closureComment = renderJiraClosureComment(params.documentation);

    const commentRes = (await this.jiraMcp.handlers.jiraPostComment({
      agentRole: 'DOCUMENTATION',
      workflowState: 'DOCUMENTING',
      issueKey: params.documentation.jiraKey,
      body: closureComment,
      correlationMarker: `exec=${params.documentation.executionId}:step=DOCUMENTING:closure`
    })) as { commentId?: string };

    const transitionRes = (await this.jiraMcp.handlers.jiraTransitionIssue({
      agentRole: 'DOCUMENTATION',
      workflowState: 'DOCUMENTING',
      issueKey: params.documentation.jiraKey,
      targetStatusName: targetStatus
    })) as { targetStatusName?: string };

    let sandboxCleanedUp = false;
    if (params.cleanupSandbox) {
      await params.cleanupSandbox();
      sandboxCleanedUp = true;
    }

    assertStateTransition('DOCUMENTING', 'COMPLETED', {
      documentationAndJiraClosed: true
    });

    await this.transitionRepo.recordTransition({
      executionId: params.documentation.executionId,
      expectedFromState: 'DOCUMENTING',
      toState: 'COMPLETED',
      actorType: 'AGENT',
      actorId: 'DOCUMENTATION',
      policyRuleVersion: POLICY_RULE_VERSION,
      headCommitSha: params.documentation.mergeCommitSha,
      payload: {
        prNumber: params.documentation.prNumber,
        mergeCommitSha: params.documentation.mergeCommitSha,
        jiraKey: params.documentation.jiraKey,
        jiraTransitionedTo: transitionRes.targetStatusName ?? targetStatus,
        jiraCommentId: commentRes.commentId ?? '',
        sandboxCleanedUp,
        artifactType: 'RELEASE_DOCUMENTATION'
      }
    });

    return {
      state: 'COMPLETED',
      artifactType: 'RELEASE_DOCUMENTATION',
      documentationMarkdown,
      jiraCommentId: commentRes.commentId ?? '',
      jiraTransitionedTo: transitionRes.targetStatusName ?? targetStatus,
      sandboxCleanedUp
    };
  }
}
