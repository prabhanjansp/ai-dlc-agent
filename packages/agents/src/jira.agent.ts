import {
  type JiraIssueSnapshot,
  JiraIssueSnapshotSchema,
  type PostIdempotentCommentResult
} from '@ai-dlc/integrations';
import type { JiraMcpBundle } from '@ai-dlc/mcp';
import type { WorkflowState } from '@ai-dlc/shared';

export class JiraAgent {
  private readonly jiraMcp: JiraMcpBundle;

  constructor(deps: { readonly jiraMcp: JiraMcpBundle }) {
    this.jiraMcp = deps.jiraMcp;
  }

  public async fetchIssueSnapshot(
    issueKey: string,
    workflowState: WorkflowState
  ): Promise<JiraIssueSnapshot> {
    const raw = await this.jiraMcp.handlers.jiraReadIssue({
      agentRole: 'JIRA',
      workflowState,
      issueKey
    });
    return JiraIssueSnapshotSchema.parse(raw);
  }

  public async postClarificationQuestions(params: {
    readonly executionId: string;
    readonly issueKey: string;
    readonly questions: ReadonlyArray<string>;
    readonly sequenceNo: number;
  }): Promise<PostIdempotentCommentResult> {
    const numbered = params.questions
      .map((q, idx) => `${idx + 1}. ${q.trim()}`)
      .join('\n');

    const body = [
      'AI-DLC Agent requires clarification before implementation can proceed:',
      '',
      numbered,
      '',
      'Please reply in a comment on this issue (or via the Operator Dashboard) to resume execution.'
    ].join('\n');

    const res = await this.jiraMcp.handlers.jiraPostComment({
      agentRole: 'JIRA',
      workflowState: 'BLOCKED_CLARIFICATION',
      issueKey: params.issueKey,
      body,
      correlationMarker: `exec=${params.executionId}:step=BLOCKED_CLARIFICATION:seq=${params.sequenceNo}`
    });

    return res as unknown as PostIdempotentCommentResult;
  }

  public async postStatusUpdate(params: {
    readonly executionId: string;
    readonly issueKey: string;
    readonly workflowState: WorkflowState;
    readonly message: string;
    readonly sequenceNo: number;
  }): Promise<PostIdempotentCommentResult> {
    const res = await this.jiraMcp.handlers.jiraPostComment({
      agentRole: 'JIRA',
      workflowState: params.workflowState,
      issueKey: params.issueKey,
      body: params.message,
      correlationMarker: `exec=${params.executionId}:step=${params.workflowState}:seq=${params.sequenceNo}`
    });

    return res as unknown as PostIdempotentCommentResult;
  }
}
