export interface JiraIntakeJobPayload {
  readonly jobType: 'JIRA_INTAKE';
  readonly deliveryId: string;
  readonly jiraKey: string;
  readonly jiraIssueId: string;
  readonly eventType: string;
  readonly receivedAtIso: string;
}

export interface JiraClarificationReplyJobPayload {
  readonly jobType: 'JIRA_CLARIFICATION_REPLY';
  readonly deliveryId: string;
  readonly jiraKey: string;
  readonly commentId: string;
  readonly authorAccountId: string;
  readonly bodyMarkdown: string;
  readonly receivedAtIso: string;
}

export type IntakeQueueJob =
  | JiraIntakeJobPayload
  | JiraClarificationReplyJobPayload;

export interface IntakeQueuePort {
  enqueue(job: IntakeQueueJob): Promise<{ jobId: string }>;
}

export const INTAKE_QUEUE_PORT = Symbol('INTAKE_QUEUE_PORT');

export class InMemoryIntakeQueue implements IntakeQueuePort {
  public readonly jobs: IntakeQueueJob[] = [];

  public async enqueue(job: IntakeQueueJob): Promise<{ jobId: string }> {
    this.jobs.push(job);
    return { jobId: `job_${this.jobs.length}` };
  }
}
