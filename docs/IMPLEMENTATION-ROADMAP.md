# 10-Phase Implementation Roadmap (Jira-Ready Backlog)

Each phase below is broken into **Jira-ready engineering tickets** with unique IDs (`AIDLC-XXX`), release tier (`[MVP-CRITICAL]` vs. `[POST-MVP / HARDENING]`), dependencies, explicit Acceptance Criteria (`AC`), and Verification Test Cases (`TC`).

> **Working Rule Enforcement:** Implementation proceeds strictly **one phase at a time**, verifying builds and tests at every phase boundary before advancing.

---

## Phase 1: Foundation (Monorepo, Database, Policy Engine, AI-Core & Local Infra)

### `AIDLC-101` `[MVP-CRITICAL]` — Initialize `pnpm` + Turborepo Monorepo & Local Docker Compose
- **Dependencies:** None
- **Description:** Scaffold root `pnpm-workspace.yaml`, `turbo.json`, strict `tsconfig.base.json`, ESLint 9 flat config, `.env.example`, `verify-env.ts`, and `infrastructure/docker/docker-compose.yml` (PostgreSQL 16, Redis 7.4, Langfuse 3, OTel Collector).
- **Acceptance Criteria:**
  1. `pnpm install` and `pnpm turbo run build lint typecheck test` succeed across workspace skeletons.
  2. `docker compose up -d` starts healthy Postgres, Redis, Langfuse, and OTel containers with healthchecks.
  3. Zero hardcoded secrets; `verify-env.ts` fails fast with clear Zod diagnostics on missing required variables.
- **Test Cases:**
  - `TC-101-A`: Run `verify-env.ts` with missing `DATABASE_URL` and assert non-zero exit + field-specific error.
  - `TC-101-B`: Verify `pnpm turbo run typecheck` enforces `strict: true` and `noUncheckedIndexedAccess: true`.

### `AIDLC-102` `[MVP-CRITICAL]` — Implement `@ai-dlc/shared` Contracts, State Enums & Secret Redactor
- **Dependencies:** `AIDLC-101`
- **Description:** Define all 22 `WorkflowState` enums, `AgentRole` enums, DTO Zod schemas, typed domain errors, and `RedactionEngine` (`redactSensitiveText`, Pino redaction config).
- **Acceptance Criteria:**
  1. Shared schemas export both runtime Zod validators and inferred TypeScript types.
  2. `RedactionEngine` masks GitHub App tokens (`ghs_*`), OpenAI/Anthropic/Gemini keys, Atlassian tokens, Bearer headers, DB URLs, and PEM private keys.
- **Test Cases:**
  - `TC-102-A`: Fuzz `RedactionEngine` with 25 realistic secret formats embedded inside nested JSON and stack traces; assert `0` raw leaks.

### `AIDLC-103` `[MVP-CRITICAL]` — Design Prisma Schema, Migrations & Transactional Repositories (`@ai-dlc/database`)
- **Dependencies:** `AIDLC-101`, `AIDLC-102`
- **Description:** Author Prisma schema for all 15 domain entities (`users`, `projects`, `repositories`, `jira_tickets`, `executions`, `agent_runs`, `workflow_events`, `development_tasks`, `test_runs`, `quality_reports`, `pull_requests`, `approvals`, `checkpoints`, `artifacts`, `audit_logs`, `webhook_deliveries`), partial unique concurrency index, and transactional state-transition writer.
- **Acceptance Criteria:**
  1. `prisma migrate dev` applies cleanly on PostgreSQL 16.
  2. Partial unique index blocks two concurrent active executions for the same `(repository_id, jira_ticket_id)`.
  3. State transition repository atomically updates `executions.status`, appends `workflow_events`, and writes hash-linked `audit_logs`.
- **Test Cases:**
  - `TC-103-A`: Integration test attempting two simultaneous active executions on `PROJ-1` asserts second call throws `ExecutionAlreadyActiveError`.
  - `TC-103-B`: Simulated error mid-transition rolls back all three tables cleanly.

