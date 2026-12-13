# Project Requirements Specification

## 1. Functional Requirements (`FR`)

### 1.1 Jira Intake & Synchronization (`FR-JIRA`)
- **FR-JIRA-01 (Webhook & Polling Intake):** Receive Jira issue assignment or label trigger events via HMAC/token-verified webhooks, backed by an idempotent reconciliation poller for missed deliveries.
- **FR-JIRA-02 (Complete Context Retrieval):** Retrieve Jira issue key, title, description (ADF to structured Markdown), acceptance criteria, custom test-case/UAT fields, attachments metadata/text, linked issues, and relevant human comments.
- **FR-JIRA-03 (Ticket Classification):** Classify every incoming ticket into `TASK`, `BUG`, `FEATURE`, `CHORE`, or `UNSUPPORTED` with a confidence score and structured rationale.
- **FR-JIRA-04 (Requirement Completeness Validation):** Validate presence and clarity of problem statement/goal, expected behavior, acceptance criteria, and reproduction steps (for `BUG`).
- **FR-JIRA-05 (Clarification Loop):** When requirements are incomplete or contradictory, transition to `BLOCKED_CLARIFICATION`, post numbered clarification questions to Jira (tagged as AI-DLC Agent), and pause execution via LangGraph interrupt until a human responds.
- **FR-JIRA-06 (Lifecycle Status Sync):** Post non-noisy status updates (plan summary, PR link, merge confirmation) and transition Jira workflow status according to configured project mappings.

### 1.2 Repository Intelligence & Planning (`FR-REPO`)
- **FR-REPO-01 (Repository Binding):** Resolve target GitHub repository and base branch from project configuration or Jira component/repository field.
- **FR-REPO-02 (Deterministic Structural Scan):** Extract directory layout, workspace packages (`package.json`, `pnpm-workspace.yaml`, `turbo.json`), scripts, TypeScript configs, lint/test frameworks, and `AGENTS.md`/`CONTRIBUTING.md` conventions.
- **FR-REPO-03 (Lexical & AST Analysis):** Locate relevant modules using `ripgrep` and analyze symbol exports, imports, call sites, NestJS module/controller/service graphs, Prisma models, and React component trees via TypeScript AST (`ts-morph`).
- **FR-REPO-04 (Implementation Plan Generation):** Produce a structured, machine-validated implementation plan mapping every acceptance criterion to target files to create/modify, test files to add/update, risks, and rollback considerations.

### 1.3 Sandboxed Development & Testing (`FR-DEV`)
- **FR-DEV-01 (Isolated Workspace Provisioning):** Clone the target repository at a pinned base commit SHA into an ephemeral, non-root Docker workspace with CPU, memory, PID, disk, and wall-clock limits.
- **FR-DEV-02 (Deterministic Branch Naming):** Create a standardized feature branch (e.g., `ai-dlc/<JIRA-KEY>-<slug>`).
- **FR-DEV-03 (Full-Stack Code Implementation):** Apply atomic, well-typed frontend (React/Vite/MUI) and/or backend (Node/NestJS/Prisma) changes using structured file-edit skills, respecting protected path policies (e.g., blocking edits to `.github/workflows/*` or policy configs unless explicitly permitted).
- **FR-DEV-04 (Automated Test Authoring & Execution):** Write or update unit/integration tests (Vitest/Jest) and E2E tests (Playwright when UI flows change) and execute them inside the sandbox.
- **FR-DEV-05 (Bounded Self-Repair Loop):** Allow up to `MAX_REPAIR_ATTEMPTS` (default: 3) automated diagnosis-and-fix iterations when lint, typecheck, build, or tests fail; escalate to `FAILED` with full diagnostics if unresolved.

### 1.4 Quality, Security & Independent Review (`FR-QUAL`)
- **FR-QUAL-01 (Static & Build Checks):** Enforce ESLint, `tsc --noEmit`, and production build success.
- **FR-QUAL-02 (Configurable Coverage Policy):** Measure both **changed-code diff coverage** and **overall suite coverage** against configurable policy targets (initial defaults: line 90%, branch 85%, function 90%, critical business logic 95%, with legacy-repo diff-coverage override support).
- **FR-QUAL-03 (Security Scanning):** Run Semgrep SAST rulesets, `pnpm audit` dependency vulnerability checks, and secret-pattern scanning on all added/modified lines; block PR creation on critical/high findings or leaked secrets.
- **FR-QUAL-04 (Independent AI Code Review):** Run a separate Reviewer Agent (using a distinct system prompt and optionally a different model family from the Developer Agent) to inspect the diff against acceptance criteria, architecture conventions, edge cases, and security rules.

