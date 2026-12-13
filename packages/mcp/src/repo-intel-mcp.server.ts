import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import { assertToolCallAuthorized } from '@ai-dlc/policy-engine';
import { AGENT_ROLES, WORKFLOW_STATES } from '@ai-dlc/shared';
import {
  analyzeTypeScriptAstSlice,
  scanWorkspaceManifests,
  searchRepositoryLexical
} from '@ai-dlc/skills';

const CallerContextSchema = {
  agentRole: z.enum(AGENT_ROLES),
  workflowState: z.enum(WORKFLOW_STATES)
};

export interface RepoIntelMcpBundle {
  readonly server: McpServer;
  readonly handlers: {
    scanManifests(args: {
      agentRole: (typeof AGENT_ROLES)[number];
      workflowState: (typeof WORKFLOW_STATES)[number];
    }): Promise<ReturnType<typeof scanWorkspaceManifests>>;
    searchLexical(args: {
      agentRole: (typeof AGENT_ROLES)[number];
      workflowState: (typeof WORKFLOW_STATES)[number];
      query: string;
      maxMatches?: number;
    }): Promise<Awaited<ReturnType<typeof searchRepositoryLexical>>>;
    analyzeAst(args: {
      agentRole: (typeof AGENT_ROLES)[number];
      workflowState: (typeof WORKFLOW_STATES)[number];
      entryRelativePaths: string[];
    }): Promise<ReturnType<typeof analyzeTypeScriptAstSlice>>;
  };
}

export function createRepoIntelMcpServer(deps: {
  readonly repoRoot: string;
}): RepoIntelMcpBundle {
  const server = new McpServer({
    name: 'ai-dlc-repo-intel-mcp',
    version: '0.1.0'
  });

  const handlers: RepoIntelMcpBundle['handlers'] = {
    async scanManifests(args) {
      assertToolCallAuthorized({
        agentRole: args.agentRole,
        workflowState: args.workflowState,
        toolName: 'repo.readFile',
        targetPath: 'package.json'
      });
      return scanWorkspaceManifests(deps.repoRoot);
    },

    async searchLexical(args) {
      assertToolCallAuthorized({
        agentRole: args.agentRole,
        workflowState: args.workflowState,
        toolName: 'repo.searchRipgrep'
      });
      return searchRepositoryLexical(
        deps.repoRoot,
        args.query,
        args.maxMatches ?? 30
      );
    },

    async analyzeAst(args) {
      assertToolCallAuthorized({
        agentRole: args.agentRole,
        workflowState: args.workflowState,
        toolName: 'repo.analyzeAst'
      });
      return analyzeTypeScriptAstSlice(deps.repoRoot, args.entryRelativePaths);
    }
  };

  server.registerTool(
    'repo_scan_manifests',
    {
      description: 'Scan workspace package.json manifests and detected frameworks.',
      inputSchema: { ...CallerContextSchema }
    },
    async (args) => ({
      content: [{ type: 'text', text: JSON.stringify(await handlers.scanManifests(args)) }]
    })
  );

  server.registerTool(
    'repo_search_lexical',
    {
      description: 'Search target repository with ripgrep / lexical fallback.',
      inputSchema: {
        ...CallerContextSchema,
        query: z.string().min(1),
        maxMatches: z.number().int().min(1).max(100).optional()
      }
    },
    async (args) => ({
      content: [{ type: 'text', text: JSON.stringify(await handlers.searchLexical(args)) }]
    })
  );

  server.registerTool(
    'repo_analyze_ast',
    {
      description: 'Analyze TypeScript AST exports, decorators, imports, and co-located tests.',
      inputSchema: {
        ...CallerContextSchema,
        entryRelativePaths: z.array(z.string().min(1)).min(1)
      }
    },
    async (args) => ({
      content: [{ type: 'text', text: JSON.stringify(await handlers.analyzeAst(args)) }]
    })
  );

  return { server, handlers };
}
