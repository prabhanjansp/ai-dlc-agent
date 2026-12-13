# Requirement Traceability Matrix (RTM)

This document establishes **two-level traceability**:
1. **Platform Requirement Traceability:** Maps every system requirement (`FR-*` / `NFR-*`) to its owning monorepo package, workflow state, policy gate, and verification test suite.
2. **Runtime Per-Ticket Traceability:** Specifies how the agent tracks individual Jira Acceptance Criteria (`AC-*`) from intake to Pull Request evidence during every execution.

---

## 1. Platform Requirement Traceability Matrix

| Req ID | Requirement Summary | Owning Package(s) / App(s) | Workflow State(s) | Quality / Policy Gate | Verification Suite |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **FR-JIRA-01** | Verified Jira webhook & fallback poller | `apps/api`, `apps/worker`, `packages/integrations` | `RECEIVED` | Webhook HMAC & Event Idempotency Check | `tests/integration/jira-webhook.spec.ts` |
| **FR-JIRA-02** | Retrieve summary, ADF description, ACs, UAT, comments, attachments | `packages/integrations`, `packages/mcp`, `packages/skills` | `RECEIVED`, `CLASSIFYING` | Untrusted Input Sanitizer & Snapshot Persist | `tests/unit/jira-adf-parser.spec.ts` |
| **FR-JIRA-03** | Classify ticket (`TASK`, `BUG`, `FEATURE`, etc.) | `packages/agents` (Jira & Req Analysis) | `CLASSIFYING` | Classification Confidence & Scope Policy | `tests/evals/ticket-classification.eval.ts` |
| **FR-JIRA-04** | Validate requirement completeness | `packages/agents` (Req Analysis) | `VALIDATING` | Completeness Rubric Gate | `tests/evals/requirement-completeness.eval.ts` |
| **FR-JIRA-05** | Clarification loop & interrupt | `packages/orchestrator`, `packages/agents` | `BLOCKED_CLARIFICATION` | LangGraph Interrupt & Human Reply Resume | `tests/integration/clarification-loop.spec.ts` |
| **FR-JIRA-06** | Lifecycle Jira comments & status transitions | `packages/agents` (Jira, Docs), `packages/integrations` | `PR_CREATED`, `DOCUMENTING`, `COMPLETED` | Jira Transition Mapping Policy | `tests/integration/jira-status-sync.spec.ts` |
| **FR-REPO-01** | Resolve linked GitHub repository & base branch | `apps/api`, `packages/database` | `ANALYZING` | Active Project-Repo Binding Check | `tests/unit/repo-resolver.spec.ts` |
| **FR-REPO-02** | Deterministic manifest & convention scan | `packages/skills`, `packages/mcp` | `ANALYZING` | Workspace Discovery Schema Check | `tests/unit/repo-manifest-scan.spec.ts` |
| **FR-REPO-03** | `ripgrep` + TypeScript AST (`ts-morph`) analysis | `packages/skills`, `packages/mcp` | `ANALYZING` | AST Parse & Symbol Graph Integrity | `tests/unit/ts-ast-analyzer.spec.ts` |
| **FR-REPO-04** | Structured implementation plan mapped to ACs | `packages/agents` (Architecture) | `PLANNING` | Plan Completeness & Protected-Path Gate | `tests/evals/plan-quality.eval.ts` |
| **FR-DEV-01** | Ephemeral non-root Docker workspace | `packages/execution-engine` | `BRANCH_CREATED`..`SECURITY_REVIEW` | Container Security Profile Assertion | `tests/security/sandbox-isolation.spec.ts` |
| **FR-DEV-02** | Standardized branch creation | `packages/execution-engine`, `packages/skills` | `BRANCH_CREATED` | Branch Naming & Base SHA Pin Policy | `tests/integration/git-branching.spec.ts` |
| **FR-DEV-03** | Full-stack TS code implementation | `packages/agents` (Development), `packages/skills` | `DEVELOPING` | Path Allowlist & Max-Diff-Size Policy | `tests/integration/dev-agent-patch.spec.ts` |
| **FR-DEV-04** | Unit/Integration/Playwright test execution | `packages/agents` (Testing), `packages/quality-engine` | `TESTING` | Zero Failing Tests Gate | `tests/integration/test-runner.spec.ts` |
| **FR-DEV-05** | Bounded self-repair loop (max 3 attempts) | `packages/orchestrator` | `DEVELOPING` ↔ `TESTING`/`QUALITY_CHECK` | Repair Budget Counter Guard | `tests/unit/repair-loop-guard.spec.ts` |
| **FR-QUAL-01** | ESLint, `tsc`, and build verification | `packages/quality-engine` | `QUALITY_CHECK` | Zero Lint/Type/Build Error Gate | `tests/integration/quality-gates.spec.ts` |
| **FR-QUAL-02** | Changed-code & overall coverage policy | `packages/quality-engine`, `packages/policy-engine` | `QUALITY_CHECK` | Configurable Coverage Threshold Gate | `tests/unit/diff-coverage.spec.ts` |
| **FR-QUAL-03** | Semgrep SAST, `pnpm audit`, secret scan | `packages/quality-engine`, `packages/agents` (Security) | `SECURITY_REVIEW` | Zero Critical/High/Secret Gate | `tests/security/sast-and-secret-gate.spec.ts` |
| **FR-QUAL-04** | Independent AI code review | `packages/agents` (Code Review) | `AI_REVIEW` | Independent Reviewer Verdict Gate | `tests/evals/code-review-catch-rate.eval.ts` |
| **FR-GOV-01** | Draft GitHub PR with evidence bundle | `packages/agents` (PR Mgmt), `packages/integrations` | `PR_CREATED` | Evidence Completeness & Draft Flag Check | `tests/integration/github-pr-create.spec.ts` |
| **FR-GOV-02** | Mandatory pause for human approval | `packages/orchestrator`, `packages/policy-engine` | `AWAITING_HUMAN_REVIEW` | Self-Approval Prohibition Rule | `tests/security/no-self-merge.spec.ts` |
| **FR-GOV-03** | `CHANGES_REQUESTED` re-entry loop | `packages/orchestrator`, `apps/api` | `CHANGES_REQUESTED` → `DEVELOPING` | Stale Approval Invalidation Rule | `tests/integration/changes-requested-loop.spec.ts` |
| **FR-GOV-04** | Commit-SHA-bound merge authorization | `packages/policy-engine`, `apps/api` | `APPROVED_FOR_MERGE`, `MERGING` | `approval.sha === pr.head.sha` + Green CI Gate | `tests/security/sha-binding-enforcement.spec.ts` |
| **FR-GOV-05** | Merge, post-merge verify & Jira documentation | `packages/agents` (PR, Docs) | `MERGING` → `POST_MERGE_VERIFY` → `DOCUMENTING` → `COMPLETED` | Merge SHA & Post-Merge Check Gate | `tests/e2e/full-supervised-lifecycle.spec.ts` |
| **FR-UI-01..04**| React + Vite + MUI Management Dashboard | `apps/dashboard`, `apps/api` | All states (read/govern) | RBAC & CSRF/Auth Guard | `tests/e2e/dashboard-governance.spec.ts` |
| **NFR-SEC-01..04**| GitHub App, sandbox hardening, prompt-injection defense, secret redaction | `packages/execution-engine`, `packages/ai-core`, `packages/policy-engine` | All states | Security Policy & Redaction Filter | `tests/security/*` |
| **NFR-REL-01..02**| Idempotency, durable checkpoints, single-active-ticket lock | `packages/database`, `packages/orchestrator`, `apps/worker` | All states | Unique Active Execution Lock | `tests/integration/checkpoint-recovery.spec.ts` |
| **NFR-OBS-01** | OpenTelemetry + Langfuse tracing | `packages/ai-core`, `apps/api`, `apps/worker` | All states | Trace Context Propagation Check | `tests/integration/telemetry-propagation.spec.ts` |

