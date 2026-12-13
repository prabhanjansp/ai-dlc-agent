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

export interface GitHubGovernanceJobPayload {
  readonly jobType:
    | 'GITHUB_REVIEW_APPROVED'
    | 'GITHUB_CHANGES_REQUESTED'
    | 'GITHUB_REVIEW_DISMISSED'
    | 'GITHUB_PR_SYNCHRONIZE'
    | 'GITHUB_CHECK_SUITE_COMPLETED';
  readonly deliveryId: string;
  readonly repoFullName: string;
  readonly prNumber: number | null;
  readonly headSha: string | null;
  readonly reviewerNumericId?: number;
  readonly reviewCommitSha?: string;
  readonly receivedAtIso: string;
}

export type IntakeQueueJob =
  | JiraIntakeJobPayload
  | JiraClarificationReplyJobPayload
  | GitHubGovernanceJobPayload;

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
