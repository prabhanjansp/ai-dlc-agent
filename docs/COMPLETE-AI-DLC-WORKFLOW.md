# Complete End-to-End AI-DLC Workflow

## 1. End-to-End Workflow Diagram

```mermaid
flowchart TD
    Start(["Jira Ticket Assigned / Triggered"]) --> RECEIVED["RECEIVED\nPersist webhook & lock (repo, ticket)"]
    RECEIVED --> CLASSIFYING["CLASSIFYING\nFetch Jira context & classify ticket type"]
    CLASSIFYING -->|"UNSUPPORTED"| FAILED["FAILED\nNotify operator & Jira"]
    CLASSIFYING -->|"Supported Type"| VALIDATING["VALIDATING\nCheck completeness & extract AC-01..AC-N"]

    VALIDATING -->|"Incomplete / Ambiguous"| BLOCKED["BLOCKED_CLARIFICATION\nPost questions to Jira & LangGraph Interrupt"]
    BLOCKED -->|"Human replies on Jira / Dashboard"| VALIDATING

    VALIDATING -->|"Complete"| ANALYZING["ANALYZING\nManifests, ripgrep, git history, ts-morph AST"]
    ANALYZING --> PLANNING["PLANNING\nMap ACs to files, tests & check protected paths"]
    PLANNING --> BRANCH["BRANCH_CREATED\nProvision non-root Docker sandbox & create branch"]

    BRANCH --> DEVELOPING["DEVELOPING\nApply scoped full-stack code changes"]
    DEVELOPING --> TESTING["TESTING\nWrite & run Vitest/Jest + Playwright in sandbox"]

    TESTING -->|"Tests fail & repairs < 3"| DEVELOPING
    TESTING -->|"Tests fail & repairs >= 3"| FAILED
    TESTING -->|"All tests green"| QUALITY["QUALITY_CHECK\nESLint, tsc, build, diff & suite coverage"]

    QUALITY -->|"Gate fails & repairs < 3"| DEVELOPING
    QUALITY -->|"Gate fails & repairs >= 3"| FAILED
    QUALITY -->|"Quality passed"| SECURITY["SECURITY_REVIEW\nSemgrep SAST, pnpm audit, secret scan"]

    SECURITY -->|"Vuln/Secret found & repairs < 3"| DEVELOPING
    SECURITY -->|"Unresolvable / repairs >= 3"| FAILED
    SECURITY -->|"Security clean"| AIREV["AI_REVIEW\nIndependent Reviewer Agent verifies diff vs ACs"]

    AIREV -->|"BLOCK verdict & repairs < 3"| DEVELOPING
    AIREV -->|"BLOCK verdict & repairs >= 3"| FAILED
    AIREV -->|"PASS"| PRCREATED["PR_CREATED\nPush branch & open Draft GitHub PR with evidence"]

    PRCREATED --> AWAITING["AWAITING_HUMAN_REVIEW\nLangGraph Interrupt — Agent CANNOT self-approve"]

    AWAITING -->|"Human requests changes"| CHGREQ["CHANGES_REQUESTED\nInvalidate prior approvals & parse feedback"]
    CHGREQ --> DEVELOPING

    AWAITING -->|"Human approves + SHA matches + CI green"| APPROVED["APPROVED_FOR_MERGE\nPolicy Engine verifies SHA binding & branch rules"]
    APPROVED --> MERGING["MERGING\nMerge PR via GitHub App matching head.sha"]
    MERGING -->|"SHA race / conflict"| AWAITING
    MERGING -->|"Merged"| POSTMERGE["POST_MERGE_VERIFY\nVerify merge SHA on base branch & CI trigger"]

    POSTMERGE --> DOCS["DOCUMENTING\nPersist change docs & transition Jira status"]
    DOCS --> COMPLETED(["COMPLETED\nDestroy sandbox & finalize audit trail"])

    RECEIVED -.->|"Operator cancel"| CANCELLED(["CANCELLED\nCleanup sandbox & audit"])
    AWAITING -.->|"PR closed / Operator cancel"| CANCELLED
```

---

## 2. Step-by-Step Lifecycle Walkthrough

### Stage 1: Intake, Classification & Clarification (`RECEIVED` → `VALIDATING` / `BLOCKED_CLARIFICATION`)
1. **Trigger (`RECEIVED`):** A Lead assigns `PROJ-142` to the AI-DLC service account (or clicks *Trigger* in the Dashboard). `apps/api` verifies the Jira HMAC signature, ensures no active execution exists for `(repo, PROJ-142)`, creates an `executions` record in `RECEIVED`, and enqueues an intake job.
2. **Context Fetch & Classification (`CLASSIFYING`):** `JiraAgent` retrieves the issue's ADF description, custom Acceptance Criteria, test cases, UAT points, safe text attachments, and comments, wrapping all untrusted strings in isolated `<untrusted_jira_content>` blocks. `RequirementAnalysisAgent` classifies the ticket (`TASK`, `BUG`, `FEATURE`, `CHORE`, or `UNSUPPORTED`). Unsupported tickets (e.g., *"Provision new AWS production RDS cluster"*) halt cleanly with a helpful Jira note.
3. **Completeness Check (`VALIDATING`):** `RequirementAnalysisAgent` extracts atomic acceptance criteria (`AC-01..AC-N`) and checks completeness.
4. **Human Clarification Pause (`BLOCKED_CLARIFICATION`):** If critical details are missing (e.g., *"Add export endpoint"* without specifying CSV vs. JSON or auth roles), the agent posts numbered questions to Jira, saves a LangGraph Postgres checkpoint, and suspends the worker (`0` CPU/RAM consumed while waiting). When a human replies on Jira (or in the Dashboard), the comment webhook resumes the checkpoint back into `VALIDATING`.

