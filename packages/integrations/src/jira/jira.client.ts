import { ExternalIntegrationError } from '@ai-dlc/shared';
import {
  extractJiraTicketSections,
  parseAdfToMarkdown
} from '@ai-dlc/skills';
import {
  type JiraAttachmentMeta,
  type JiraClientConfig,
  type JiraClientPort,
  type JiraComment,
  type JiraIssueSnapshot,
  JiraIssueSnapshotSchema,
  type JiraTransition,
  type PostIdempotentCommentInput,
  type PostIdempotentCommentResult
} from './types.js';

const AGENT_MARKER_PREFIX = '[ai-dlc:';

export function formatAgentCorrelationTag(correlationMarker: string): string {
  const safe = correlationMarker.replace(/[\]\s]/g, '_');
  return `${AGENT_MARKER_PREFIX}${safe}]`;
}

export function isAgentAuthoredComment(bodyText: string): boolean {
  return bodyText.includes(AGENT_MARKER_PREFIX);
}

function buildAdfParagraphDoc(text: string): Record<string, unknown> {
  const paragraphs = text.split(/\n{2,}/).map((block) => ({
    type: 'paragraph',
    content: block.split('\n').flatMap((line, idx, arr) => {
      const nodes: Array<Record<string, unknown>> = [];
      if (line.length > 0) {
        nodes.push({ type: 'text', text: line });
      }
      if (idx < arr.length - 1) {
        nodes.push({ type: 'hardBreak' });
      }
      return nodes;
    })
  }));

  return {
    type: 'doc',
    version: 1,
    content: paragraphs
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface RawJiraUser {
  accountId?: string;
  displayName?: string;
}

interface RawJiraComment {
  id?: string;
  author?: RawJiraUser;
  body?: unknown;
  created?: string;
}

interface RawJiraAttachment {
  id?: string;
  filename?: string;
  mimeType?: string;
  size?: number;
  content?: string;
}

interface RawJiraIssueResponse {
  id?: string;
  key?: string;
  fields?: Record<string, unknown>;
}

export class JiraClient implements JiraClientPort {
  private readonly baseUrl: string;
  private readonly authHeader: string;
  private readonly customFields: JiraClientConfig['customFields'];
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: JiraClientConfig) {
    if (!config.baseUrl || !config.userEmail || !config.apiToken) {
      throw new Error(
        'JiraClient requires baseUrl, userEmail, and apiToken configuration.'
      );
    }
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.authHeader = `Basic ${Buffer.from(
      `${config.userEmail}:${config.apiToken}`,
      'utf8'
    ).toString('base64')}`;
    this.customFields = config.customFields;
    this.maxRetries = config.maxRetries ?? 3;
    this.retryBaseDelayMs = config.retryBaseDelayMs ?? 200;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  public async getIssue(issueKey: string): Promise<JiraIssueSnapshot> {
    const encodedKey = encodeURIComponent(issueKey.trim());
    const raw = await this.requestJson<RawJiraIssueResponse>(
      `/rest/api/3/issue/${encodedKey}`,
      { method: 'GET' }
    );

    const fields = raw.fields ?? {};
    const rawDescription = fields['description'] ?? null;
    const normalizedMarkdown = parseAdfToMarkdown(rawDescription);

    const sections = extractJiraTicketSections({
      normalizedMarkdown,
      customAcceptanceCriteria: this.customFields?.acceptanceCriteriaFieldId
        ? fields[this.customFields.acceptanceCriteriaFieldId]
        : undefined,
      customTestCases: this.customFields?.testCasesFieldId
        ? fields[this.customFields.testCasesFieldId]
        : undefined,
      customUatPoints: this.customFields?.uatPointsFieldId
        ? fields[this.customFields.uatPointsFieldId]
        : undefined
    });

    const commentWrapper = fields['comment'] as
      | { comments?: RawJiraComment[] }
      | undefined;
    const comments: JiraComment[] = (commentWrapper?.comments ?? []).map((c) => {
      const bodyMarkdown = parseAdfToMarkdown(c.body);
      return {
        id: String(c.id ?? ''),
        authorAccountId: c.author?.accountId ?? 'unknown',
        authorDisplayName: c.author?.displayName ?? 'Unknown',
        bodyMarkdown,
        isAgentAuthored: isAgentAuthoredComment(bodyMarkdown),
        createdAtIso: c.created ?? new Date().toISOString()
      };
    });

    const rawAttachments = (fields['attachment'] as RawJiraAttachment[] | undefined) ?? [];
    const attachments: JiraAttachmentMeta[] = rawAttachments.map((att) => ({
      id: String(att.id ?? ''),
      filename: att.filename ?? 'unnamed',
      mimeType: att.mimeType ?? 'application/octet-stream',
      sizeBytes: typeof att.size === 'number' && att.size >= 0 ? att.size : 0,
      contentUrl: att.content ?? ''
    }));

    const statusObj = fields['status'] as { name?: string } | undefined;
    const issueTypeObj = fields['issuetype'] as { name?: string } | undefined;
    const assigneeObj = fields['assignee'] as RawJiraUser | null | undefined;
    const labels = Array.isArray(fields['labels'])
      ? fields['labels'].filter((l): l is string => typeof l === 'string')
      : [];

    return JiraIssueSnapshotSchema.parse({
      issueId: String(raw.id ?? ''),
      jiraKey: String(raw.key ?? issueKey),
      title: typeof fields['summary'] === 'string' ? fields['summary'] : '',
      issueTypeName: issueTypeObj?.name ?? 'Task',
      statusName: statusObj?.name ?? 'Open',
      assigneeAccountId: assigneeObj?.accountId ?? null,
      assigneeDisplayName: assigneeObj?.displayName ?? null,
      labels,
      rawDescriptionAdf: rawDescription,
      normalizedMarkdown,
      acceptanceCriteria: [...sections.acceptanceCriteria],
      testCases: [...sections.testCases],
      uatPoints: [...sections.uatPoints],
      comments,
      attachments
    });
  }

  public async postIdempotentComment(
    input: PostIdempotentCommentInput
  ): Promise<PostIdempotentCommentResult> {
    const tag = formatAgentCorrelationTag(input.correlationMarker);
    const encodedKey = encodeURIComponent(input.issueKey.trim());

    // Idempotency guard: inspect existing comments before posting to prevent duplicate comment spam on retry
    const existingRes = await this.requestJson<{ comments?: RawJiraComment[] }>(
      `/rest/api/3/issue/${encodedKey}/comment?orderBy=-created&maxResults=50`,
      { method: 'GET' }
    );

    for (const comment of existingRes.comments ?? []) {
      const md = parseAdfToMarkdown(comment.body);
      if (md.includes(tag)) {
        return {
          posted: false,
          commentId: String(comment.id ?? ''),
          correlationMarker: input.correlationMarker
        };
      }
    }

    const bodyWithTag = `${input.body.trim()}\n\n${tag}`;
    const created = await this.requestJson<{ id?: string }>(
      `/rest/api/3/issue/${encodedKey}/comment`,
      {
        method: 'POST',
        body: JSON.stringify({
          body: buildAdfParagraphDoc(bodyWithTag)
        })
      }
    );

    return {
      posted: true,
      commentId: String(created.id ?? ''),
      correlationMarker: input.correlationMarker
    };
  }

  public async getTransitions(issueKey: string): Promise<ReadonlyArray<JiraTransition>> {
    const encodedKey = encodeURIComponent(issueKey.trim());
    const res = await this.requestJson<{
      transitions?: Array<{
        id?: string;
        name?: string;
        to?: { name?: string };
      }>;
    }>(`/rest/api/3/issue/${encodedKey}/transitions`, { method: 'GET' });

    return (res.transitions ?? []).map((t) => ({
      id: String(t.id ?? ''),
      name: t.name ?? '',
      targetStatusName: t.to?.name ?? t.name ?? ''
    }));
  }

  public async transitionIssue(
    issueKey: string,
    targetStatusName: string
  ): Promise<{ transitioned: boolean; transitionId: string; targetStatusName: string }> {
    const transitions = await this.getTransitions(issueKey);
    const normalizedTarget = targetStatusName.trim().toLowerCase();

    const matched = transitions.find(
      (t) =>
        t.targetStatusName.toLowerCase() === normalizedTarget ||
        t.name.toLowerCase() === normalizedTarget
    );

    if (!matched) {
      throw new ExternalIntegrationError({
        provider: 'jira',
        message: `No Jira transition matching '${targetStatusName}' is available for ${issueKey} (available: ${transitions.map((t) => t.targetStatusName).join(', ') || 'none'})`,
        statusCode: 400,
        retryable: false
      });
    }

    const encodedKey = encodeURIComponent(issueKey.trim());
    await this.requestJson<unknown>(
      `/rest/api/3/issue/${encodedKey}/transitions`,
      {
        method: 'POST',
        body: JSON.stringify({ transition: { id: matched.id } })
      }
    );

    return {
      transitioned: true,
      transitionId: matched.id,
      targetStatusName: matched.targetStatusName
    };
  }

  public async searchIssues(
    jql: string,
    maxResults = 25
  ): Promise<
    ReadonlyArray<{
      issueId: string;
      jiraKey: string;
      title: string;
      statusName: string;
    }>
  > {
    const res = await this.requestJson<{ issues?: RawJiraIssueResponse[] }>(
      '/rest/api/3/search/jql',
      {
        method: 'POST',
        body: JSON.stringify({
          jql,
          maxResults,
          fields: ['summary', 'status']
        })
      }
    );

    return (res.issues ?? []).map((issue) => {
      const fields = issue.fields ?? {};
      const statusObj = fields['status'] as { name?: string } | undefined;
      return {
        issueId: String(issue.id ?? ''),
        jiraKey: String(issue.key ?? ''),
        title: typeof fields['summary'] === 'string' ? fields['summary'] : '',
        statusName: statusObj?.name ?? 'Open'
      };
    });
  }

  private async requestJson<T>(
    path: string,
    init: { method: string; body?: string }
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    let attempt = 0;

    while (true) {
      try {
        const response = await this.fetchImpl(url, {
          method: init.method,
          headers: {
            Authorization: this.authHeader,
            Accept: 'application/json',
            ...(init.body ? { 'Content-Type': 'application/json' } : {})
          },
          body: init.body
        });

        if (response.ok) {
          if (response.status === 204) {
            return {} as T;
          }
          const text = await response.text();
          return (text ? JSON.parse(text) : {}) as T;
        }

        const retryable =
          response.status === 429 ||
          response.status === 500 ||
          response.status === 502 ||
          response.status === 503 ||
          response.status === 504;

        if (retryable && attempt < this.maxRetries) {
          const retryAfterHeader = response.headers.get('retry-after');
          const retryAfterMs = retryAfterHeader
            ? Number(retryAfterHeader) * 1000
            : NaN;
          const delayMs =
            Number.isFinite(retryAfterMs) && retryAfterMs > 0
              ? Math.min(retryAfterMs, 5000)
              : this.retryBaseDelayMs * Math.pow(2, attempt);
          attempt += 1;
          await sleep(delayMs);
          continue;
        }

        throw new ExternalIntegrationError({
          provider: 'jira',
          message: `Jira API ${init.method} ${path} failed with HTTP ${response.status}`,
          statusCode: response.status,
          retryable
        });
      } catch (error) {
        if (error instanceof ExternalIntegrationError) {
          throw error;
        }
        if (attempt < this.maxRetries) {
          const delayMs = this.retryBaseDelayMs * Math.pow(2, attempt);
          attempt += 1;
          await sleep(delayMs);
          continue;
        }
        throw new ExternalIntegrationError({
          provider: 'jira',
          message: `Jira API network failure on ${init.method} ${path}: ${error instanceof Error ? error.message : 'unknown error'}`,
          retryable: true,
          cause: error
        });
      }
    }
  }
}
