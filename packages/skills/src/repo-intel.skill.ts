import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { Project } from 'ts-morph';

const execFileAsync = promisify(execFile);

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'coverage',
  '.turbo',
  '.next',
  'build'
]);

export interface WorkspaceManifestInfo {
  readonly relativePath: string;
  readonly name: string;
  readonly scripts: Record<string, string>;
  readonly dependencies: string[];
  readonly devDependencies: string[];
}

export interface RepoManifestScanResult {
  readonly repoRoot: string;
  readonly detectedFrameworks: string[];
  readonly conventionDocs: string[];
  readonly manifests: WorkspaceManifestInfo[];
}

function walkFiles(
  rootDir: string,
  currentDir: string,
  results: string[],
  maxFiles = 2000
): void {
  if (results.length >= maxFiles) return;
  let entries: string[];
  try {
    entries = readdirSync(currentDir);
  } catch {
    return;
  }

  for (const entry of entries) {
    if (results.length >= maxFiles) return;
    if (IGNORED_DIRS.has(entry)) continue;
    const fullPath = path.join(currentDir, entry);
    let stat;
    try {
      stat = statSync(fullPath);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      walkFiles(rootDir, fullPath, results, maxFiles);
    } else if (stat.isFile()) {
      results.push(path.relative(rootDir, fullPath).replace(/\\/g, '/'));
    }
  }
}

