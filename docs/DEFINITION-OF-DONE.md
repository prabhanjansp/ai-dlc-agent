# Definition of Done (DoD)

This document defines two distinct levels of completion:
1. **Agent Execution DoD:** What an individual Jira ticket execution must satisfy before the AI-DLC Agent can mark it `COMPLETED`.
2. **Platform Engineering DoD:** What each implementation phase of this platform must satisfy before moving to the next phase.

---

## 1. Agent Execution Definition of Done (Per Jira Ticket)

An AI-DLC execution may transition to `COMPLETED` **if and only if** every criterion below is verified and persisted in PostgreSQL:

### A. Requirement & Planning Criteria
- [ ] Jira issue snapshot (title, description, acceptance criteria, comments) is captured and versioned.
- [ ] Ticket type is classified and requirement completeness check passed (or all `BLOCKED_CLARIFICATION` questions were answered by a human).
- [ ] Structured Implementation Plan maps 100% of extracted acceptance criteria (`AC-1..AC-N`) to concrete code changes and verification tests.

### B. Implementation, Testing & Quality Criteria
- [ ] All code modifications reside on an isolated feature branch (`ai-dlc/<JIRA-KEY>-<slug>`) and touch zero prohibited paths.
- [ ] `ESLint` passes with zero new errors (and zero warnings if repo policy enforces `--max-warnings=0`).
- [ ] TypeScript type checking (`tsc --noEmit`) passes with zero errors across affected packages.
- [ ] Production build succeeds inside the isolated Docker sandbox.
- [ ] All existing and newly added unit/integration tests (and Playwright E2E tests when applicable) pass inside the sandbox.
- [ ] Coverage policy check passes:
  - Changed-code coverage meets configured thresholds (default targets: **90% line, 85% branch, 90% function, 95% critical business logic**).
  - Overall repository coverage does not regress (and meets repo suite policy where configured).

### C. Security & Independent Review Criteria
- [ ] Semgrep SAST scan reports zero Critical or High findings on modified/added code.
- [ ] Dependency audit (`pnpm audit`) introduces zero new Critical or High vulnerabilities (and any new dependency was explicitly justified and allowed by policy).
- [ ] Secret scanner detects zero hardcoded credentials, tokens, or private keys in the diff.
- [ ] Independent AI Code Review Agent returns `PASS` (or `PASS_WITH_ADVISORIES`) with all blocking review items resolved.

### D. Pull Request, Human Approval & Closure Criteria
- [ ] GitHub Pull Request contains complete structured evidence (traceability matrix, test summary, coverage report, security summary, AI review report) and is linked to the Jira ticket.
- [ ] **Human Approval Verified:** At least one authorized human reviewer (not the GitHub App/bot identity) submitted an `APPROVED` review on GitHub for the **exact current `head.sha`**.
- [ ] All required GitHub branch-protection checks and CI workflows on `head.sha` passed.
- [ ] Policy Engine recorded `APPROVAL_VALID` bound to `(pr_number, head_sha, reviewer_id, approved_at)`.
- [ ] PR merged cleanly into target base branch; merge commit SHA recorded.
- [ ] Post-merge verification confirmed the base branch exists at the merge SHA and post-merge CI did not immediately fail on trigger.
- [ ] Change documentation artifact generated and persisted; Jira ticket updated with final summary, PR URL, merge commit SHA, and transitioned to configured Done/Resolved status.
- [ ] Ephemeral Docker sandbox workspace destroyed and verified absent.

---

## 2. Platform Engineering Definition of Done (Per Roadmap Phase)

When building the AI-DLC platform itself across Phases 1–10, no phase is complete until:

1. **Type & Lint Cleanliness:** `pnpm turbo run typecheck lint build` exits `0` across all workspaces with TypeScript `strict: true` and zero `any` escapes unless explicitly documented and justified.
2. **Schema & Contract Validation:** All external inputs/outputs (REST DTOs, webhook payloads, MCP tool args, LLM structured responses) have Zod schemas with unit tests for both valid and malformed payloads.
3. **Automated Tests Written & Run:**
   - Unit tests for domain logic, policy rules, state machine guards, and parsers.
   - Integration tests for database repositories, BullMQ queues, Docker execution boundaries, and mocked external APIs.
   - Security regression tests for any security boundary introduced in the phase.
4. **No Hardcoded Secrets:** `.env.example` updated with every new configuration variable; secret redaction verified in logs.
5. **Observability Wired:** OpenTelemetry spans and structured log events emitted for every new subsystem.
6. **Documentation Synchronized:** Any deviation or refinement discovered during implementation is reflected back into `docs/` and `docs/adr/`.
7. **Phase Verification Report:** Completed work, exact verification commands run, test results, known limitations, and next-phase readiness reported to the human reviewer.