### 1.5 Pull Request, Human Approval & Post-Merge (`FR-GOV`)
- **FR-GOV-01 (Evidence-Rich Draft PR):** Push the branch via short-lived GitHub App installation token and create a **Draft Pull Request** containing requirement traceability, summary of changes, test/coverage matrix, security scan summary, and AI review notes.
- **FR-GOV-02 (Mandatory Human Review Wait):** Transition to `AWAITING_HUMAN_REVIEW` and suspend graph execution. The agent is technically and policy-prohibited from calling PR approve or bypassing merge gates.
- **FR-GOV-03 (Review Feedback Loop):** On `CHANGES_REQUESTED` or review comments requesting fixes, transition to `CHANGES_REQUESTED`, re-enter the development/testing/quality/security pipeline, push updated commits, re-post updated evidence, and return to `AWAITING_HUMAN_REVIEW`.
- **FR-GOV-04 (SHA-Bound Merge Gate):** Transition to `APPROVED_FOR_MERGE` only when:
  1. An authorized human reviewer submits `APPROVED` on GitHub (and optional secondary dashboard confirmation if policy requires),
  2. The approval `commit_id` matches the current PR `head.sha`,
  3. All required GitHub CI status checks on `head.sha` are green,
  4. All internal Policy Engine gates are satisfied.
- **FR-GOV-05 (Merge, Post-Merge Verify & Closure):** Execute merge via GitHub API (squash/merge per repo policy), verify post-merge default-branch status/CI trigger, generate release/change documentation notes, update Jira status with PR/merge SHA metadata, and transition to `COMPLETED`.

### 1.6 Operator Dashboard (`FR-UI`)
- **FR-UI-01 (Execution Monitor):** View active, blocked, awaiting-review, completed, and failed executions with real-time state timeline updates.
- **FR-UI-02 (Artifact & Gate Inspector):** Inspect extracted requirements, implementation plan, code diffs, test logs, coverage metrics, Semgrep findings, and AI review reports.
- **FR-UI-03 (Governance & Policy Console):** View SHA-bound approval status, trigger manual retry/cancel, and manage project/repository quality policies.
- **FR-UI-04 (Audit Explorer):** Filter and export immutable audit logs by ticket, user, state transition, commit SHA, or policy decision.

---

## 2. Non-Functional Requirements (`NFR`)

| ID | Category | Requirement |
| :--- | :--- | :--- |
| **NFR-SEC-01** | Least Privilege | GitHub access exclusively via GitHub App installation tokens scoped to minimum permissions (`contents:write`, `pull_requests:write`, `Metadata:read`, `Checks:read`); zero personal full-scope PATs for repo mutation. |
| **NFR-SEC-02** | Sandbox Isolation | Containers run non-root (`uid 10001`), `--cap-drop=ALL`, `--security-opt=no-new-privileges`, read-only rootfs where feasible, no Docker socket mount, no host env/secret mounts, memory/CPU/PID/time caps, and default-deny outbound network during build/test. |
| **NFR-SEC-03** | Prompt Injection Defense | Strict XML/delimiter tagging and role separation for untrusted Jira/repo text, output schema enforcement via Zod, tool-call policy validation before execution, and protected-path write blocks. |
| **NFR-SEC-04** | Secret Hygiene | Zero secrets stored in PostgreSQL plaintext or committed files; environment/secret-manager injection only; automatic log and prompt redaction for tokens, keys, and credentials. |
| **NFR-REL-01** | Durability & Idempotency | All webhook handlers deduplicated by delivery/event ID; BullMQ jobs idempotent; LangGraph checkpoints persisted after every node transition so worker restarts resume cleanly without duplicating branches or PRs. |
| **NFR-REL-02** | Concurrency Control | At most one active mutating execution per `(repository_id, jira_ticket_key)` enforced via PostgreSQL unique partial index / advisory lock. |
| **NFR-OBS-01** | End-to-End Traceability | Every execution carries a root OpenTelemetry `trace_id` propagated across NestJS API, BullMQ job, LangGraph nodes, LLM calls (Langfuse), MCP calls, and Docker commands. |
| **NFR-COST-01** | Token & Cost Guardrails | Per-execution and per-node token/USD budget ceilings enforced in `packages/ai-core`; runaway loops halt gracefully and transition to `FAILED` with budget diagnostic. |
| **NFR-MAINT-01** | Strict Typing & Modularity | TypeScript `strict: true` across all apps and packages; explicit Zod contracts at every external boundary (Jira, GitHub, LLM structured outputs, MCP tools, REST API). |
