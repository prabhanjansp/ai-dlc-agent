# AI-DLC Supervised Development Agent

A production-oriented, **supervised AI Software Development Lifecycle (AI-DLC) platform** built in TypeScript. When a Jira ticket is assigned, the system retrieves and validates requirements, analyzes the target GitHub repository using deterministic static analysis and AST inspection, generates an implementation plan, executes code changes and tests inside an isolated Docker sandbox, runs quality and security gates, opens a draft GitHub Pull Request with structured evidence, and **pauses for mandatory, commit-SHA-bound human approval** before merge and post-merge closure.

> **Governance Guarantee:** The agent can create branches, commits, and draft Pull Requests, and post comments/status updates, but it **never** approves its own Pull Requests, bypasses branch protection, or merges without an explicit, verified human approval bound to the exact PR `head.sha`.

---

## Core Capabilities

1. **Jira Intake & Requirement Validation**: Fetches issue summary, description, acceptance criteria, test cases, UAT points, attachments, and comments; classifies ticket type (`TASK`, `BUG`, `FEATURE`, `CHORE`, `SPIKE`); transitions to `BLOCKED_CLARIFICATION` and posts structured questions if critical requirements are missing.
2. **Deterministic-First Repository Intelligence**: Traverses repo structure, `package.json` manifests, `ripgrep` search, `git` history, and TypeScript Compiler API / `ts-morph` AST dependency graphs (no premature vector database in MVP).
3. **Supervised Multi-Agent Orchestration (LangGraph.js)**: Coordinates 10 specialized role agents via a central Orchestrator using durable PostgreSQL checkpoints, human-in-the-loop interrupts, and policy-validated state transitions.
4. **Isolated Docker Sandbox Execution**: Runs builds, linters, tests, and Git operations inside ephemeral, non-root, resource-capped, network-restricted containers with strict command allowlists and zero host secret mounts.
5. **Multi-Layer Quality & Security Gates**: Enforces ESLint, TypeScript typecheck, build, Vitest/Jest + Playwright execution, changed-code and overall coverage policies, Semgrep SAST, `pnpm audit`, and independent AI code review before PR creation.
6. **SHA-Bound Human Approval & Audit Trail**: Verifies authorized GitHub human review, passing CI checks, and policy compliance bound to the exact commit SHA; invalidates stale approvals automatically on new commits.

---

## Proposed Monorepo Structure (`pnpm` + `Turborepo`)

