import type { CoverageMetrics } from '@ai-dlc/shared';

export interface LcovFileRecord {
  readonly filePath: string;
  readonly lines: Map<number, number>; // lineNo -> hitCount
  readonly branches: Map<number, { total: number; hit: number }>; // lineNo -> branch counts
  readonly functions: Map<string, { lineNo: number; hitCount: number }>;
  readonly linesFound: number;
  readonly linesHit: number;
}

/**
 * Parses `git diff -U0` unified diff output into a map of relativeFilePath -> Set<changedLineNumber>.
 */
export function parseChangedLinesFromGitDiff(
  unifiedDiff: string
): Map<string, Set<number>> {
  const result = new Map<string, Set<number>>();
  let currentFile: string | null = null;

  for (const rawLine of unifiedDiff.split('\n')) {
    if (rawLine.startsWith('+++ b/')) {
      currentFile = rawLine.slice('+++ b/'.length).trim();
      if (!result.has(currentFile)) {
        result.set(currentFile, new Set<number>());
      }
      continue;
    }

    if (currentFile && rawLine.startsWith('@@ ')) {
      // Example: @@ -10,0 +11,4 @@ or @@ -5,2 +5 @@
      const match = rawLine.match(/\+(\d+)(?:,(\d+))?/);
      if (match) {
        const startLine = Number(match[1]);
        const lineCount = match[2] !== undefined ? Number(match[2]) : 1;
        const set = result.get(currentFile);
        if (set && lineCount > 0) {
          for (let line = startLine; line < startLine + lineCount; line++) {
            set.add(line);
          }
        }
      }
    }
  }

  return result;
}

/**
 * Parses standard `lcov.info` content into per-file line, branch, and function hit maps.
 */
export function parseLcovInfo(lcovText: string): Map<string, LcovFileRecord> {
  const files = new Map<string, LcovFileRecord>();
  let current: {
    filePath: string;
    lines: Map<number, number>;
    branches: Map<number, { total: number; hit: number }>;
    functions: Map<string, { lineNo: number; hitCount: number }>;
    linesFound: number;
    linesHit: number;
  } | null = null;

  for (const rawLine of lcovText.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('SF:')) {
      const normalized = line.slice(3).replace(/\\/g, '/').replace(/^\.\//, '');
      current = {
        filePath: normalized,
        lines: new Map(),
        branches: new Map(),
        functions: new Map(),
        linesFound: 0,
        linesHit: 0
      };
    } else if (line === 'end_of_record' && current) {
      files.set(current.filePath, current);
      current = null;
    } else if (current && line.startsWith('DA:')) {
      const [lineStr, hitStr] = line.slice(3).split(',');
      const lineNo = Number(lineStr);
      const hitCount = Number(hitStr);
      if (Number.isFinite(lineNo) && Number.isFinite(hitCount)) {
        current.lines.set(lineNo, hitCount);
      }
    } else if (current && line.startsWith('BRDA:')) {
      const parts = line.slice(5).split(',');
      const lineNo = Number(parts[0]);
      const taken = parts[3];
      if (Number.isFinite(lineNo)) {
        const entry = current.branches.get(lineNo) ?? { total: 0, hit: 0 };
        entry.total += 1;
        if (taken !== '-' && Number(taken) > 0) {
          entry.hit += 1;
        }
        current.branches.set(lineNo, entry);
      }
    } else if (current && line.startsWith('FN:')) {
      const commaIdx = line.indexOf(',');
      if (commaIdx > 3) {
        const lineNo = Number(line.slice(3, commaIdx));
        const fnName = line.slice(commaIdx + 1);
        if (Number.isFinite(lineNo) && fnName) {
          current.functions.set(fnName, { lineNo, hitCount: 0 });
        }
      }
    } else if (current && line.startsWith('FNDA:')) {
      const commaIdx = line.indexOf(',');
      if (commaIdx > 5) {
        const hitCount = Number(line.slice(5, commaIdx));
        const fnName = line.slice(commaIdx + 1);
        const existing = current.functions.get(fnName);
        if (existing && Number.isFinite(hitCount)) {
          existing.hitCount = hitCount;
        }
      }
    } else if (current && line.startsWith('LF:')) {
      current.linesFound = Number(line.slice(3)) || 0;
    } else if (current && line.startsWith('LH:')) {
      current.linesHit = Number(line.slice(3)) || 0;
    }
  }

  return files;
}

