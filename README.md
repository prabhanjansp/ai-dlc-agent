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

## Project Status

**Current Phase:** Phase 0 — Architecture & Documentation Baseline (Awaiting Review).  
Per engineering governance rules, **application code generation begins in Phase 1 only after architectural review and confirmation of open decisions.**
