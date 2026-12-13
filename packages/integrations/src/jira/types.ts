import * as z from 'zod';

export interface JiraCustomFieldMap {
  readonly acceptanceCriteriaFieldId?: string;
  readonly testCasesFieldId?: string;
  readonly uatPointsFieldId?: string;
}

export interface JiraClientConfig {
  readonly baseUrl: string;
  readonly userEmail: string;
  readonly apiToken: string;
  readonly customFields?: JiraCustomFieldMap;
  readonly maxRetries?: number;
  readonly retryBaseDelayMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export const JiraCommentSchema = z.object({
  id: z.string(),
  authorAccountId: z.string(),
  authorDisplayName: z.string(),
  bodyMarkdown: z.string(),
  isAgentAuthored: z.boolean(),
  createdAtIso: z.string()
});
export type JiraComment = z.infer<typeof JiraCommentSchema>;

export const JiraAttachmentMetaSchema = z.object({
  id: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  contentUrl: z.string()
});
export type JiraAttachmentMeta = z.infer<typeof JiraAttachmentMetaSchema>;

export const JiraIssueSnapshotSchema = z.object({
  issueId: z.string(),
  jiraKey: z.string(),
  title: z.string(),
  issueTypeName: z.string(),
  statusName: z.string(),
  assigneeAccountId: z.string().nullable(),
  assigneeDisplayName: z.string().nullable(),
  labels: z.array(z.string()),
  rawDescriptionAdf: z.unknown().nullable(),
  normalizedMarkdown: z.string(),
  acceptanceCriteria: z.array(z.string()),
  testCases: z.array(z.string()),
  uatPoints: z.array(z.string()),
  comments: z.array(JiraCommentSchema),
  attachments: z.array(JiraAttachmentMetaSchema)
});
export type JiraIssueSnapshot = z.infer<typeof JiraIssueSnapshotSchema>;

export interface JiraTransition {
  readonly id: string;
  readonly name: string;
  readonly targetStatusName: string;
}

export interface PostIdempotentCommentInput {
  readonly issueKey: string;
  readonly body: string;
  readonly correlationMarker: string;
}

export interface PostIdempotentCommentResult {
  readonly posted: boolean;
  readonly commentId: string;
  readonly correlationMarker: string;
}

export interface JiraClientPort {
  getIssue(issueKey: string): Promise<JiraIssueSnapshot>;
  postIdempotentComment(
    input: PostIdempotentCommentInput
  ): Promise<PostIdempotentCommentResult>;
  transitionIssue(
    issueKey: string,
    targetStatusName: string
  ): Promise<{ transitioned: boolean; transitionId: string; targetStatusName: string }>;
  searchIssues(jql: string, maxResults?: number): Promise<ReadonlyArray<{ issueId: string; jiraKey: string; title: string; statusName: string }>>;
}
