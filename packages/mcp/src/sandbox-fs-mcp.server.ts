import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import type {
  SandboxDriver,
  SandboxExecResult,
  SandboxWorkspaceHandle
} from '@ai-dlc/execution-engine';
import { assertToolCallAuthorized } from '@ai-dlc/policy-engine';
import { AGENT_ROLES, WORKFLOW_STATES } from '@ai-dlc/shared';

const CallerSchema = {
  agentRole: z.enum(AGENT_ROLES),
  workflowState: z.enum(WORKFLOW_STATES)
};

export interface SandboxFsMcpBundle {
  readonly server: McpServer;
  readonly handlers: {
    readFile(args: {
      agentRole: (typeof AGENT_ROLES)[number];
      workflowState: (typeof WORKFLOW_STATES)[number];
      relativePath: string;
    }): Promise<string>;
    writeFile(args: {
      agentRole: (typeof AGENT_ROLES)[number];
      workflowState: (typeof WORKFLOW_STATES)[number];
      relativePath: string;
      content: string;
    }): Promise<{ written: true; relativePath: string }>;
    execCommand(args: {
      agentRole: (typeof AGENT_ROLES)[number];
      workflowState: (typeof WORKFLOW_STATES)[number];
      executable: string;
      args: string[];
    }): Promise<SandboxExecResult>;
  };
}

export function createSandboxFsMcpServer(deps: {
  readonly driver: SandboxDriver;
  readonly handle: SandboxWorkspaceHandle;
}): SandboxFsMcpBundle {
  const server = new McpServer({
    name: 'ai-dlc-sandbox-fs-mcp',
    version: '0.1.0'
  });

  const handlers: SandboxFsMcpBundle['handlers'] = {
    async readFile(args) {
      assertToolCallAuthorized({
        agentRole: args.agentRole,
        workflowState: args.workflowState,
        toolName: 'repo.readFile',
        targetPath: args.relativePath
      });
      return deps.driver.readFile(deps.handle, args.relativePath);
    },

    async writeFile(args) {
      assertToolCallAuthorized({
        agentRole: args.agentRole,
        workflowState: args.workflowState,
        toolName: 'sandbox.writeFile',
        targetPath: args.relativePath,
        extraProtectedGlobs: deps.handle.extraProtectedGlobs
      });
      await deps.driver.writeFile(deps.handle, args.relativePath, args.content);
      return { written: true, relativePath: args.relativePath };
    },

    async execCommand(args) {
      assertToolCallAuthorized({
        agentRole: args.agentRole,
        workflowState: args.workflowState,
        toolName: 'sandbox.execCommand',
        command: { executable: args.executable, args: args.args },
        extraAllowedBinaries: deps.handle.extraAllowedBinaries
      });
      return deps.driver.execCommand(deps.handle, args.executable, args.args);
    }
  };

  server.registerTool(
    'sandbox_read_file',
    {
      description: 'Read a file inside the isolated sandbox workspace.',
      inputSchema: { ...CallerSchema, relativePath: z.string().min(1) }
    },
    async (args) => ({
      content: [{ type: 'text', text: await handlers.readFile(args) }]
    })
  );

  server.registerTool(
    'sandbox_write_file',
    {
      description:
        'Write a non-protected file inside the isolated sandbox workspace.',
      inputSchema: {
        ...CallerSchema,
        relativePath: z.string().min(1),
        content: z.string()
      }
    },
    async (args) => ({
      content: [{ type: 'text', text: JSON.stringify(await handlers.writeFile(args)) }]
    })
  );

  server.registerTool(
    'sandbox_exec_command',
    {
      description: 'Execute an allowlisted command inside the isolated sandbox.',
      inputSchema: {
        ...CallerSchema,
        executable: z.string().min(1),
        args: z.array(z.string())
      }
    },
    async (args) => ({
      content: [{ type: 'text', text: JSON.stringify(await handlers.execCommand(args)) }]
    })
  );

  return { server, handlers };
}
