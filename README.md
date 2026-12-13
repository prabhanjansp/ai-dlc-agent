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
- [APPLICATION-FLOW-DIAGRAM.md](./docs/APPLICATION-FLOW-DIAGRAM.md) — Detailed end-to-end flowchart, HTTP/Queue/MCP/Sandbox sequence diagrams, 22-state machine, and stage-to-code mapping (plus [static SVG](./docs/client-architecture-diagram.svg) and [interactive client presentation diagram](./docs/client-architecture-diagram.html)).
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

## Local Setup, Running & Testing

### Prerequisites
- **Node.js `>= 22 LTS`**
- **`pnpm 10+`** (install globally via `npm install -g pnpm@10` or run via `npx --yes pnpm@10 ...`)
- **Docker** (Docker Desktop, OrbStack, or Docker Engine with Compose v2) — only needed for local PostgreSQL/Redis/OTel and for building sandbox/production images. The automated test suite does **not** need Docker.

### 1. Clone & Configure Environment
```bash
git clone git@github.com:prabhanjansp/ai-dlc-agent.git
cd ai-dlc-agent
cp .env.example .env
```
Put real keys **only** in the gitignored `.env` (never in `.env.example`). Supported LLM providers: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`. Jira (`JIRA_*`) and GitHub App (`GITHUB_APP_*`) credentials are only needed for live integration runs. The automated tests run offline with deterministic mocks and need **zero** external keys.

### 2. Install Dependencies & Generate Prisma Client
```bash
pnpm install
pnpm db:generate
```
*(If `pnpm` is not installed globally, prefix commands with `npx --yes pnpm@10`.)*

### 3. Validate Environment Configuration
```bash
pnpm verify:env
```

### 4. Build, Typecheck, Lint & Test
```bash
pnpm build           # Turborepo build of all 14 workspaces
pnpm typecheck       # strict TypeScript across all packages
pnpm lint            # ESLint over packages, apps, tests/ and scripts
pnpm test            # all Vitest unit, integration, E2E, eval and security suites
pnpm test:coverage   # same, with V8 line/branch/function coverage

pnpm test:evals      # offline AI evaluation suite only (tests/evals)
pnpm test:security   # prompt-injection & governance regression suite only (tests/security)
```

### 5. Run the API and Operator Dashboard
```bash
# Terminal 1 — NestJS API on http://localhost:4000 (health: /api/v1/health/live)
pnpm --filter @ai-dlc/api build && pnpm --filter @ai-dlc/api start

