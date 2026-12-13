# MVP Scope & Prioritized Backlog

## 1. MVP Objective

Deliver a **rock-solid, end-to-end supervised loop** for **one Jira project** and **one TypeScript GitHub repository** (supporting both React/Vite/MUI frontend changes and Node/NestJS backend changes), proving every governance, sandbox security, quality gate, and SHA-bound human approval invariant before scaling horizontally.

---

## 2. In-Scope vs. Out-of-Scope for MVP

| Capability Area | In MVP Scope (Release 0.1) | Deferred Post-MVP (Release 0.2+) |
| :--- | :--- | :--- |
| **Tenancy & Topology** | Single organization, 1 Jira project, 1 GitHub repository (monorepo or standard full-stack TS repo). | Multi-org tenancy, cross-repository coordinated PRs, microservices spanning multiple Git repos. |
| **Supported Ticket Types** | Well-scoped `TASK`, `BUG`, and small-to-medium `FEATURE` tickets touching ≤ 12 files. | Large architectural migrations, DB data backfills on prod, multi-sprint epics (automatically flagged `UNSUPPORTED` or `BLOCKED_CLARIFICATION`). |
| **Intake Mechanism** | Jira webhook (issue assigned / trigger label) + manual "Run Ticket" trigger from Dashboard + missed-webhook polling fallback. | Bi-directional Slack/Teams chat clarification bots (Jira comments + Dashboard used in MVP). |
| **Repository Intelligence** | Filesystem scan, `package.json` graph, `ripgrep`, `git log/blame`, TypeScript AST (`ts-morph`), existing docs. | Vector database / embeddings / RAG indexing (added only if repo scale proves lexical + AST insufficient). |
| **Execution Sandbox** | Hardened local/host non-root Docker containers with resource limits, seccomp, `--cap-drop=ALL`, no Docker socket, offline test phase. | Cloud microVM pools (Firecracker / gVisor / Kata Containers on Kubernetes). |
| **LLM Providers** | Unified provider abstraction (`OpenAI`, `Anthropic`, `Google Gemini`) with configurable model routing & fallback. | Self-hosted open-weight vLLM clusters or fine-tuned custom models. |
| **Quality & Security Gates** | ESLint, `tsc`, build, Vitest/Jest, Playwright (for UI tasks), changed-code + suite coverage, Semgrep, `pnpm audit`, secret scan, independent AI review. | Dynamic DAST fuzzing against staging clusters, license compliance legal workflows. |
| **Human Governance** | Draft PR creation, GitHub `APPROVED` / `CHANGES_REQUESTED` webhook handling, strict `head.sha` approval binding, branch protection check, merge & post-merge CI check. | Multi-stage enterprise CAB approvals (ServiceNow integration). |
| **Dashboard** | React + Vite + MUI operator console: executions list, live state timeline, artifact/diff/gate viewer, policy config, approval status, audit log table. | Custom analytics BI builder, multi-team cost chargeback billing portals. |

---

## 3. MVP Ticket Eligibility Guardrails

To maintain high reliability and developer trust in the first release, the Requirement Analysis & Architecture agents enforce explicit complexity bounds during `CLASSIFYING` and `PLANNING`:

1. **Allowed Change Categories:**
   - Adding or modifying NestJS endpoints, DTO validation, services, Prisma queries, and unit/integration tests.
   - Adding or modifying React + MUI components, forms, hooks, client API calls, state logic, and Vitest/Playwright tests.
   - Fixing reproducible bugs with regression tests.
2. **Automatic Escalation Triggers (`BLOCKED_CLARIFICATION` or Human Handoff):**
   - Missing acceptance criteria or contradictory behavioral requirements.
   - Destructive database schema changes (`DROP TABLE`, `DROP COLUMN`) without explicit migration approval flag.
   - Changes requiring new third-party SaaS credentials or external infrastructure changes.
   - Changes attempting to modify protected governance files (`.github/workflows/*`, `CODEOWNERS`, security policies).

---

## 4. Prioritized MVP Backlog (MoSCoW)

### Must-Have (P0 — Blocks MVP Launch)
1. **P0-01:** Monorepo scaffold (`pnpm` + Turborepo), strict TypeScript config, Docker Compose (`Postgres`, `Redis`, `Langfuse`), Prisma schema & migrations.
2. **P0-02:** Policy Engine (`packages/policy-engine`) enforcing all 21 workflow state transitions, agent tool permissions, protected file globs, and SHA-bound approval rules.
3. **P0-03:** LLM Provider Abstraction (`packages/ai-core`) supporting OpenAI, Anthropic, and Google Gemini with Zod structured outputs, token budgets, and Langfuse/OTel tracing.
4. **P0-04:** Jira Integration & Webhook Ingress (HMAC verification, idempotent event store, ADF parser, clarification comment poster) + Jira MCP server.
5. **P0-05:** Requirement Classifier & Completeness Validator Agents (`RECEIVED` → `CLASSIFYING` → `VALIDATING` / `BLOCKED_CLARIFICATION`).
6. **P0-06:** Hardened Docker Sandbox Engine (`packages/execution-engine`) with non-root workspace image, command allowlist, resource caps, and Git branch operations.
7. **P0-07:** Deterministic Repo Intelligence (`ripgrep`, `ts-morph` AST graph, manifest parser) + Architecture/Planning Agent (`ANALYZING` → `PLANNING`).
8. **P0-08:** LangGraph Orchestrator (`packages/orchestrator`) with Postgres checkpointer, human-in-the-loop interrupts, and BullMQ worker integration.
9. **P0-09:** Development & Testing Agents + Quality Engine (`ESLint`, `tsc`, build, Vitest/Jest, diff coverage, bounded 3-attempt self-repair loop).
10. **P0-10:** Security & Independent AI Review gates (`Semgrep`, `pnpm audit`, secret scanner, separate Reviewer Agent).
11. **P0-11:** GitHub App Integration (draft PR with evidence template, review webhook handler, `CHANGES_REQUESTED` loop, `head.sha`-bound merge gate, post-merge check, Jira closure).
12. **P0-12:** Operator Dashboard (`apps/dashboard` in React + Vite + MUI) showing live executions, gates, artifacts, approval state, and audit trail.

### Should-Have (P1 — Included in Late MVP / Fast-Follow)
1. **P1-01:** Playwright E2E test authoring and headless execution inside the sandbox for frontend UI tickets.
2. **P1-02:** Offline Evaluation Suite (`tests/evals`) with 15+ golden Jira tickets measuring classification precision, clarification recall, and patch pass rate.
3. **P1-03:** Automated attachment inspection for text/JSON/log/OpenAPI attachments on Jira tickets.

### Could-Have (P2 — Post-MVP Enhancements)
1. **P2-01:** Optional human approval interrupt right after `PLANNING` (before code generation) configurable per ticket risk level.
2. **P2-02:** Image/screenshot attachment multimodal analysis for UI bug tickets.
3. **P2-03:** Multi-repository workspace presets and cloud microVM runner driver.