---

## 2. Runtime Per-Ticket Requirement Traceability Contract

During every execution, the Requirement Analysis Agent extracts normalized acceptance criteria (`AC-01`, `AC-02`, ...) into a typed `RequirementContract` artifact. Downstream stages are required to preserve and populate links to those IDs:

```json
{
  "jiraKey": "PROJ-142",
  "ticketType": "FEATURE",
  "criteria": [
    {
      "id": "AC-01",
      "statement": "GET /api/v1/invoices supports filtering by status=OVERDUE and returns pagination metadata.",
      "plannedFiles": [
        "src/invoices/dto/list-invoices.query.ts",
        "src/invoices/invoices.service.ts",
        "src/invoices/invoices.controller.ts"
      ],
      "implementingCommits": ["a94f3c1"],
      "verifyingTests": [
        "src/invoices/invoices.service.spec.ts::filters overdue invoices with pagination",
        "test/invoices.e2e-spec.ts::GET /api/v1/invoices?status=OVERDUE"
      ],
      "aiReviewVerdict": "VERIFIED",
      "evidenceSummary": "2 unit + 1 integration test passing; 96.4% line coverage on invoices.service.ts"
    }
  ]
}
```

### Runtime Traceability Gate Rule
The `QUALITY_CHECK` and `AI_REVIEW` gates **fail automatically** if any extracted `AC-XX` lacks:
1. At least one planned/modified code target (or an explicit justification that existing code already satisfies it), **and**
2. At least one executing automated test linked to that `AC-XX`, **and**
3. Explicit verification by the independent Code Review Agent.

This guarantees that every Pull Request created by the agent displays a clear **Requirement → Code Diff → Passing Test** table for the human reviewer.