# Terminal 2 — React + MUI dashboard on http://localhost:5173
pnpm --filter @ai-dlc/dashboard dev
```

### 6. Optional: Backing Services and Worker
```bash
docker compose -f infrastructure/docker/docker-compose.yml up -d postgres redis otel-collector
pnpm db:migrate
pnpm --filter @ai-dlc/worker build && pnpm --filter @ai-dlc/worker start   # needs Redis (REDIS_URL)
docker compose -f infrastructure/docker/docker-compose.yml down             # stop services
```

### 7. Optional: Production Images and Sandbox Isolation
```bash
docker build -f infrastructure/docker/Dockerfile.api       -t ai-dlc-api .
docker build -f infrastructure/docker/Dockerfile.worker    -t ai-dlc-worker .
docker build -f infrastructure/docker/Dockerfile.dashboard -t ai-dlc-dashboard .
docker build -f infrastructure/docker/sandbox/Dockerfile.sandbox -t ai-dlc-sandbox .
```
All images run as non-root UID `10001` (the dashboard uses `nginx-unprivileged` on port `8080`). On Linux hosts with [gVisor](https://gvisor.dev) installed, use `GVisorSandboxDriver` instead of `DockerSandboxDriver` to run sandboxes under the `runsc` user-space kernel; call `isRuntimeAvailable()` at startup and fail closed if it returns `false`.

### What Is Implemented and Tested
| Phase | Area | Key Modules | Tests |
| :--- | :--- | :--- | :--- |
| 1 | Foundation | `@ai-dlc/shared`, `@ai-dlc/database`, `@ai-dlc/policy-engine`, `@ai-dlc/ai-core` | `packages/{shared,database,policy-engine,ai-core}/test` |
| 2 | Jira integration | `JiraClient`, `jira-mcp.server.ts`, signed `POST /api/v1/webhooks/jira` | `jira.client.spec.ts`, `jira-mcp.server.spec.ts`, `jira-webhook.spec.ts` |
| 3 | Requirement analysis | `JiraAgent`, `RequirementAnalysisAgent`, clarification loop, Groq adapter, dashboard | `requirement-analysis.agent.spec.ts`, `executions.spec.ts` |
| 4 | Orchestration & repo intelligence | `repo-intel.skill.ts` (ripgrep + ts-morph), `ArchitectureAgent`, LangGraph `StateGraph`, BullMQ worker | `repo-intel.skill.spec.ts`, `architecture.agent.spec.ts`, `orchestrator.graph.spec.ts` |
| 5 | GitHub & development | `DockerSandboxDriver`, `HostGitBridge`, `GitHubAppClient`, `DevelopmentAgent` | `execution-engine.spec.ts`, `github-app.client.spec.ts`, `development.agent.spec.ts` |
| 6 | Testing & quality | `QualityGateRunner`, diff coverage, `TestingAgent`, bounded repair loop | `quality-engine.spec.ts`, `repair-loop.spec.ts` |
| 7 | Security & review | Secret scanner, Semgrep SARIF parsing, audit delta, cross-provider `CodeReviewAgent` | `security-scanner.spec.ts`, `code-review.agent.spec.ts` |
| 8 | PR & human approval | PR evidence renderer, `PullRequestAgent`, signed `POST /api/v1/webhooks/github` | `pull-request.agent.spec.ts`, `github-webhook.spec.ts` |
| 9 | Merge & closure | SHA-locked merge, post-merge verify, `DocumentationAgent`, Jira closure | `documentation-and-merge.spec.ts`, `supervised-lifecycle.e2e.spec.ts` |
| 10 | Production hardening | `GVisorSandboxDriver`, maintenance watchdogs, production Dockerfiles, eval & security suites | `gvisor-sandbox.spec.ts`, `maintenance-watchdogs.spec.ts`, `tests/evals`, `tests/security` |

### Known Limitations (Read Before Production Use)
- **Tested with mocks, not live end-to-end.** Every module has offline tests, but no run has yet gone end-to-end against a real Jira project, a real GitHub App installation, and real LLM providers. Do a supervised pilot on a throwaway repository first.
- **Worker processors are still stubs.** The BullMQ intake/execution/maintenance workers acknowledge jobs but do not yet run the LangGraph pipeline or watchdogs. The watchdog *logic* (`apps/worker/src/schedulers/maintenance-watchdogs.ts`) is implemented and tested, but it is not yet scheduled as repeatable jobs or wired to Docker/Prisma/GitHub adapters.
- **In-memory stores by default.** Tests and the local API use `InMemoryGovernanceStore` and an in-memory checkpointer; durable PostgreSQL persistence needs `pnpm db:migrate` plus wiring the Prisma-backed store.
- **Offline evals check guardrails, not model quality.** `tests/evals` replays recorded model outputs to prove the scoring harness and deterministic guards work. Measuring real model accuracy requires an opt-in live eval run (see `docs/AI-EVALUATION-STRATEGY.md`).
- **gVisor is Linux-only** and has not been exercised against a real `runsc` runtime in CI. Production Dockerfiles have not been built in CI yet.

---

## Project Status

All ten roadmap phases have been implemented and merged (`PR #1` – `PR #11`), subject to the limitations above. Recommended next steps:
1. Wire the worker processors to the orchestrator graph and schedule the maintenance watchdogs as BullMQ repeatable jobs.
2. Replace in-memory stores with the Prisma-backed governance store and a PostgreSQL LangGraph checkpointer.
3. Run a supervised pilot against a sandbox Jira project and test repository, with a live-model eval baseline.
4. Add CI (GitHub Actions) that runs build/typecheck/lint/test and builds the production images.