function globMatches(filePath: string, glob: string): boolean {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '___DS___')
    .replace(/\*/g, '[^/]*')
    .replace(/___DS___/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(filePath);
}

function toPct(hit: number, total: number): number {
  if (total === 0) return 100;
  return Number(((hit / total) * 100).toFixed(2));
}

/**
 * Intersects `git diff -U0` changed lines with `lcov.info` to calculate
 * changed-code line/branch/function/critical-path coverage separately from overall suite coverage.
 */
export function computeChangedCodeCoverage(params: {
  readonly unifiedDiff: string;
  readonly lcovText: string;
  readonly criticalPathGlobs?: ReadonlyArray<string>;
  readonly preChangeOverallLinePct?: number | null;
}): CoverageMetrics {
  const changedByFile = parseChangedLinesFromGitDiff(params.unifiedDiff);
  const lcovByFile = parseLcovInfo(params.lcovText);
  const criticalGlobs = params.criticalPathGlobs ?? [
    '**/auth/**',
    '**/policy/**',
    '**/billing/**',
    '**/security/**'
  ];

  let changedLinesTotal = 0;
  let changedLinesHit = 0;
  let changedBranchesTotal = 0;
  let changedBranchesHit = 0;
  let changedFunctionsTotal = 0;
  let changedFunctionsHit = 0;
  let criticalLinesTotal = 0;
  let criticalLinesHit = 0;

  let overallLinesTotal = 0;
  let overallLinesHit = 0;

  for (const [lcovPath, record] of lcovByFile.entries()) {
    overallLinesTotal += record.linesFound || record.lines.size;
    overallLinesHit +=
      record.linesHit ||
      Array.from(record.lines.values()).filter((h) => h > 0).length;

    // Match lcov path by exact or suffix match against relative git diff paths
    let changedLines: Set<number> | undefined = changedByFile.get(lcovPath);
    if (!changedLines) {
      for (const [diffPath, set] of changedByFile.entries()) {
        if (lcovPath.endsWith(diffPath) || diffPath.endsWith(lcovPath)) {
          changedLines = set;
          break;
        }
      }
    }

    if (!changedLines || changedLines.size === 0) continue;

    const isCritical = criticalGlobs.some((g) => globMatches(lcovPath, g));

    for (const lineNo of changedLines) {
      const hitCount = record.lines.get(lineNo);
      if (hitCount !== undefined) {
        changedLinesTotal += 1;
        if (hitCount > 0) changedLinesHit += 1;
        if (isCritical) {
          criticalLinesTotal += 1;
          if (hitCount > 0) criticalLinesHit += 1;
        }
      }
      const br = record.branches.get(lineNo);
      if (br) {
        changedBranchesTotal += br.total;
        changedBranchesHit += br.hit;
      }
    }

    for (const fn of record.functions.values()) {
      if (changedLines.has(fn.lineNo)) {
        changedFunctionsTotal += 1;
        if (fn.hitCount > 0) changedFunctionsHit += 1;
      }
    }
  }

  return {
    changedLinePct: toPct(changedLinesHit, changedLinesTotal),
    changedBranchPct: toPct(changedBranchesHit, changedBranchesTotal),
    changedFunctionPct: toPct(changedFunctionsHit, changedFunctionsTotal),
    criticalChangedLinePct:
      criticalLinesTotal > 0 ? toPct(criticalLinesHit, criticalLinesTotal) : null,
    preChangeOverallLinePct: params.preChangeOverallLinePct ?? null,
    postChangeOverallLinePct: toPct(overallLinesHit, overallLinesTotal)
  };
}