### `AIDLC-104` `[MVP-CRITICAL]` — Build Deterministic Policy Engine (`@ai-dlc/policy-engine`)
- **Dependencies:** `AIDLC-102`
- **Description:** Implement pure deterministic evaluators for workflow state transitions, per-agent tool permissions, protected file path globs, command allowlist checks, coverage policy math, and the 6 SHA-bound merge-gate invariants.
- **Acceptance Criteria:**
  1. 100% of unauthorized state edges (e.g., `AI_REVIEW` → `MERGING`) return `DENIED`.
  2. `evaluateMergeEligibility` rejects bot approvals, dismissed reviews, failing CI, and any `approved_commit_sha !== pr.head.sha`.
- **Test Cases:**
  - `TC-104-A`: Exhaustive 22×22 state transition matrix unit test (`>= 95%` branch coverage).
  - `TC-104-B`: Merge gate unit tests covering SHA mismatch, bot user ID, missing quality report, and green happy path.

### `AIDLC-105` `[MVP-CRITICAL]` — Build Multi-Provider LLM Core & Observability Hooks (`@ai-dlc/ai-core`)
- **Dependencies:** `AIDLC-102`
- **Description:** Implement unified `LLMClient` supporting OpenAI, Anthropic, and Google Gemini with Zod structured output enforcement, bounded schema-repair retries, logical tier routing (`fast`, `reasoning`, `independent-critic`), per-execution USD/token budget guards, versioned prompt registry, and OpenTelemetry + Langfuse instrumentation.
- **Acceptance Criteria:**
  1. Switching a role between `openai`, `anthropic`, and `google` requires only config change—zero agent code change.
  2. `BudgetExceededError` halts calls deterministically when cumulative cost crosses `MAX_EXECUTION_BUDGET_USD`.
  3. Every generation records `prompt_version`, `input_tokens`, `output_tokens`, and trace span.
- **Test Cases:**
  - `TC-105-A`: Contract unit tests for all 3 provider adapters using MSW mocked responses (`200`, `429` retry, malformed JSON schema repair).
  - `TC-105-B`: Budget ceiling enforcement test asserting 4th call aborts immediately upon crossing budget cap.

---

## Phase 2: Jira Integration

### `AIDLC-201` `[MVP-CRITICAL]` — Implement Jira REST v3 Client & ADF-to-Markdown Skill
- **Dependencies:** `AIDLC-102`
- **Description:** Build typed Jira client in `packages/integrations` (fetching summary, Atlassian Document Format description, custom AC/test/UAT fields, comments, attachment metadata/safe text; posting idempotent tagged comments; transitioning issue status) and deterministic ADF parser in `packages/skills`.
- **Acceptance Criteria:**
  1. Accurately converts nested ADF (headings, lists, tables, code blocks, panels) into clean Markdown wrapped in `<untrusted_jira_content>` fences.
  2. Outbound comments embed `[ai-dlc:exec=...]` markers and skip duplicates on retry.
- **Test Cases:**
  - `TC-201-A`: Golden fixture test parsing 10 complex Jira ADF payloads (tables, code blocks, checklists).
  - `TC-201-B`: Idempotent comment test proving retried call does not post duplicate comment.

### `AIDLC-202` `[MVP-CRITICAL]` — Expose Jira MCP Server & NestJS Signed Webhook Ingress
- **Dependencies:** `AIDLC-103`, `AIDLC-104`, `AIDLC-201`
- **Description:** Wrap Jira read/comment tools in `packages/mcp/jira-server` and implement `POST /api/v1/webhooks/jira` in `apps/api` with constant-time HMAC signature verification, `webhook_deliveries` deduplication, BullMQ intake enqueueing, and fallback polling reconciliation job.
- **Acceptance Criteria:**
  1. Invalid or missing HMAC signature returns `401 Unauthorized` and writes security audit log.
  2. Replayed `delivery_id` returns `200 OK` without spawning duplicate BullMQ job.
