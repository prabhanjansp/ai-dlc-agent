import type { CoverageMetrics, QualityReportSummary } from '@ai-dlc/shared';

export interface ReleaseDocumentationInput {
  readonly jiraKey: string;
  readonly jiraTitle: string;
  readonly executionId: string;
  readonly prNumber: number;
  readonly prUrl: string;
  readonly baseBranch: string;
  readonly mergeCommitSha: string;
  readonly approvingReviewerIds: ReadonlyArray<number>;
  readonly changedFiles: ReadonlyArray<string>;
  readonly acceptanceCriteria: ReadonlyArray<{
    readonly id: string;
    readonly text: string;
    readonly verified: boolean;
  }>;
  readonly qualityReport: QualityReportSummary;
  readonly coverageMetrics?: CoverageMetrics | null;
  readonly postMergeVerificationSummary: string;
  readonly completedAtIso?: string;
}

/**
 * Deterministic renderer for the RELEASE_DOCUMENTATION artifact generated in DOCUMENTING state.
 */
export function renderReleaseDocumentationMarkdown(
  input: ReleaseDocumentationInput
): string {
  const completedAt = input.completedAtIso ?? new Date().toISOString();
  const acRows = input.acceptanceCriteria
    .map(
      (ac) =>
        `| ${ac.id} | ${ac.text.replace(/\|/g, '\\|')} | ${ac.verified ? 'VERIFIED' : 'UNVERIFIED'} |`
    )
    .join('\n');

  const filesList =
    input.changedFiles.length > 0
      ? input.changedFiles.map((f) => `- \`${f}\``).join('\n')
      : '- _(none recorded)_';

  const cov = input.coverageMetrics ?? null;
  const coverageLine = cov
    ? `${cov.changedLinePct.toFixed(1)}% line / ${cov.changedBranchPct.toFixed(1)}% branch / ${cov.changedFunctionPct.toFixed(1)}% function`
    : input.qualityReport.coveragePolicyPassed
      ? 'PASS (policy satisfied)'
      : 'FAIL';

  return [
    `# Release Documentation — ${input.jiraKey}: ${input.jiraTitle}`,
    '',
    '## Delivery Summary',
    `- **Execution ID:** \`${input.executionId}\``,
    `- **Pull Request:** [#${input.prNumber}](${input.prUrl})`,
    `- **Base Branch:** \`${input.baseBranch}\``,
    `- **Merge Commit SHA:** \`${input.mergeCommitSha}\``,
    `- **Human Approver GitHub ID(s):** ${input.approvingReviewerIds.map((id) => `\`${id}\``).join(', ')}`,
    `- **Completed At:** ${completedAt}`,
    '',
    '## Requirement Traceability Matrix',
    '| AC ID | Requirement | Verification Status |',
    '| --- | --- | --- |',
    acRows || '| — | No acceptance criteria recorded | — |',
    '',
    '## Changed Files',
    filesList,
    '',
    '## Quality & Governance Verification',
    `- **Overall Quality Gate:** ${input.qualityReport.overallGatePassed ? 'PASS' : 'FAIL'}`,
    `- **Lint / Typecheck / Build / Tests:** ${input.qualityReport.lintPassed ? 'PASS' : 'FAIL'} / ${input.qualityReport.typecheckPassed ? 'PASS' : 'FAIL'} / ${input.qualityReport.buildPassed ? 'PASS' : 'FAIL'} / ${input.qualityReport.testsPassed ? 'PASS' : 'FAIL'}`,
    `- **Changed-Code Coverage:** ${coverageLine}`,
    `- **Security Gates (SAST / Audit / Secrets):** ${input.qualityReport.sastPassed ? 'PASS' : 'FAIL'} / ${input.qualityReport.dependencyAuditPassed ? 'PASS' : 'FAIL'} / ${input.qualityReport.secretScanPassed ? 'PASS' : 'FAIL'}`,
    `- **Independent AI Review Verdict:** ${input.qualityReport.aiReviewVerdict}`,
    `- **Post-Merge Verification:** ${input.postMergeVerificationSummary}`,
    ''
  ].join('\n');
}

/**
 * Deterministic Jira closure comment containing merge SHA, PR link, and verification evidence.
 */
export function renderJiraClosureComment(
  input: ReleaseDocumentationInput
): string {
  const verifiedCount = input.acceptanceCriteria.filter((ac) => ac.verified).length;
  return [
    `AI-DLC Execution \`${input.executionId}\` completed and merged.`,
    '',
    `- Pull Request: #${input.prNumber} (${input.prUrl})`,
    `- Base Branch: \`${input.baseBranch}\``,
    `- Merge Commit SHA: \`${input.mergeCommitSha}\``,
    `- Human Approver GitHub ID(s): ${input.approvingReviewerIds.join(', ')}`,
    `- Quality & Security Gates: ${input.qualityReport.overallGatePassed ? 'PASS' : 'FAIL'} (AI Review: ${input.qualityReport.aiReviewVerdict})`,
    `- Post-Merge Verification: ${input.postMergeVerificationSummary}`,
    `- Acceptance Criteria Verified: ${verifiedCount}/${input.acceptanceCriteria.length}`
  ].join('\n');
}
