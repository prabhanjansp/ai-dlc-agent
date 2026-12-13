# System Architecture

## 1. Architectural Overview

The AI-DLC Supervised Development Agent separates **Control & Governance** from **Untrusted Code Execution** across four logical planes:

1. **Ingress & Operator Plane (`apps/dashboard`, `apps/api`):** Authenticates human operators, verifies inbound Jira and GitHub App webhooks, serves live Server-Sent Events (SSE) execution streams, enforces RBAC, and hosts policy and approval endpoints.
2. **Orchestration & AI Plane (`apps/worker`, `packages/orchestrator`, `packages/agents`, `packages/ai-core`, `packages/policy-engine`):** Dequeues BullMQ jobs, drives the durable LangGraph.js state machine, validates every state transition and tool request against the Policy Engine, routes LLM requests (OpenAI / Anthropic / Google Gemini), and coordinates specialized role agents.
3. **Tool & Execution Plane (`packages/mcp`, `packages/skills`, `packages/execution-engine`, `packages/quality-engine`):** Exposes deterministic tools via standardized MCP servers and typed skills, executing repository builds, AST analysis, code modifications, tests, and SAST scans inside **ephemeral, non-root, resource-capped Docker containers**.
4. **Persistence & Observability Plane (`packages/database`, PostgreSQL, Redis, OpenTelemetry, Langfuse):** Separates LangGraph graph-resumption checkpoints from normalized business/audit records in PostgreSQL, uses Redis for BullMQ work distribution, and emits distributed traces and LLM telemetry to OpenTelemetry and Langfuse.

---

## 2. High-Level System Architecture Diagram

```mermaid
flowchart TB
    subgraph External["External Systems & Actors"]
        Human["Human Engineer / Reviewer"]
        Jira["Jira Cloud / Server"]
        GitHub["GitHub (GitHub App + Actions CI)"]
        LLMs["LLM APIs (OpenAI / Anthropic / Gemini)"]
    end

    subgraph Ingress["Ingress & Operator Plane"]
        Dashboard["apps/dashboard (React + Vite + MUI)"]
        API["apps/api (NestJS REST + SSE + Webhooks)"]
    end

    subgraph QueueAndState["Persistence & Messaging Plane"]
        Redis[("Redis (BullMQ Queues & Locks)")]
        PG[("PostgreSQL (Prisma Business/Audit + LangGraph Checkpoints)")]
    end

    subgraph Orchestration["Orchestration & Governance Plane (apps/worker)"]
        Worker["BullMQ Job Consumers"]
        Orchestrator["packages/orchestrator (LangGraph StateGraph)"]
        Policy["packages/policy-engine (Transitions, SHA Binding, Permissions)"]
        Agents["packages/agents (10 Specialized Role Agents)"]
        AICore["packages/ai-core (Provider Router, Zod Schemas, Budgets)"]
    end

    subgraph Tooling["Tool & Isolated Execution Plane"]
        MCP["packages/mcp & packages/skills (Jira, GitHub, Repo, FS, Test)"]
        QualEngine["packages/quality-engine (ESLint, tsc, Coverage, Semgrep, Audit)"]
        ExecEngine["packages/execution-engine (Docker Lifecycle & Allowlist)"]
        Sandbox["Ephemeral Non-Root Docker Container (Target Repo Clone)"]
    end

    subgraph Observability["Observability Plane"]
        OTel["OpenTelemetry Collector"]
        Langfuse["Langfuse (Prompt, Trace & Cost Analytics)"]
    end

    Human -->|"Monitor, Configure Policies, Audit"| Dashboard
    Human -->|"Clarify Requirements"| Jira
    Human -->|"Review & Approve PR (SHA-bound)"| GitHub
    Dashboard <-->|"REST + SSE"| API
    Jira -->|"Signed Webhooks"| API
    GitHub -->|"Signed App Webhooks"| API

    API -->|"Enqueue Idempotent Jobs"| Redis
    API <-->|"Read/Write State & Audit"| PG
    Redis -->|"Dequeue"| Worker
    Worker --> Orchestrator
    Orchestrator <-->|"Validate Every Transition & Action"| Policy
    Orchestrator <-->|"Persist Checkpoints & Events"| PG
    Orchestrator --> Agents
    Agents --> AICore
    AICore <-->|"Structured Tool/JSON Calls"| LLMs

    Agents -->|"Invoke Policy-Checked Tools"| MCP
    MCP <-->|"REST v3"| Jira
    MCP <-->|"App Installation Token"| GitHub
    MCP --> QualEngine
    MCP --> ExecEngine
    QualEngine --> ExecEngine
    ExecEngine -->|"Spawn / Exec (No Socket, Non-Root, Resource Caps)"| Sandbox

    API -.->|"Spans & Metrics"| OTel
    Orchestrator -.->|"Spans"| OTel
    AICore -.->|"Generations, Prompts, Costs"| Langfuse
```

---

## 3. Component Responsibilities & Boundaries