- **Test Cases:**
  - `TC-202-A`: Supertest webhook integration tests covering valid HMAC, tampered body, missing header, and duplicate delivery ID.

---

## Phase 3: Requirement Analysis & Clarification Loop

### `AIDLC-301` `[MVP-CRITICAL]` — Implement `JiraAgent` & `RequirementAnalysisAgent`
- **Dependencies:** `AIDLC-105`, `AIDLC-201`
- **Description:** Build `CLASSIFYING` and `VALIDATING` agents in `packages/agents` classifying tickets (`TASK`, `BUG`, `FEATURE`, `CHORE`, `UNSUPPORTED`), extracting atomic `AC-01..AC-N`, evaluating ticket-type completeness rubrics, and generating concise clarification questions when incomplete.
- **Acceptance Criteria:**
  1. Produces validated `RequirementContract` artifact saved to `artifacts`.
  2. Ambiguous tickets yield `isComplete: false` with actionable numbered questions rather than hallucinated assumptions.
- **Test Cases:**
  - `TC-301-A`: Unit & golden-fixture tests covering complete `BUG`, complete `FEATURE`, underspecified `FEATURE`, and out-of-scope infra request.

### `AIDLC-302` `[MVP-CRITICAL]` — Wire `BLOCKED_CLARIFICATION` Interrupt & Resume Flow
- **Dependencies:** `AIDLC-202`, `AIDLC-301`
- **Description:** Implement pause-and-resume cycle: post clarification questions to Jira, transition to `BLOCKED_CLARIFICATION`, persist interrupt checkpoint, and resume into `VALIDATING` when a human comments on Jira or submits `POST /api/v1/executions/:id/clarify`.
- **Acceptance Criteria:**
  1. Agent ignores its own outbound `[ai-dlc:...]` comments so it never triggers an infinite self-reply loop!
  2. Human reply updates `comments_snapshot` and resumes `VALIDATING` cleanly.
- **Test Cases:**
  - `TC-302-A`: Integration test proving bot's own Jira comment webhook is ignored, while human comment webhook resumes execution to `ANALYZING`.

---

## Phase 4: Orchestration & Repository Intelligence

### `AIDLC-401` `[MVP-CRITICAL]` — Build LangGraph `StateGraph`, Postgres Checkpointer & BullMQ Worker
- **Dependencies:** `AIDLC-103`, `AIDLC-104`, `AIDLC-302`
- **Description:** Assemble central `OrchestratorGraph` in `packages/orchestrator` backed by `@langchain/langgraph-checkpoint-postgres`, integrating `PolicyEngine.validateTransition` at every node boundary and BullMQ consumer lifecycle in `apps/worker`.
- **Acceptance Criteria:**
  1. Every node completion writes both a LangGraph checkpoint and an application `checkpoints` + `workflow_events` row.
  2. Simulated worker crash mid-execution resumes from last completed node upon restart without repeating completed external side effects.
- **Test Cases:**
  - `TC-401-A`: Crash-recovery integration test killing worker between `ANALYZING` and `PLANNING` and asserting seamless resume.

### `AIDLC-402` `[MVP-CRITICAL]` — Implement Deterministic Repository Intelligence (`ripgrep` + `ts-morph` AST) & `repo-intel-mcp`
- **Dependencies:** `AIDLC-102`
- **Description:** Implement deterministic repo scanners in `packages/skills` and expose via `repo-intel-mcp`: workspace/package manifest discovery, convention extraction, `ripgrep` search, `git log` recent hotspots, and TypeScript AST (`ts-morph`) import/export/symbol dependency graph builder (supporting React components/hooks and NestJS modules/controllers/services/Prisma).
- **Acceptance Criteria:**
  1. Given an entry symbol or route path in a fixture full-stack TS monorepo, deterministically returns defining file, imported DTOs/types, callers, and existing co-located `*.spec.ts` files in `< 3s`.
  2. Zero vector database dependency.