export function scanWorkspaceManifests(repoRoot: string): RepoManifestScanResult {
  const allFiles: string[] = [];
  walkFiles(repoRoot, repoRoot, allFiles);

  const manifests: WorkspaceManifestInfo[] = [];
  const allDeps = new Set<string>();
  const conventionDocs: string[] = [];

  for (const rel of allFiles) {
    const base = path.posix.basename(rel);
    if (
      /^(README|AGENTS|CONTRIBUTING|ARCHITECTURE)\.md$/i.test(base) &&
      rel.split('/').length <= 3
    ) {
      conventionDocs.push(rel);
    }
    if (base === 'package.json') {
      try {
        const raw = JSON.parse(
          readFileSync(path.join(repoRoot, rel), 'utf8')
        ) as {
          name?: string;
          scripts?: Record<string, string>;
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        const deps = Object.keys(raw.dependencies ?? {});
        const devDeps = Object.keys(raw.devDependencies ?? {});
        for (const d of [...deps, ...devDeps]) {
          allDeps.add(d);
        }
        manifests.push({
          relativePath: rel,
          name: raw.name ?? path.posix.dirname(rel),
          scripts: raw.scripts ?? {},
          dependencies: deps,
          devDependencies: devDeps
        });
      } catch {
        // Skip malformed package.json
      }
    }
  }

  const frameworkChecks: Array<[string, string]> = [
    ['react', 'React'],
    ['vite', 'Vite'],
    ['@mui/material', 'MUI'],
    ['@nestjs/core', 'NestJS'],
    ['prisma', 'Prisma'],
    ['@prisma/client', 'Prisma'],
    ['vitest', 'Vitest'],
    ['jest', 'Jest'],
    ['@playwright/test', 'Playwright'],
    ['@langchain/langgraph', 'LangGraph'],
    ['bullmq', 'BullMQ']
  ];

  const detectedSet = new Set<string>();
  for (const [dep, label] of frameworkChecks) {
    if (allDeps.has(dep)) {
      detectedSet.add(label);
    }
  }

  return {
    repoRoot,
    detectedFrameworks: Array.from(detectedSet).sort(),
    conventionDocs: conventionDocs.sort(),
    manifests: manifests.sort((a, b) =>
      a.relativePath.localeCompare(b.relativePath)
    )
  };
}

export interface LexicalMatch {
  readonly relativePath: string;
  readonly lineNumber: number;
  readonly lineText: string;
}

/**
 * Deterministic lexical search using `ripgrep` (`rg`) when installed,
 * falling back cleanly to pure-Node file scanning if `rg` is unavailable.
 */
export async function searchRepositoryLexical(
  repoRoot: string,
  query: string,
  maxMatches = 40
): Promise<LexicalMatch[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  try {
    const { stdout } = await execFileAsync(
      'rg',
      [
        '--no-heading',
        '--line-number',
        '--fixed-strings',
        '--ignore-case',
        '--max-count',
        '5',
        '--glob',
        '!node_modules/**',
        '--glob',
        '!dist/**',
        '--glob',
        '!.git/**',
        trimmed,
        '.'
      ],
      { cwd: repoRoot, maxBuffer: 2 * 1024 * 1024 }
    );

    const matches: LexicalMatch[] = [];
    for (const line of stdout.split('\n')) {
      if (!line || matches.length >= maxMatches) continue;
      const firstColon = line.indexOf(':');
      const secondColon = line.indexOf(':', firstColon + 1);
      if (firstColon <= 0 || secondColon <= firstColon) continue;
      const relPath = line.slice(0, firstColon).replace(/^\.\//, '');
      const lineNum = Number(line.slice(firstColon + 1, secondColon));
      const text = line.slice(secondColon + 1).trim();
      if (Number.isFinite(lineNum)) {
        matches.push({
          relativePath: relPath,
          lineNumber: lineNum,
          lineText: text.slice(0, 240)
        });
      }
    }
    return matches;
  } catch {
    // Pure-Node deterministic fallback when `rg` exits 1 (no matches) or is absent
    const files: string[] = [];
    walkFiles(repoRoot, repoRoot, files);
    const needle = trimmed.toLowerCase();
    const matches: LexicalMatch[] = [];

    for (const rel of files) {
      if (matches.length >= maxMatches) break;
      if (!/\.(?:ts|tsx|js|jsx|json|md|prisma)$/i.test(rel)) continue;
      let content: string;
      try {
        content = readFileSync(path.join(repoRoot, rel), 'utf8');
      } catch {
        continue;
      }
      const lines = content.split('\n');
      for (let i = 0; i < lines.length && matches.length < maxMatches; i++) {
        const lineText = lines[i] ?? '';
        if (lineText.toLowerCase().includes(needle)) {
          matches.push({
            relativePath: rel,
            lineNumber: i + 1,
            lineText: lineText.trim().slice(0, 240)
          });
        }
      }
    }
    return matches;
  }
}

export interface AstFileNode {
  readonly relativePath: string;
  readonly exportedSymbols: string[];
  readonly decorators: string[];
  readonly relativeImports: string[];
  readonly colocatedTestFiles: string[];
}

export interface AstDependencySlice {
  readonly files: AstFileNode[];
  readonly edges: Array<{ readonly from: string; readonly to: string }>;
}

function resolveRelativeTsImport(
  repoRoot: string,
  fromRelativePath: string,
  specifier: string
): string | null {
  if (!specifier.startsWith('.')) return null;
  const fromDir = path.posix.dirname(fromRelativePath);
  const stripped = specifier.replace(/\.js$/, '');
  const base = path.posix.normalize(path.posix.join(fromDir, stripped));
  const candidates = [
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`
  ];
  for (const candidate of candidates) {
    if (existsSync(path.join(repoRoot, candidate))) {
      return candidate;
    }
  }
  return null;
}

/**
 * Deterministic TypeScript AST analysis powered by `ts-morph`:
 * extracts exported symbols, NestJS/class decorators, relative dependency edges, and co-located tests.
 */
export function analyzeTypeScriptAstSlice(
  repoRoot: string,
  entryRelativePaths: ReadonlyArray<string>
): AstDependencySlice {
  const project = new Project({
    useInMemoryFileSystem: false,
    skipAddingFilesFromTsConfig: true,
    compilerOptions: {
      allowJs: true,
      target: 99
    }
  });

  const nodes: AstFileNode[] = [];
  const edges: Array<{ from: string; to: string }> = [];

  for (const rawRel of entryRelativePaths) {
    const rel = rawRel.replace(/\\/g, '/').replace(/^\/+/, '');
    const fullPath = path.join(repoRoot, rel);
    if (!existsSync(fullPath)) continue;

    const sf = project.addSourceFileAtPath(fullPath);

    const exportedSymbols: string[] = [];
    for (const [name] of sf.getExportedDeclarations()) {
      exportedSymbols.push(name);
    }

    const decorators = new Set<string>();
    for (const cls of sf.getClasses()) {
      for (const dec of cls.getDecorators()) {
        decorators.add(`@${dec.getName()}`);
      }
    }

    const relativeImports: string[] = [];
    for (const imp of sf.getImportDeclarations()) {
      const spec = imp.getModuleSpecifierValue();
      const resolved = resolveRelativeTsImport(repoRoot, rel, spec);
      if (resolved) {
        relativeImports.push(resolved);
        edges.push({ from: rel, to: resolved });
      }
    }

    // Locate co-located unit/integration spec files
    const stem = rel.replace(/\.[cm]?[jt]sx?$/, '');
    const testCandidates = [
      `${stem}.spec.ts`,
      `${stem}.test.ts`,
      `${stem}.spec.tsx`,
      rel.replace('/src/', '/test/').replace(/\.ts$/, '.spec.ts')
    ];
    const colocatedTestFiles = testCandidates.filter((c) =>
      existsSync(path.join(repoRoot, c))
    );

    nodes.push({
      relativePath: rel,
      exportedSymbols: exportedSymbols.sort(),
      decorators: Array.from(decorators).sort(),
      relativeImports: relativeImports.sort(),
      colocatedTestFiles
    });
  }

  return { files: nodes, edges };
}
