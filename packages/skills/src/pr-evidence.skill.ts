import type {
  CoverageMetrics,
  QualityReportSummary,
  RequirementContract
} from '@ai-dlc/shared';

export interface PrEvidenceInput {
  readonly jiraKey: string;
  readonly summary: string;
  readonly workingBranch: string;
  readonly headCommitSha: string;
  readonly requirementContract: RequirementContract;
  readonly criteriaVerification: ReadonlyArray<{
    readonly acId: string;
    readonly verified: boolean;
    readonly evidence: string;
  }>;
  readonly qualityReport: QualityReportSummary;
  readonly coverageMetrics: CoverageMetrics | null;
  readonly reviewerProvider: string;
  readonly reviewerModelId: string;
  readonly advisories: ReadonlyArray<string>;
}

function badge(passed: boolean): string {
  return passed ? 'PASS' : 'FAIL';
}

export function renderPullRequestEvidenceMarkdown(
  input: PrEvidenceInput
): string {
  const verifyMap = new Map(
    input.criteriaVerification.map((v) => [v.acId, v])
  );

  const traceabilityRows = input.requirementContract.criteria.map((c) => {
    const v = verifyMap.get(c.id);
    const status = v?.verified ? 'VERIFIED' : 'PENDING';
    const evidence = v?.evidence ?? 'See test report';
    return `| ${c.id} | ${c.statement.replace(/\|/g, '\\|')} | ${status} | ${evidence.replace(/\|/g, '\\|')} |`;
  });

  const cov = input.coverageMetrics;
  const coverageSection = cov
    ? [
        `- **Changed-Code Line Coverage:** ${cov.changedLinePct.toFixed(1)}%`,
        `- **Changed-Code Branch Coverage:** ${cov.changedBranchPct.toFixed(1)}%`,
        `- **Changed-Code Function Coverage:** ${cov.changedFunctionPct.toFixed(1)}%`,
        ...(cov.criticalChangedLinePct !== null
          ? [
              `- **Critical Business Logic Changed-Line Coverage:** ${cov.criticalChangedLinePct.toFixed(1)}%`
            ]
          : []),
        `- **Overall Suite Line Coverage:** ${cov.postChangeOverallLinePct.toFixed(1)}%`
      ].join('\n')
    : '- Coverage metrics persisted in execution quality report.';

  return [
    `## AI-DLC Supervised Pull Request — \`${input.jiraKey}\``,
    '',
    `> **Governance Notice:** This Draft Pull Request was authored by the AI-DLC Development Agent on commit \`${input.headCommitSha}\` (branch \`${input.workingBranch}\`). **Explicit human \`APPROVED\` review bound to this exact commit SHA and passing CI checks are mandatory before merge.** The agent cannot approve or bypass branch protection.`,
    '',
    '### Summary',
    input.summary,
    '',
    '### Requirement Traceability Matrix',
    '| Criterion | Requirement | Status | Verification Evidence |',
    '| :--- | :--- | :--- | :--- |',
    ...traceabilityRows,
    '',
    '### Automated Quality & Security Gates',
    '| Gate | Result |',
    '| :--- | :--- |',
    `| ESLint | ${badge(input.qualityReport.lintPassed)} |`,
    `| TypeScript Typecheck | ${badge(input.qualityReport.typecheckPassed)} |`,
    `| Production Build | ${badge(input.qualityReport.buildPassed)} |`,
    `| Automated Tests | ${badge(input.qualityReport.testsPassed)} |`,
    `| Coverage Policy | ${badge(input.qualityReport.coveragePolicyPassed)} |`,
    `| SAST Security Scan | ${badge(input.qualityReport.sastPassed)} |`,
    `| Dependency Audit Delta | ${badge(input.qualityReport.dependencyAuditPassed)} |`,
    `| Diff Secret Scan | ${badge(input.qualityReport.secretScanPassed)} |`,
    `| Independent AI Review (${input.reviewerProvider}:${input.reviewerModelId}) | ${input.qualityReport.aiReviewVerdict} |`,
    '',
    '### Coverage Breakdown',
    coverageSection,
    ...(input.advisories.length > 0
      ? [
          '',
          '### Non-Blocking AI Review Advisories',
          ...input.advisories.map((a) => `- ${a}`)
        ]
      : [])
  ].join('\n');
}