| Workspace | Responsibility | Allowed Dependencies | Forbidden Responsibilities |
| :--- | :--- | :--- | :--- |
| `apps/dashboard` | Operator UI, live execution timeline, diff/evidence viewer, policy editor, audit explorer | `@ai-dlc/shared` | Direct DB access, holding LLM/GitHub/Jira secrets |
| `apps/api` | HTTP ingress, HMAC webhook verification, SSE streaming, operator auth/RBAC, BullMQ enqueueing | `shared`, `database`, `policy-engine`, `integrations` | Running long-lived LLM workflows or spawning Docker containers synchronously in HTTP request threads |
| `apps/worker` | Long-running background job execution, scheduled watchdogs, container garbage collection | `orchestrator`, `execution-engine`, `database`, `shared` | Serving public HTTP traffic |
| `packages/orchestrator` | LangGraph `StateGraph` definition, node routing, checkpoint persistence, interrupt/resume lifecycle | `agents`, `policy-engine`, `database`, `ai-core`, `shared` | Direct raw shell commands or bypassing `policy-engine` |
| `packages/agents` | Role-specific prompts, context builders, output Zod schemas, bounded tool selection | `ai-core`, `skills`, `mcp`, `policy-engine`, `shared` | Calling `git merge` directly without orchestrator + policy-engine SHA token |
| `packages/skills` | Deterministic & hybrid reusable operations (ADF parsing, AST graph build, patch apply, PR template render) | `execution-engine`, `quality-engine`, `integrations`, `shared` | Mutating workflow state tables directly |
| `packages/mcp` | Standard MCP server wrappers around Jira, GitHub, Repository Intelligence, Sandbox FS, and Test Runner | `integrations`, `execution-engine`, `quality-engine`, `shared` | Bypassing command/path allowlists |
| `packages/execution-engine` | Docker container creation, volume/bind management, allowlisted command runner, resource limits, cleanup | `policy-engine`, `shared` | Injecting control-plane secrets (DB URL, LLM keys, GitHub App private key) into sandbox containers |
| `packages/quality-engine` | Running and parsing `eslint`, `tsc`, `vitest`/`jest`, `playwright`, `lcov` diff coverage, `semgrep`, `pnpm audit` | `execution-engine`, `policy-engine`, `shared` | Auto-waiving failed security or coverage checks |
| `packages/policy-engine` | Pure, deterministic evaluation of state transitions, tool permissions, path guards, coverage rules, and SHA-bound approvals | `shared` | Making network calls or non-deterministic LLM calls |
| `packages/ai-core` | Unified `LLMProvider` interface (OpenAI, Anthropic, Gemini), retries, structured JSON/Zod parsing, token budgets, Langfuse instrumentation | `shared` | Domain-specific GitHub or Jira business logic |
| `packages/database` | Prisma client, migrations, transactional event/audit writers, concurrency locks | `shared` | Business orchestration logic |

---

## 4. Inter-Component Communication Patterns

1. **External → Control Plane (Webhooks):**
   - Jira and GitHub send HTTPS `POST` webhooks to `apps/api`.
   - `apps/api` verifies cryptographic signatures (`X-Hub-Signature-256` for GitHub, webhook secret/JWT for Jira), writes an idempotent record to `webhook_deliveries` (keyed by provider delivery ID), enqueues a BullMQ job, and immediately returns `202 Accepted` within `< 250ms`.
2. **Control Plane → Worker Plane (BullMQ over Redis):**
   - Decouples bursty webhook traffic from multi-minute sandbox builds and LLM workflows.
   - Three dedicated queues with isolated concurrency limits:
     - `ai-dlc.intake` (fast ticket intake & webhook routing)
     - `ai-dlc.execution` (heavy LangGraph + Docker sandbox runs; concurrency capped to host CPU/RAM capacity)
     - `ai-dlc.maintenance` (sandbox reaper, stale lock watchdog, missed-webhook poller)
3. **Worker Plane → Operator UI (PostgreSQL + Redis Pub/Sub → NestJS SSE):**
   - Every state transition and node progress event writes transactionally to PostgreSQL (`workflow_events`) and publishes a lightweight notification on Redis Pub/Sub so `apps/api` streams instant updates to `apps/dashboard` via Server-Sent Events (`/api/v1/executions/:id/stream`).
4. **Agent → Tool Boundary (MCP + Typed Skills):**
   - Agents never execute `child_process.exec` or raw `fetch`. Every action passes through a typed tool contract validated by `packages/policy-engine` (checking `agentRole`, `currentWorkflowState`, `toolName`, and arguments such as file paths or binary names) before reaching `packages/mcp` / `packages/skills`.
5. **Host Worker → Sandbox Container:**
   - Communicates strictly via the Docker Engine API (`dockerode`) from `packages/execution-engine` on the host worker.
   - **Crucial Security Invariant:** The sandbox container itself **never** receives `/var/run/docker.sock`, LLM API keys, Jira tokens, or the GitHub App private key. Git fetch/push operations use short-lived, single-repo installation credentials handled at the host `execution-engine` boundary and scrubbed immediately after fetch/push, so untrusted `npm test` scripts inside the container run with **zero credentials and disabled outbound network**.

---

## 5. Why Repository Intelligence Avoids a Vector DB in MVP

In codebases under ~250k–500k LOC, code retrieval fails far more often from **broken symbol relationships** (missing an imported interface, NestJS DI provider, or Prisma relation) than from vocabulary mismatch. By combining:
1. Workspace manifest inspection (`package.json`, `tsconfig.json`),
2. Fast exact/regex search (`ripgrep`),
3. Git co-change history (`git log --stat`), and
4. Exact TypeScript AST symbol & call-graph traversal (`ts-morph`),

we obtain **100% deterministic, zero-index-lag, exact line-accurate context** without running or syncing a vector database (Qdrant/pgvector). An optional `CodeIndexProvider` interface is defined so hybrid semantic search can be plugged in post-MVP if enterprise monorepo scale demands it (see [ADR-005](./adr/ADR-005-ast-and-ripgrep-over-vector-db-for-mvp.md)).