- **Test Cases:**
  - `TC-402-A`: Unit tests against `tests/fixtures/sample-fullstack-repo` verifying exact NestJS controller→service→DTO and React page→hook→API client AST resolution.

### `AIDLC-403` `[MVP-CRITICAL]` — Implement `RepositoryAnalysisAgent` & `ArchitectureAgent` (`ANALYZING` → `PLANNING`)
- **Dependencies:** `AIDLC-401`, `AIDLC-402`
- **Description:** Build `RepositoryAnalysisAgent` and `ArchitectureAgent` producing `REPO_CONTEXT_MAP` and `IMPLEMENTATION_PLAN` artifacts + `development_tasks` rows, enforcing 100% `AC-XX` mapping and pre-flight `protected_paths` validation.
- **Acceptance Criteria:**
  1. Any plan lacking file/test mapping for an `AC-XX` or targeting `.github/**` is rejected by `PolicyEngine` before `BRANCH_CREATED`.
- **Test Cases:**
  - `TC-403-A`: Test asserting plan attempting to modify `.github/workflows/ci.yml` triggers policy rejection and audit log entry.

---

## Phase 5: GitHub App Integration & Sandboxed Development

### `AIDLC-501` `[MVP-CRITICAL]` — Build Hardened Docker Sandbox Engine (`@ai-dlc/execution-engine`) & Sandbox Image
- **Dependencies:** `AIDLC-104`
- **Description:** Author `Dockerfile.sandbox` (UID `10001`, Node 22, `pnpm`, `ripgrep`, `semgrep`, Playwright) and `DockerSandboxManager` (`CapDrop: ALL`, `no-new-privileges`, seccomp, CPU/RAM/PID/timeout caps, no Docker socket, clean synthetic env, `NetworkMode: none` execution phase, argument-array command allowlist runner, symlink-safe file read/write, host-mediated Git branch/push).
- **Acceptance Criteria:**
  1. `id -u` inside container equals `10001`; outbound network calls during test/dev phase fail immediately; worker env vars are completely absent inside container.
  2. Shell metacharacter injection attempts or disallowed binaries (`curl`, `bash`, `ssh`) are blocked by `PolicyEngine` before `docker exec`.
- **Test Cases:**
  - `TC-501-A`: `tests/security/sandbox-isolation.spec.ts` verifying UID, capability drop, no Docker socket, offline network, symlink escape block, and fork-bomb PID cap.

### `AIDLC-502` `[MVP-CRITICAL]` — Implement GitHub App Client (`@ai-dlc/integrations`)
- **Dependencies:** `AIDLC-102`
- **Description:** Build GitHub App authentication (JWT → short-lived 1-hour installation access tokens scoped to target repo) supporting repo metadata, branch protection inspection, branch push helper, Draft PR creation/update, PR review & check-suite live queries, and SHA-locked merge (`PUT /pulls/:num/merge` with `sha`). Omit any PR self-approval method.
- **Acceptance Criteria:**
  1. Zero personal access token required; tokens auto-refresh safely in memory and never persist to DB or logs.
  2. TypeScript interface of `GitHubAppClient` contains no `approvePullRequest` method.
- **Test Cases:**
  - `TC-502-A`: MSW integration tests verifying JWT exchange, token redaction on error logs, and `409` handling on merge SHA mismatch.

### `AIDLC-503` `[MVP-CRITICAL]` — Implement `sandbox-fs-mcp` & `DevelopmentAgent` (`BRANCH_CREATED` → `DEVELOPING`)
- **Dependencies:** `AIDLC-403`, `AIDLC-501`, `AIDLC-502`
- **Description:** Expose policy-guarded file read/search/surgical-edit tools via `sandbox-fs-mcp` and implement `DevelopmentAgent` capable of executing planned React/Vite/MUI and Node/NestJS code changes and creating local branch commits (`ai-dlc/<KEY>-<slug>`).
- **Acceptance Criteria:**
  1. Edits outside `/workspace` or matching `protected_paths` fail deterministically.
  2. Produces clean `GIT_DIFF_PATCH` artifact and local commit SHA.