```text
ai-dlc-agent/
├── README.md
├── package.json
├── pnpm-workspace.yaml
├── turbo.json
├── tsconfig.base.json
├── .env.example
├── .gitignore
├── .npmrc
├── apps/
│   ├── dashboard/                  # React + Vite + MUI operator & governance dashboard
│   │   ├── src/
│   │   │   ├── pages/              # Executions, Ticket Detail, Diff/Evidence, Approvals, Policies, Audit
│   │   │   ├── components/         # State timeline, LangGraph node viewer, SHA badge, Gate cards
│   │   │   ├── api/                # Typed REST/SSE client
│   │   │   └── theme/              # MUI theme & layout
│   │   ├── index.html
│   │   ├── vite.config.ts
│   │   └── package.json
│   ├── api/                        # NestJS control-plane HTTP API & webhook ingress
│   │   ├── src/
│   │   │   ├── auth/               # RBAC, operator auth, session/JWT guards
│   │   │   ├── webhooks/           # Signature-verified Jira & GitHub App webhooks (idempotent)
│   │   │   ├── executions/         # Execution lifecycle, state queries, SSE streams, cancel/retry
│   │   │   ├── approvals/          # Human approval verification, SHA binding, rejection handling
│   │   │   ├── policies/           # Configurable coverage, command, path, and approval policies
│   │   │   ├── integrations/       # Jira project & GitHub installation bindings
│   │   │   ├── audit/              # Immutable audit log queries & compliance export
│   │   │   └── main.ts
│   │   └── package.json
│   └── worker/                     # BullMQ background worker running LangGraph executions
│       ├── src/
│       │   ├── processors/         # ticket-intake, graph-execution, webhook-resume, post-merge
│       │   ├── schedulers/         # stale-execution watchdog, sandbox reaper, webhook reconciliation
│       │   └── main.ts
│       └── package.json
├── packages/
│   ├── shared/                     # Zod schemas, workflow enums, DTO contracts, typed errors, redaction utils
│   ├── database/                   # Prisma schema, migrations, repositories, advisory locking
│   ├── policy-engine/              # Transition guards, role permissions, path protections, SHA approval validator
│   ├── ai-core/                    # OpenAI / Anthropic / Google Gemini provider abstraction, structured output, token budgets, prompt registry, OpenTelemetry + Langfuse hooks
│   ├── integrations/               # Jira REST v3 client, GitHub App Octokit client (installation tokens)
│   ├── mcp/                        # MCP servers & client adapters (jira, github, repo-intel, sandbox-fs, test-runner)
│   ├── execution-engine/           # Docker workspace lifecycle, non-root runner, command allowlist, safe Git ops
│   ├── quality-engine/             # ESLint, tsc, build, Vitest/Jest, Playwright, lcov diff-coverage, Semgrep, pnpm audit
│   ├── skills/                     # Deterministic & hybrid reusable capabilities invoked by agents
│   ├── agents/                     # Orchestrator + 10 specialized role agents (prompts, schemas, tool bindings)
│   └── orchestrator/               # LangGraph.js StateGraph, Postgres checkpointer, interrupts, recovery logic
├── infrastructure/
│   ├── docker/
│   │   ├── docker-compose.yml      # Local Postgres, Redis, Langfuse, OpenTelemetry Collector
│   │   ├── Dockerfile.api
│   │   ├── Dockerfile.worker
│   │   ├── Dockerfile.dashboard
│   │   └── sandbox/
│   │       ├── Dockerfile.sandbox  # Hardened non-root Node/Playwright/Semgrep/ripgrep workspace image
│   │       └── seccomp-profile.json
│   └── scripts/
│       ├── setup-local.sh
│       ├── build-sandbox.sh
│       └── verify-env.ts
├── docs/                           # Complete architecture, workflow, security, and governance documentation
│   ├── PROJECT-VISION.md
│   ├── PROJECT-REQUIREMENTS.md
│   ├── SYSTEM-ARCHITECTURE.md
│   ├── TECHNOLOGY-STACK.md
│   ├── MULTI-AGENT-ARCHITECTURE.md
│   ├── COMPLETE-AI-DLC-WORKFLOW.md
│   ├── WORKFLOW-STATE-CONTRACT.md
│   ├── DATABASE-DESIGN.md
│   ├── AGENT-PERMISSION-MATRIX.md
│   ├── IMPLEMENTATION-ROADMAP.md
│   ├── MVP-SCOPE.md
│   ├── DEFINITION-OF-DONE.md
│   ├── REQUIREMENT-TRACEABILITY.md
│   ├── SANDBOX-EXECUTION-POLICY.md
│   ├── AI-EVALUATION-STRATEGY.md
│   ├── HUMAN-APPROVAL-POLICY.md
│   ├── SECURITY-ARCHITECTURE.md
│   ├── API-DESIGN.md
│   ├── TESTING-STRATEGY.md
│   ├── OBSERVABILITY-AND-LOGGING.md
│   ├── DEPLOYMENT-STRATEGY.md
│   ├── ERROR-HANDLING-AND-RECOVERY.md
│   └── adr/
│       ├── README.md
│       ├── ADR-001-monorepo-turborepo-pnpm.md
│       ├── ADR-002-langgraph-orchestration-and-dual-state.md
│       ├── ADR-003-mcp-and-deterministic-skills-boundary.md
│       ├── ADR-004-docker-sandbox-and-production-isolation.md
│       ├── ADR-005-ast-and-ripgrep-over-vector-db-for-mvp.md
│       ├── ADR-006-sha-bound-human-approval-and-github-app-governance.md
│       └── ADR-007-multi-provider-llm-abstraction.md
└── tests/
    ├── unit/                       # Fast package-level tests
    ├── integration/                # Postgres, Redis, Docker sandbox, Jira/GitHub mock server tests
    ├── e2e/                        # Playwright dashboard + full webhook-to-PR lifecycle tests
    ├── evals/                      # Golden Jira tickets, classification/planning/patch benchmark suites
    ├── security/                   # Prompt-injection corpus, command-escape tests, secret-leak tests, SHA-spoof tests
    └── fixtures/                   # Sample target TS repos, Jira webhook payloads, GitHub PR review payloads
```

---

## Documentation Index

