import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeTypeScriptAstSlice,
  scanWorkspaceManifests,
  searchRepositoryLexical
} from '../src/index.js';

const REPO_ROOT = path.resolve(__dirname, '../../..');

describe('@ai-dlc/skills Deterministic Repository Intelligence (TC-402-A)', () => {
  it('scans monorepo manifests, detects frameworks, and locates convention docs without a vector DB', () => {
    const scan = scanWorkspaceManifests(REPO_ROOT);

    expect(scan.detectedFrameworks).toContain('NestJS');
    expect(scan.detectedFrameworks).toContain('Prisma');
    expect(scan.detectedFrameworks).toContain('React');
    expect(scan.detectedFrameworks).toContain('MUI');
    expect(scan.detectedFrameworks).toContain('Vitest');
    expect(scan.conventionDocs).toContain('README.md');
    expect(scan.manifests.length).toBeGreaterThanOrEqual(5);
  });

  it('performs fast lexical search and exact ts-morph AST dependency & decorator extraction', async () => {
    const matches = await searchRepositoryLexical(
      REPO_ROOT,
      'JiraWebhookController',
      10
    );
    expect(matches.length).toBeGreaterThan(0);
    expect(
      matches.some((m) =>
        m.relativePath.includes('apps/api/src/webhooks/jira-webhook.controller.ts')
      )
    ).toBe(true);

    const ast = analyzeTypeScriptAstSlice(REPO_ROOT, [
      'apps/api/src/webhooks/jira-webhook.controller.ts',
      'apps/api/src/webhooks/jira-webhook.service.ts'
    ]);

    expect(ast.files).toHaveLength(2);
    const controllerNode = ast.files[0];
    expect(controllerNode?.exportedSymbols).toContain('JiraWebhookController');
    expect(controllerNode?.decorators).toContain('@Controller');
    expect(controllerNode?.relativeImports).toContain(
      'apps/api/src/webhooks/jira-webhook.service.ts'
    );
    expect(ast.edges).toContainEqual({
      from: 'apps/api/src/webhooks/jira-webhook.controller.ts',
      to: 'apps/api/src/webhooks/jira-webhook.service.ts'
    });
  });
});
