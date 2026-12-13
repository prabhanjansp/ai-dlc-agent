import { describe, expect, it } from 'vitest';
import { ExternalIntegrationError } from '@ai-dlc/shared';
import {
  formatAgentCorrelationTag,
  isAgentAuthoredComment,
  JiraClient
} from '../src/index.js';

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers }
  });
}

describe('@ai-dlc/integrations JiraClient (TC-201-B)', () => {
  it('fetches and normalizes Jira issue snapshots, ADF descriptions, comments, and attachments', async () => {
    const client = new JiraClient({
      baseUrl: 'https://org.atlassian.net',
      userEmail: 'bot@org.com',
      apiToken: 'test-token-value',
      retryBaseDelayMs: 1,
      fetchImpl: async (input) => {
        const url = String(input);
        expect(url).toContain('/rest/api/3/issue/PROJ-142');
        return jsonResponse({
          id: '10042',
          key: 'PROJ-142',
          fields: {
            summary: 'Add overdue filter to invoices endpoint',
            status: { name: 'In Progress' },
            issuetype: { name: 'Story' },
            assignee: { accountId: 'acc-bot', displayName: 'AI-DLC Bot' },
            labels: ['ai-dlc-ready', 'backend'],
            description: {
              type: 'doc',
              content: [
                {
                  type: 'heading',
                  attrs: { level: 2 },
                  content: [{ type: 'text', text: 'Acceptance Criteria' }]
                },
                {
                  type: 'bulletList',
                  content: [
                    {
                      type: 'listItem',
                      content: [
                        {
                          type: 'paragraph',
                          content: [{ type: 'text', text: 'Support status=OVERDUE query param' }]
                        }
                      ]
                    }
                  ]
                }
              ]
            },
            comment: {
              comments: [
                {
                  id: 'c-1',
                  author: { accountId: 'acc-human', displayName: 'Lead Eng' },
                  body: {
                    type: 'doc',
                    content: [
                      {
                        type: 'paragraph',
                        content: [{ type: 'text', text: 'Keep default sort descending.' }]
                      }
                    ]
                  },
                  created: '2026-12-13T08:00:00.000Z'
                },
                {
                  id: 'c-2',
                  author: { accountId: 'acc-bot', displayName: 'AI-DLC Bot' },
                  body: {
                    type: 'doc',
                    content: [
                      {
                        type: 'paragraph',
                        content: [
                          {
                            type: 'text',
                            text: `Clarification needed\n${formatAgentCorrelationTag('exec=1:step=BLOCKED')}`
                          }
                        ]
                      }
                    ]
                  },
                  created: '2026-12-13T08:05:00.000Z'
                }
              ]
            },
            attachment: [
              {
                id: 'att-1',
                filename: 'openapi.yaml',
                mimeType: 'text/yaml',
                size: 1024,
                content: 'https://org.atlassian.net/secure/attachment/1/openapi.yaml'
              }
            ]
          }
        });
      }
    });

    const issue = await client.getIssue('PROJ-142');
    expect(issue.jiraKey).toBe('PROJ-142');
    expect(issue.acceptanceCriteria).toEqual(['Support status=OVERDUE query param']);
    expect(issue.comments).toHaveLength(2);
    expect(issue.comments[0]?.isAgentAuthored).toBe(false);
    expect(issue.comments[1]?.isAgentAuthored).toBe(true);
    expect(issue.attachments[0]?.filename).toBe('openapi.yaml');
  });

  it('prevents duplicate Jira comments on retry using deterministic correlation markers (TC-201-B)', async () => {
    let postCount = 0;
    const storedComments: Array<{ id: string; body: unknown }> = [];

    const client = new JiraClient({
      baseUrl: 'https://org.atlassian.net',
      userEmail: 'bot@org.com',
      apiToken: 'test-token',
      retryBaseDelayMs: 1,
      fetchImpl: async (_input, init) => {
        if (init?.method === 'GET') {
          return jsonResponse({ comments: storedComments });
        }
        postCount += 1;
        const parsed = JSON.parse(String(init?.body)) as { body: unknown };
        storedComments.push({ id: `c-${postCount}`, body: parsed.body });
        return jsonResponse({ id: `c-${postCount}` }, 201);
      }
    });

    const first = await client.postIdempotentComment({
      issueKey: 'PROJ-142',
      body: 'Draft PR opened: https://github.com/org/repo/pull/7',
      correlationMarker: 'exec=abc:step=PR_CREATED:seq=12'
    });
    expect(first.posted).toBe(true);
    expect(first.commentId).toBe('c-1');

    // Retried call with same marker MUST NOT post a second comment
    const second = await client.postIdempotentComment({
      issueKey: 'PROJ-142',
      body: 'Draft PR opened: https://github.com/org/repo/pull/7',
      correlationMarker: 'exec=abc:step=PR_CREATED:seq=12'
    });
    expect(second.posted).toBe(false);
    expect(second.commentId).toBe('c-1');
    expect(postCount).toBe(1);
    expect(isAgentAuthoredComment('hello [ai-dlc:exec=1]')).toBe(true);
  });

  it('retries transient 429 responses and executes workflow status transitions cleanly', async () => {
    let attempts = 0;
    const client = new JiraClient({
      baseUrl: 'https://org.atlassian.net',
      userEmail: 'bot@org.com',
      apiToken: 'test-token',
      retryBaseDelayMs: 1,
      fetchImpl: async (_input, init) => {
        attempts += 1;
        if (attempts === 1) {
          return jsonResponse({ error: 'rate limited' }, 429);
        }
        if (init?.method === 'GET') {
          return jsonResponse({
            transitions: [
              { id: '31', name: 'Resolve Issue', to: { name: 'Done' } }
            ]
          });
        }
        return jsonResponse({}, 204);
      }
    });

    const result = await client.transitionIssue('PROJ-142', 'Done');
    expect(result).toEqual({
      transitioned: true,
      transitionId: '31',
      targetStatusName: 'Done'
    });
    expect(attempts).toBe(3);

    await expect(client.transitionIssue('PROJ-142', 'NonExistentStatus')).rejects.toBeInstanceOf(
      ExternalIntegrationError
    );
  });
});