### Product, Vision & Scope
- [PROJECT-VISION.md](./docs/PROJECT-VISION.md) — Mission, design philosophy, supervised autonomy model, and non-goals.
- [PROJECT-REQUIREMENTS.md](./docs/PROJECT-REQUIREMENTS.md) — Functional (`FR-*`) and non-functional (`NFR-*`) specification.
- [MVP-SCOPE.md](./docs/MVP-SCOPE.md) — Single-project/single-repo MVP boundaries, supported ticket classes, and backlog priority.
- [DEFINITION-OF-DONE.md](./docs/DEFINITION-OF-DONE.md) — Ticket-level, phase-level, and release-level completion criteria.
- [REQUIREMENT-TRACEABILITY.md](./docs/REQUIREMENT-TRACEABILITY.md) — End-to-end mapping from requirement → architecture component → workflow state → quality gate → test suite.

### Architecture, Stack & Data
- [SYSTEM-ARCHITECTURE.md](./docs/SYSTEM-ARCHITECTURE.md) — Control plane vs. execution plane, Mermaid diagrams, data flows, and component boundaries.
- [TECHNOLOGY-STACK.md](./docs/TECHNOLOGY-STACK.md) — Technology choices, versions, communication patterns, and an **AI Application Engineering Concept Guide** for React/TypeScript developers.
- [DATABASE-DESIGN.md](./docs/DATABASE-DESIGN.md) — Complete PostgreSQL/Prisma entity design, ER diagram, dual-state separation (LangGraph checkpoints vs. business/audit tables).
- [API-DESIGN.md](./docs/API-DESIGN.md) — NestJS REST endpoints, SSE live streams, webhook verification contracts, and idempotency rules.
- [Architecture Decision Records (ADRs)](./docs/adr/README.md) — Formal decisions and trade-off analyses (`ADR-001` through `ADR-007`).

### Agents, Workflow & Governance
- [MULTI-AGENT-ARCHITECTURE.md](./docs/MULTI-AGENT-ARCHITECTURE.md) — Orchestrator + 10 specialized role agents, Agents vs. Skills vs. MCP servers, deterministic-first rules.
- [COMPLETE-AI-DLC-WORKFLOW.md](./docs/COMPLETE-AI-DLC-WORKFLOW.md) — Step-by-step lifecycle from Jira assignment to post-merge verification and documentation.
- [WORKFLOW-STATE-CONTRACT.md](./docs/WORKFLOW-STATE-CONTRACT.md) — Formal state machine (`RECEIVED` → `COMPLETED` + `FAILED`/`CANCELLED`), entry/exit invariants, and policy-validated transitions.
- [AGENT-PERMISSION-MATRIX.md](./docs/AGENT-PERMISSION-MATRIX.md) — Per-agent tool, filesystem, GitHub, Jira, and LLM capability boundaries.
- [HUMAN-APPROVAL-POLICY.md](./docs/HUMAN-APPROVAL-POLICY.md) — Commit-SHA binding, approval invalidation rules, protected branches, and dual GitHub + Dashboard verification.

### Security, Quality & Operations
- [SECURITY-ARCHITECTURE.md](./docs/SECURITY-ARCHITECTURE.md) — Threat model (STRIDE + LLM Top 10), untrusted-content isolation, prompt-injection defenses, GitHub App permissions, secret handling.
- [SANDBOX-EXECUTION-POLICY.md](./docs/SANDBOX-EXECUTION-POLICY.md) — Ephemeral non-root Docker limits, network egress policy, command allowlists, and production microVM (`gVisor`/Firecracker) path.
- [TESTING-STRATEGY.md](./docs/TESTING-STRATEGY.md) — Unit, integration, E2E, contract tests, and coverage policy (overall vs. changed-code coverage).
- [AI-EVALUATION-STRATEGY.md](./docs/AI-EVALUATION-STRATEGY.md) — Offline golden datasets, classification accuracy, plan rubric scoring, patch success rate, and prompt regression gates.
- [OBSERVABILITY-AND-LOGGING.md](./docs/OBSERVABILITY-AND-LOGGING.md) — OpenTelemetry traces, Langfuse prompt/token/cost tracking, structured redacted logs, and alerting metrics.
- [ERROR-HANDLING-AND-RECOVERY.md](./docs/ERROR-HANDLING-AND-RECOVERY.md) — Retry taxonomy, circuit breakers, LangGraph checkpoint resume, orphaned container cleanup, and partial-failure rollback.
- [DEPLOYMENT-STRATEGY.md](./docs/DEPLOYMENT-STRATEGY.md) — Local Docker Compose workflow and cloud migration path (managed Postgres/Redis, isolated runner pool).
- [IMPLEMENTATION-ROADMAP.md](./docs/IMPLEMENTATION-ROADMAP.md) — 10-phase engineering roadmap with Jira-ready work items, dependencies, acceptance criteria, and test cases.