### Stage 2: Repository Intelligence & Planning (`ANALYZING` → `PLANNING`)
5. **Deterministic & AST Repo Analysis (`ANALYZING`):** `RepositoryAnalysisAgent` inspects workspace `package.json` files, scripts, TypeScript configs, `ESLint` rules, Prisma schemas, and convention docs. Using `ripgrep` and `ts-morph`, it builds an exact dependency slice of affected backend services/controllers or React components/hooks.
6. **Implementation Plan (`PLANNING`):** `ArchitectureAgent` creates a typed `ImplementationPlan` linking every `AC-XX` to specific files to edit/create and tests to run. `PolicyEngine` validates that zero planned edits touch protected paths (`.github/workflows/**`, `CODEOWNERS`, security configs). Rows are persisted to `development_tasks`.

### Stage 3: Sandboxed Branching, Coding & Testing (`BRANCH_CREATED` → `TESTING`)
7. **Isolated Workspace & Branch (`BRANCH_CREATED`):** `execution-engine` clones the repository at `default_branch` (`base_commit_sha`), creates branch `ai-dlc/PROJ-142-<slug>`, and boots an ephemeral Docker container running as unprivileged user `sandbox (10001:10001)` with `--cap-drop=ALL`, CPU/memory/PID caps, zero host secrets, and restricted network.
8. **Code Implementation (`DEVELOPING`):** `DevelopmentAgent` applies focused TypeScript changes across frontend and/or backend modules using policy-checked file tools.
9. **Test Authoring & Execution (`TESTING`):** `TestingAgent` writes unit/integration specs (Vitest/Jest) and Playwright E2E tests (for UI changes) covering every `AC-XX` and executes the test suite inside the offline sandbox. If tests fail, the orchestrator increments `repair_attempt_count` (max `3`) and routes structured failure diagnostics back to `DEVELOPING`.

### Stage 4: Multi-Gate Quality, Security & Independent Review (`QUALITY_CHECK` → `AI_REVIEW`)
10. **Static & Coverage Gates (`QUALITY_CHECK`):** `quality-engine` runs `eslint`, `tsc --noEmit`, production `build`, and computes `lcov` coverage—checking both **changed-code coverage** (against configured targets: 90% line, 85% branch, 90% function, 95% critical logic) and **overall suite non-regression**.
11. **Security Gate (`SECURITY_REVIEW`):** Runs Semgrep SAST rulesets, `pnpm audit` delta comparison, and secret scanning on the diff. Critical/high vulnerabilities or secret matches block progression immediately.
12. **Independent AI Review (`AI_REVIEW`):** `CodeReviewAgent` (running with an adversarial reviewer prompt and cross-provider model routing where configured) audits the diff against every `AC-XX`. Any `BLOCK` finding triggers a bounded repair iteration (`repair_attempt_count < 3`) that must re-pass **all** `TESTING`, `QUALITY_CHECK`, and `SECURITY_REVIEW` stages—no shortcuts allowed.

### Stage 5: Draft Pull Request & Human Approval Gate (`PR_CREATED` → `AWAITING_HUMAN_REVIEW`)
13. **Draft PR Creation (`PR_CREATED`):** `execution-engine` pushes the verified commit (`head_commit_sha`) using a short-lived GitHub App installation token. `PullRequestAgent` creates a **Draft Pull Request** populated with the Requirement Traceability Matrix, architectural summary, test & coverage table, security scan results, and independent AI review report, and posts the PR link to Jira.
14. **Mandatory Human Gate (`AWAITING_HUMAN_REVIEW`):** Execution enters a LangGraph interrupt. The sandbox container is torn down (the branch and commit are safely on GitHub and artifacts are in Postgres) so zero container resources sit idle during human review.
15. **Feedback Loop (`CHANGES_REQUESTED`):** If a human reviewer requests changes or pushes feedback comments:
    - Any previous approval rows are marked `is_valid = false`.
    - `review_cycle_count` increments (`repair_attempt_count` resets for the new review cycle, bounded by `MAX_REVIEW_CYCLES = 5`).
    - A fresh sandbox checks out the PR branch, applies fixes, re-runs `TESTING` → `QUALITY_CHECK` → `SECURITY_REVIEW` → `AI_REVIEW`, pushes the new commit SHA, updates the PR evidence comment, and returns to `AWAITING_HUMAN_REVIEW`.

### Stage 6: SHA-Bound Merge, Post-Merge Verification & Closure (`APPROVED_FOR_MERGE` → `COMPLETED`)
16. **SHA-Bound Merge Authorization (`APPROVED_FOR_MERGE`):** Triggered when GitHub emits `pull_request_review` (`APPROVED`) and `check_suite` (`completed: success`). `PolicyEngine` verifies:
    - Reviewer is an authorized human (not the GitHub App/bot, not blocked).
    - `approval.approved_commit_sha === liveGitHubPr.head.sha`.
    - All required GitHub status checks on `head.sha` succeeded.
    - All internal `quality_reports` for `head.sha` passed.
17. **Atomic Merge (`MERGING`):** Marks draft PR ready-for-review (if still draft) and calls GitHub Merge API passing `sha: approved_commit_sha`—guaranteeing GitHub itself rejects the merge with `409 Conflict` if a single byte changed on the branch one millisecond earlier!
18. **Post-Merge & Documentation (`POST_MERGE_VERIFY` → `DOCUMENTING` → `COMPLETED`):** Verifies the merge commit on the base branch, generates the `RELEASE_DOCUMENTATION` artifact, posts the final summary + merge SHA to Jira, transitions the Jira issue to its configured resolved status, writes the final immutable `EXECUTION_COMPLETED` audit log, and marks the execution `COMPLETED`.