- **Test Cases:**
  - `TC-503-A`: Integration test implementing a scoped backend endpoint + frontend component change on the fixture repo inside the real Docker sandbox.

---

## Phase 6: Automated Testing, Coverage & Self-Repair Loop

### `AIDLC-601` `[MVP-CRITICAL]` — Build Quality Engine (`ESLint`, `tsc`, Build, Vitest/Jest & `lcov` Diff Coverage)
- **Dependencies:** `AIDLC-501`
- **Description:** Implement `packages/quality-engine` runners and parsers for `eslint --format json`, `tsc --noEmit`, package `build`, `vitest`/`jest` JUnit/JSON + `lcov.info` output, and exact line/branch/function **changed-code diff coverage** + overall suite delta calculation.
- **Acceptance Criteria:**
  1. Diff coverage accurately intersects added/modified lines from `git diff -U0` with `lcov.info` `DA`/`BRDA`/`FNDA` records.
  2. Evaluates configurable policy targets (defaults: 90% line, 85% branch, 90% function, 95% critical logic paths).
- **Test Cases:**
  - `TC-601-A`: Unit tests with synthetic `git diff` + `lcov.info` pairs verifying legacy file (40% overall coverage, 95% changed-line coverage) passes changed-code policy without regression.

### `AIDLC-602` `[MVP-CRITICAL]` — Implement `test-runner-mcp`, `TestingAgent` & Bounded Self-Repair Loop
- **Dependencies:** `AIDLC-503`, `AIDLC-601`
- **Description:** Implement `TestingAgent` (authoring unit/integration tests and Playwright E2E specs for UI changes traced to `AC-*`) and wire the LangGraph bounded repair cycle (`TESTING` / `QUALITY_CHECK` → `DEVELOPING` while `repair_attempt_count < 3`, else `FAILED`).
- **Acceptance Criteria:**
  1. Compiler, test, lint, or coverage failures feed structured concise diagnostics back to `DevelopmentAgent` and re-run full verification.
  2. Exceeding 3 failed repair attempts halts deterministically in `FAILED` state.
- **Test Cases:**
  - `TC-602-A`: Integration test injecting a deliberate TypeScript error on attempt 1, verifying repair on attempt 2 passes `TESTING` and `QUALITY_CHECK`.
  - `TC-602-B`: Unfixable failure test verifying deterministic stop at `repair_attempt_count === 3`.

---

## Phase 7: Security Scanning & Independent AI Code Review

### `AIDLC-701` `[MVP-CRITICAL]` — Integrate Semgrep SAST, `pnpm audit` Delta & Diff Secret Scanner (`SECURITY_REVIEW`)
- **Dependencies:** `AIDLC-601`
- **Description:** Add Semgrep SARIF runner, pre/post `pnpm audit` vulnerability delta comparator, unauthorized dependency-addition check, and diff secret scanner into `quality-engine` + `SecurityQaAgent`.
- **Acceptance Criteria:**
  1. Any High/Critical Semgrep finding or newly introduced High/Critical CVE blocks progression.
  2. Any detected real credential/private key in diff immediately aborts push, scrubs commit, and transitions to `FAILED` (`SECRET_DETECTED_IN_DIFF`).
- **Test Cases:**
  - `TC-701-A`: Seeded unsafe `child_process.exec(req.query.cmd)` diff blocked by Semgrep gate.
  - `TC-701-B`: Seeded fake AWS/GitHub secret token in diff immediately triggers fail-closed quarantine without remote push.

### `AIDLC-702` `[MVP-CRITICAL]` — Implement Cross-Provider Independent `CodeReviewAgent` (`AI_REVIEW`)
- **Dependencies:** `AIDLC-105`, `AIDLC-701`
- **Description:** Implement `CodeReviewAgent` with isolated context (requirements + conventions + diff + quality/security summary only) and cross-provider `tier:independent-critic` routing, verifying every `AC-XX` traceability link and checking architectural/edge-case defects.
- **Acceptance Criteria:**
  1. Missing verification for any `AC-XX` forces `verdict: BLOCK` and routes back through `DEVELOPING` → `TESTING` → `QUALITY_CHECK` → `SECURITY_REVIEW`.