---

## Local Setup, Running & Testing (Phase 1)

### Prerequisites
- **Node.js `>= 22 LTS`**
- **`pnpm 10+`** (install globally via `npm install -g pnpm@10` or run via `npx --yes pnpm@10 ...`)
- **Docker** (Docker Desktop, OrbStack, or Docker Engine with Compose v2 — required for local PostgreSQL, Redis, and OpenTelemetry Collector)

### 1. Clone & Configure Environment
```bash
git clone git@github.com:prabhanjansp/ai-dlc-agent.git
cd ai-dlc-agent
cp .env.example .env
```
Edit `.env` to add your LLM provider key(s) (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, and/or `GEMINI_API_KEY`) when ready for live model calls. All Phase 1 automated tests run offline with deterministic mocks and require **zero** external API keys.

### 2. Install Dependencies & Generate Prisma Client
```bash
pnpm install
pnpm db:generate
```
*(If `pnpm` is not installed globally yet, prefix commands with `npx --yes pnpm@10`, e.g. `npx --yes pnpm@10 install`.)*

### 3. Validate Environment Configuration
```bash
pnpm verify:env
```
`verify-env.ts` automatically loads `.env` from the repository root and validates all required variables against `@ai-dlc/shared`'s Zod schema (exiting non-zero with field-level diagnostics if required values are missing or malformed).

### 4. Build, Typecheck, Lint & Test Everything
```bash
# Build all workspace packages via Turborepo
pnpm build

# Run strict TypeScript typechecking across all packages
pnpm typecheck

# Run ESLint across all packages and scripts
pnpm lint

# Run all Vitest unit & contract tests
pnpm test

# Run tests with V8 line/branch/function coverage report
pnpm test:coverage
```

### 5. Optional: Start Local Backing Services (PostgreSQL, Redis, OTel Collector)
```bash
# Start Postgres 16, Redis 7.4, and OpenTelemetry Collector
docker compose -f infrastructure/docker/docker-compose.yml up -d postgres redis otel-collector

# Verify containers are healthy
docker compose -f infrastructure/docker/docker-compose.yml ps

# Apply Prisma schema migrations + custom partial unique index & immutable audit triggers
pnpm db:migrate
```
To stop backing services:
```bash
docker compose -f infrastructure/docker/docker-compose.yml down
```

### What Is Runnable & Tested in Phase 1
| Package / Script | What It Covers | Test Suite |
| :--- | :--- | :--- |
| `@ai-dlc/shared` | 22 workflow state enums, 11 agent roles, Zod v4 contracts, typed error hierarchy, 15+ pattern `RedactionEngine`, redacted Pino logger | `packages/shared/test/contracts.spec.ts`, `packages/shared/test/redaction.spec.ts` |
| `@ai-dlc/database` | Prisma v7 native TS schema (16 models), SHA-256 audit hash chaining, ACID transactional state transitions & automatic stale-approval invalidation on new PR SHA | `packages/database/test/execution-transition.repository.spec.ts` |
| `@ai-dlc/policy-engine` | 22×22 workflow transition contract, role-by-tool permission matrix, protected paths (`.github/**`, `CODEOWNERS`, `.env*`), sandbox command allowlist, changed-code diff coverage, 6 SHA-bound merge gate invariants | `packages/policy-engine/test/policy-engine.spec.ts` |
| `@ai-dlc/ai-core` | OpenAI, Anthropic, and Google Gemini structured-output adapters, cross-provider `CODE_REVIEW` critic routing, `429`/`5xx` retries, bounded Zod schema-repair retries, token/USD budget ceilings, nonced `<untrusted_content>` prompt-injection fencing, OpenTelemetry + Langfuse v6 tracing | `packages/ai-core/test/ai-core.spec.ts` |
| `infrastructure/scripts/verify-env.ts` | Boot-time environment validation CLI | `pnpm verify:env` |

---

## Project Status

- **Phase 0 (Architecture & Documentation):** Completed & merged (`PR #1`).
- **Phase 1 (Foundation — `AIDLC-101` – `AIDLC-105`):** Completed & merged (`PR #2`).
- **Next Phase:** Phase 2 — Jira Integration (`packages/integrations`, `packages/skills`, `packages/mcp`, and `apps/api` signed webhook ingress).
