import { describe, expect, it } from 'vitest';
import type { JiraClientPort, JiraIssueSnapshot } from '@ai-dlc/integrations';
import { ToolAuthorizationDeniedError } from '@ai-dlc/shared';
import { createJiraMcpServer } from '../src/index.js';

const MOCK_SNAPSHOT: JiraIssueSnapshot = {
  issueId: '101',
  jiraKey: 'PROJ-101',
  title: 'Test ticket',
  issueTypeName: 'Task',
  statusName: 'Open',
  assigneeAccountId: 'acc-1',
  assigneeDisplayName: 'AI-DLC Bot',
  labels: ['ai-dlc-ready'],
  rawDescriptionAdf: null,
  normalizedMarkdown: 'Contains accidental secret ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890',
  acceptanceCriteria: ['AC 1'],
  testCases: [],
  uatPoints: [],
  comments: [],
  attachments: []
};

function createStubJiraClient(): JiraClientPort {
  return {
    async getIssue() {
      return MOCK_SNAPSHOT;
    },
    async postIdempotentComment(input) {
      return {
        posted: true,
        commentId: 'c-99',
        correlationMarker: input.correlationMarker
      };
    },
    async transitionIssue(_key, targetStatusName) {
      return {
        transitioned: true,
        transitionId: '41',
        targetStatusName
      };
    },
    async searchIssues() {
      return [];
    }
  };
}

describe('@ai-dlc/mcp Policy-Guarded Jira MCP Server', () => {
  it('allows JIRA role to read, comment, and transition while redacting leaked tokens in responses', async () => {
    const bundle = createJiraMcpServer({ jiraClient: createStubJiraClient() });
    expect(bundle.server).toBeDefined();

    const issue = await bundle.handlers.jiraReadIssue({
      agentRole: 'JIRA',
      workflowState: 'RECEIVED',
      issueKey: 'PROJ-101'
    });
    expect(issue['jiraKey']).toBe('PROJ-101');
    expect(String(issue['normalizedMarkdown'])).toContain('[REDACTED_GITHUB_TOKEN]');
    expect(String(issue['normalizedMarkdown'])).not.toContain('ghp_ABCDEF');

    const commentRes = await bundle.handlers.jiraPostComment({
      agentRole: 'JIRA',
      workflowState: 'BLOCKED_CLARIFICATION',
      issueKey: 'PROJ-101',
      body: 'Need clarification on pagination.',
      correlationMarker: 'exec=1:step=BLOCKED_CLARIFICATION'
    });
    expect(commentRes['posted']).toBe(true);

    const transitionRes = await bundle.handlers.jiraTransitionIssue({
      agentRole: 'JIRA',
      workflowState: 'DOCUMENTING',
      issueKey: 'PROJ-101',
      targetStatusName: 'Done'
    });
    expect(transitionRes['transitioned']).toBe(true);
  });

  it('blocks unauthorized roles from mutating or accessing Jira via PolicyEngine', async () => {
    const bundle = createJiraMcpServer({ jiraClient: createStubJiraClient() });

    // REQUIREMENT_ANALYSIS can read, but CANNOT post comments or transition
    await expect(
      bundle.handlers.jiraReadIssue({
        agentRole: 'REQUIREMENT_ANALYSIS',
        workflowState: 'CLASSIFYING',
        issueKey: 'PROJ-101'
      })
    ).resolves.toBeDefined();

    await expect(
      bundle.handlers.jiraPostComment({
        agentRole: 'REQUIREMENT_ANALYSIS',
        workflowState: 'VALIDATING',
        issueKey: 'PROJ-101',
        body: 'Unauthorized comment',
        correlationMarker: 'exec=1:bad'
      })
    ).rejects.toBeInstanceOf(ToolAuthorizationDeniedError);

    // DEVELOPMENT role has ZERO Jira permissions
    await expect(
      bundle.handlers.jiraReadIssue({
        agentRole: 'DEVELOPMENT',
        workflowState: 'DEVELOPING',
        issueKey: 'PROJ-101'
      })
    ).rejects.toBeInstanceOf(ToolAuthorizationDeniedError);
  });
});