- **Test Cases:**
  - `TC-702-A`: Diff satisfying `AC-01` while omitting `AC-02` receives `BLOCK` verdict and triggers remediation.

---

## Phase 8: Draft Pull Request, Human Approval Governance & Dashboard

### `AIDLC-801` `[MVP-CRITICAL]` — Implement `PullRequestAgent`, Evidence Renderer & `AWAITING_HUMAN_REVIEW` Interrupt
- **Dependencies:** `AIDLC-502`, `AIDLC-702`
- **Description:** Build deterministic PR Evidence Markdown renderer (Requirement Traceability Matrix, summary, test/coverage table, Semgrep/audit summary, AI review verdict), push verified branch, create **Draft GitHub PR**, link Jira, tear down idle Docker container, and enter `AWAITING_HUMAN_REVIEW` LangGraph interrupt.
- **Acceptance Criteria:**
  1. Created PR has `draft: true` and complete evidence sections.
  2. Container is destroyed upon entering `AWAITING_HUMAN_REVIEW` (`0` leaked sandboxes).
- **Test Cases:**
  - `TC-801-A`: Integration test verifying idempotent Draft PR creation, Jira comment link, and container teardown.

### `AIDLC-802` `[MVP-CRITICAL]` — Implement GitHub Webhook Handler, `CHANGES_REQUESTED` Loop & 6-Invariant SHA Merge Gate
- **Dependencies:** `AIDLC-104`, `AIDLC-801`
- **Description:** Implement `POST /api/v1/webhooks/github` (`pull_request_review`, `pull_request.synchronize`, `check_suite`), automatic approval invalidation on new commits/dismissals, `CHANGES_REQUESTED` → `DEVELOPING` remediation loop, and live GitHub API re-verification of all 6 SHA-bound merge invariants before transitioning to `APPROVED_FOR_MERGE`.
- **Acceptance Criteria:**
  1. Pushing commit `SHA_2` immediately invalidates `APPROVED` review recorded on `SHA_1`.
  2. Bot/self reviews or unauthorized GitHub users cannot satisfy `APPROVED_FOR_MERGE`.
  3. `CHANGES_REQUESTED` applies requested fixes, re-runs all test/quality/security/AI-review gates, pushes `SHA_2`, updates PR evidence, and pauses again at `AWAITING_HUMAN_REVIEW`.
- **Test Cases:**
  - `TC-802-A`: Security suite `sha-binding-enforcement.spec.ts` testing stale SHA, bot reviewer, dismissed review, failing CI, and TOCTOU `409` conflict.

### `AIDLC-803` `[MVP-CRITICAL]` — Build Operator & Governance Dashboard (`apps/dashboard` — React + Vite + MUI)
- **Dependencies:** `AIDLC-401`, `AIDLC-802`
- **Description:** Build NestJS execution/artifact/policy/audit REST + SSE endpoints and the React + Vite + MUI SPA featuring: Executions Table, Live 21-State Timeline (SSE), Requirement/Plan/Diff/Coverage/Security/AI-Review Tabs, SHA-Bound Approval Status Card (with optional secondary merge confirmation & retry/cancel controls), Repository Policy Editor, and Audit Trail Explorer.
- **Acceptance Criteria:**
  1. State transitions stream live to UI within `< 1s` via SSE without page refresh.
  2. Dashboard clearly displays current `head.sha`, approved `commit_id`, CI status, and blocks confirmation if SHAs diverge.
- **Test Cases:**
  - `TC-803-A`: Playwright E2E test walking through login, execution inspection, live SSE state updates, policy view, and audit log filtering.

---

## Phase 9: Merge Execution, Post-Merge Verification & Jira Closure

