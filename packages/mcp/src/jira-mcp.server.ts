import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import type { JiraClientPort } from '@ai-dlc/integrations';
import { assertToolCallAuthorized } from '@ai-dlc/policy-engine';
import {
  AGENT_ROLES,
  redactSensitiveObject,
  WORKFLOW_STATES
} from '@ai-dlc/shared';

const CallerContextSchema = {
  agentRole: z.enum(AGENT_ROLES).describe('Calling specialized agent role'),
  workflowState: z
    .enum(WORKFLOW_STATES)
    .describe('Current persisted workflow execution state')
};

export const JiraReadIssueArgsSchema = z.object({
  ...CallerContextSchema,
  issueKey: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]*-\d+$/)
    .describe('Jira issue key (e.g. PROJ-142)')
});

export const JiraPostCommentArgsSchema = z.object({
  ...CallerContextSchema,
  issueKey: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]*-\d+$/)
    .describe('Jira issue key'),
  body: z.string().min(1).describe('Comment body text'),
  correlationMarker: z
    .string()
    .min(3)
    .describe('Deterministic idempotency marker (e.g. exec=<id>:step=<state>)')
});

export const JiraTransitionIssueArgsSchema = z.object({
  ...CallerContextSchema,
  issueKey: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]*-\d+$/)
    .describe('Jira issue key'),
  targetStatusName: z
    .string()
    .min(1)
    .describe('Target Jira workflow status name (e.g. Done, In Review)')
});

export interface JiraMcpBundle {
  readonly server: McpServer;
  readonly handlers: {
    jiraReadIssue(
      args: z.infer<typeof JiraReadIssueArgsSchema>
    ): Promise<Record<string, unknown>>;
    jiraPostComment(
      args: z.infer<typeof JiraPostCommentArgsSchema>
    ): Promise<Record<string, unknown>>;
    jiraTransitionIssue(
      args: z.infer<typeof JiraTransitionIssueArgsSchema>
    ): Promise<Record<string, unknown>>;
  };
}

export function createJiraMcpServer(deps: {
  readonly jiraClient: JiraClientPort;
}): JiraMcpBundle {
  const server = new McpServer({
    name: 'ai-dlc-jira-mcp',
    version: '0.1.0'
  });

  const handlers: JiraMcpBundle['handlers'] = {
    async jiraReadIssue(rawArgs) {
      const args = JiraReadIssueArgsSchema.parse(rawArgs);
      assertToolCallAuthorized({
        agentRole: args.agentRole,
        workflowState: args.workflowState,
        toolName: 'jira.readIssue'
      });
      const snapshot = await deps.jiraClient.getIssue(args.issueKey);
      return redactSensitiveObject(snapshot) as unknown as Record<
        string,
        unknown
      >;
    },

    async jiraPostComment(rawArgs) {
      const args = JiraPostCommentArgsSchema.parse(rawArgs);
      assertToolCallAuthorized({
        agentRole: args.agentRole,
        workflowState: args.workflowState,
        toolName: 'jira.postComment'
      });
      const result = await deps.jiraClient.postIdempotentComment({
        issueKey: args.issueKey,
        body: args.body,
        correlationMarker: args.correlationMarker
      });
      return result as unknown as Record<string, unknown>;
    },

    async jiraTransitionIssue(rawArgs) {
      const args = JiraTransitionIssueArgsSchema.parse(rawArgs);
      assertToolCallAuthorized({
        agentRole: args.agentRole,
        workflowState: args.workflowState,
        toolName: 'jira.transitionIssue'
      });
      const result = await deps.jiraClient.transitionIssue(
        args.issueKey,
        args.targetStatusName
      );
      return result as unknown as Record<string, unknown>;
    }
  };

  server.registerTool(
    'jira_read_issue',
    {
      description:
        'Retrieve normalized Jira issue summary, Markdown description, acceptance criteria, test cases, UAT points, comments, and attachments.',
      inputSchema: {
        ...CallerContextSchema,
        issueKey: JiraReadIssueArgsSchema.shape.issueKey
      }
    },
    async (args) => {
      const result = await handlers.jiraReadIssue(args);
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }]
      };
    }
  );

  server.registerTool(
    'jira_post_comment',
    {
      description:
        'Post an idempotent, correlation-tagged comment on a Jira issue.',
      inputSchema: {
        ...CallerContextSchema,
        issueKey: JiraPostCommentArgsSchema.shape.issueKey,
        body: JiraPostCommentArgsSchema.shape.body,
        correlationMarker: JiraPostCommentArgsSchema.shape.correlationMarker
      }
    },
    async (args) => {
      const result = await handlers.jiraPostComment(args);
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }]
      };
    }
  );

  server.registerTool(
    'jira_transition_issue',
    {
      description: 'Transition a Jira issue to a target workflow status.',
      inputSchema: {
        ...CallerContextSchema,
        issueKey: JiraTransitionIssueArgsSchema.shape.issueKey,
        targetStatusName:
          JiraTransitionIssueArgsSchema.shape.targetStatusName
      }
    },
    async (args) => {
      const result = await handlers.jiraTransitionIssue(args);
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }]
      };
    }
  );

  return { server, handlers };
}