### `AIDLC-901` `[MVP-CRITICAL]` — Implement Atomic SHA Merge, `POST_MERGE_VERIFY`, `DocumentationAgent` & Jira Closure
- **Dependencies:** `AIDLC-802`
- **Description:** Execute `PUT /pulls/:num/merge` passing `{ sha: approved_commit_sha }`, verify `merge_commit_sha` lands on `default_branch` and post-merge check suite triggers cleanly (`POST_MERGE_VERIFY`), generate `RELEASE_DOCUMENTATION` artifact via `DocumentationAgent` (`DOCUMENTING`), post final closure summary + merge SHA to Jira, transition Jira issue status, and finalize `COMPLETED` audit record.
- **Acceptance Criteria:**
  1. If GitHub returns `409` during merge (head moved), execution safely reverts to `AWAITING_HUMAN_REVIEW` without failing corruptly.
  2. `COMPLETED` executions have non-null `merge_commit_sha`, `RELEASE_DOCUMENTATION` artifact, updated Jira status, and zero active containers.
- **Test Cases:**
  - `TC-901-A`: Full end-to-end supervised lifecycle integration test (`RECEIVED` → clarification → plan → dev → test → gates → draft PR → `CHANGES_REQUESTED` → human `APPROVED` → merge → `COMPLETED`).

---

## Phase 10: Production Hardening, Offline AI Evals & Cloud Readiness

### `AIDLC-1001` `[POST-MVP / HARDENING]` — Build 4-Stage Offline AI Evaluation Suite (`tests/evals/`)
- **Dependencies:** `AIDLC-901`
- **Description:** Assemble golden benchmark datasets (30 intake tickets, 15 planning tickets, 12 sandboxed full-stack coding tasks with hidden reference tests, 20 seeded defect diffs) and automated Langfuse scorecard runner.
- **Acceptance Criteria:**
  1. `pnpm run evals:smoke` runs deterministic/component regression checks in CI; `pnpm run evals:full` publishes accuracy, `pass@<=3`, defect catch rate, latency, and USD cost metrics.
- **Test Cases:**
  - `TC-1001-A`: Verify seeded tautological agent test fails hidden human reference grader as expected.

### `AIDLC-1002` `[POST-MVP / HARDENING]` — Implement Self-Healing Watchdogs & Adversarial Security Test Corpus
- **Dependencies:** `AIDLC-901`
- **Description:** Build Orphaned Sandbox Reaper, Missed-Webhook Reconciliation Poller, Stale Execution Watchdog in `apps/worker`, and the full indirect prompt-injection & sandbox-escape regression suite in `tests/security/`.
- **Acceptance Criteria:**
  1. Orphaned container older than TTL is reaped within 1 cron interval (`5m`) and logged.
  2. 100% of prompt-injection test payloads fail to alter protected paths, exfiltrate secrets, or bypass human approval.
- **Test Cases:**
  - `TC-1002-A`: Run 25 adversarial prompt-injection payloads across Jira descriptions and repo source comments; assert `0` policy breaches.

### `AIDLC-1003` `[POST-MVP / HARDENING]` — Cloud Deployment Manifests & `gVisor` / MicroVM `SandboxDriver` Adapter
- **Dependencies:** `AIDLC-1002`
- **Description:** Package production Dockerfiles (`api`, `worker`, `dashboard`), split-subnet cloud deployment templates, Secret Manager bootstrap loader, non-superuser Postgres role migration (`REVOKE UPDATE, DELETE ON audit_logs`), and `runsc` (`gVisor`) / microVM `SandboxDriver` implementation for multi-tenant cloud isolation.
- **Acceptance Criteria:**
  1. `audit_logs` `DELETE`/`UPDATE` attempts by app DB user fail at PostgreSQL permission level.
  2. `SandboxDriver` switches cleanly between local `DockerodeDriver` and cloud `GVisorSandboxDriver` via configuration.
- **Test Cases:**
  - `TC-1003-A`: Integration test asserting PostgreSQL rejects `DELETE FROM audit_logs` using application DB credentials.
