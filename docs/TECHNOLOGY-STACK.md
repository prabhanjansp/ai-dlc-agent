# Technology Stack & AI Engineering Concept Guide

This document explains **what** technologies compose the AI-DLC platform, **why** each was chosen, **how** they fit together, and—specifically for a full-stack React/TypeScript engineer expanding into AI Application Engineering—**the core mental models** required to build, debug, and maintain every layer (with zero ML/deep-learning training prerequisites).

---

## 1. Complete Technology Stack Matrix

| Layer | Technology | Target Version Baseline | Problem Solved & Selection Rationale |
| :--- | :--- | :--- | :--- |
| **Language** | TypeScript (`strict: true`) | `5.7+` | End-to-end compile-time safety across React UI, NestJS API, LangGraph state, MCP schemas, and AST tooling. |
| **Monorepo** | `pnpm` Workspaces + Turborepo | `pnpm 9.x` / `turbo 2.x` | Strict content-addressable dependency isolation (no phantom hoisting) + cached incremental task pipelines (`build`, `lint`, `test`, `typecheck`). |
| **Frontend** | React + Vite + MUI (Material UI) + TanStack Query | `React 19` / `Vite 6` / `MUI 6` | Fast SPA operator console with accessible enterprise data tables, timelines, diff views, drawers, and real-time SSE synchronization. |
| **Backend API** | Node.js LTS + NestJS | `Node 22 LTS` / `NestJS 11` | Modular DI architecture, Guards (Auth/RBAC), Interceptors (Audit/OTel), Pipes (Zod validation), and native SSE support. |
| **Job Queue** | Redis + BullMQ | `Redis 7.4` / `BullMQ 5.x` | Durable background job queues, concurrency throttling for heavy Docker/LLM tasks, exponential backoff retries, and repeatable cron watchdogs. |
| **Database & ORM** | PostgreSQL + Prisma | `Postgres 16` / `Prisma 6.x` | ACID transactions for state transitions and audit trails, JSONB for structured tool artifacts, advisory locks, and type-safe Prisma queries. |
| **AI Orchestration** | LangGraph.js (`@langchain/langgraph`) | `0.2+` | Stateful cyclic graph orchestration with first-class **Postgres checkpointing** and **human-in-the-loop interrupts** (`BLOCKED_CLARIFICATION`, `AWAITING_HUMAN_REVIEW`). |
| **LLM Abstraction** | Official Provider SDKs (`openai`, `@anthropic-ai/sdk`, `@google/genai`) wrapped in `packages/ai-core` + `zod` | Current stable SDKs | Direct, low-overhead access to native structured outputs, tool calling, token usage headers, and provider fallback without vendor lock-in. |
| **Tool Protocol** | Model Context Protocol (`@modelcontextprotocol/sdk`) | `1.x` | Standardized JSON-RPC contract separating *how tools are exposed* (Jira, GitHub, Repo Intel, Test Runner) from *which agent invokes them*. |
| **Repo AST Analysis** | `ts-morph` + `ripgrep` + `simple-git` | `ts-morph 24+` | Deterministic TypeScript AST traversal (imports, exports, interfaces, decorators) + millisecond lexical search without vector-DB operational overhead. |
| **Execution Sandbox** | Docker Engine (`dockerode`) + hardened custom image | Docker Engine `27+` | Ephemeral, non-root, resource-limited isolated filesystem and process environment for untrusted repo builds and tests. |
| **Testing** | Vitest + Playwright | `Vitest 3.x` / `Playwright 1.50+` | Fast TypeScript-native unit/integration runner (compatible with Jest assertions) + real headless browser E2E testing. |
| **Quality & Security** | ESLint 9 + Semgrep + `pnpm audit` + custom `lcov` diff parser | `ESLint 9` / `Semgrep 1.x` | Static code quality, multi-rule SAST vulnerability detection, dependency CVE checks, and line-level changed-code coverage calculation. |
| **Observability** | OpenTelemetry SDK + Langfuse + Pino | `OTel 1.x` / `Langfuse 3.x` | Distributed microservice/worker trace propagation (`trace_id`), prompt/version registry, per-call token/cost accounting, and redacted structured JSON logs. |

*(Note: Exact latest stable minor/patch versions are verified against npm and official docs immediately before Phase 1 initialization per Working Rule 4.)*

---

## 2. AI Application Engineering Concept Guide (For React/TypeScript Engineers)

If you already know React, TypeScript, REST APIs, and relational databases, you already possess **80% of the engineering foundation** needed for production AI systems. AI Application Engineering is **distributed systems + state machines + untrusted I/O validation around a probabilistic function call**.

### Concept 1: LLMs as Typed Probabilistic Functions (Structured Outputs)
- **React/TS Analogy:** Think of calling an LLM like calling an external third-party HTTP API whose payload must be validated with `Zod` before entering your Redux/React state.
- **How it works here:** Never ask an LLM for free-form prose and parse it with fragile regexes. Instead, pass a **Zod schema** (converted to JSON Schema) using native **Structured Outputs**. For example, the Requirement Analysis Agent returns:
  ```ts
  const ClassificationSchema = z.object({
    ticketType: z.enum(['TASK', 'BUG', 'FEATURE', 'CHORE', 'UNSUPPORTED']),
    confidence: z.number().min(0).max(1),
    isComplete: z.boolean(),
    missingInformation: z.array(z.string()),
    extractedAcceptanceCriteria: z.array(z.object({ id: z.string(), statement: z.string() })),
  });
  ```
- **What to watch out for:** Schema compliance guarantees *syntactic shape*, not *semantic truth*. An LLM can return valid JSON claiming a file exists when it does not—which is why deterministic verification follows every LLM output.

### Concept 2: Tool Calling (Function Calling) vs. Execution
- **Common Misconception:** "The LLM executes tools."
- **Actual Mechanics:** An LLM **never executes anything**. Tool calling is a two-step message loop:
  1. Your code sends the prompt + a list of tool JSON declarations (e.g., `readFile(path: string)`).
  2. The LLM replies with a structured data object: `{ toolCall: "readFile", args: { path: "src/app.module.ts" } }`.
  3. **Your TypeScript code** intercepts that request, passes it through `packages/policy-engine` (is this agent allowed to read this path in this state?), executes the function deterministically, and appends the result back to the conversation context.

### Concept 3: Model Context Protocol (MCP)
- **React/TS Analogy:** Just as **LSP (Language Server Protocol)** standardized how VS Code talks to TypeScript, Python, or Rust analyzers without N×M custom plugins, **MCP** standardizes how AI runtimes discover and invoke tools and context resources over JSON-RPC (stdio or HTTP/SSE).
- **How we use it:** Wrapping Jira, GitHub, Repository Intelligence, and Sandbox Test Runner capabilities as MCP servers inside `packages/mcp` means:
  - Every tool has a self-describing JSON Schema contract.
  - Tools can be unit-tested independently of any LLM.
  - The same MCP server can be reused across our LangGraph worker or local developer debugging tools.

### Concept 4: Why LangGraph.js Instead of a `while` Loop or Linear Chain?
- **React/TS Analogy:** Think of **XState** or a **Redux reducer backed by Postgres**.
- A naive `await classify(); await plan(); await code(); await merge();` script fails in production because:
  1. **Cycles are mandatory:** If `TESTING` fails, execution must loop back to `DEVELOPING` (up to 3 times) with compiler/test error output. If a human requests PR changes, execution loops back from `AWAITING_HUMAN_REVIEW` to `CHANGES_REQUESTED` → `DEVELOPING`.
  2. **Multi-hour/multi-day human pauses:** Waiting for a human to answer a Jira question or review a GitHub PR can take 2 days. You cannot keep a Node.js promise hanging in RAM for 48 hours!
- **Checkpoints & Interrupts:** LangGraph serializes the typed graph state to PostgreSQL after every node (**Checkpointing**). When reaching `BLOCKED_CLARIFICATION` or `AWAITING_HUMAN_REVIEW`, LangGraph triggers an **Interrupt**—cleanly releasing the worker thread and zeroing memory/compute usage. When the GitHub review webhook arrives 2 days later, BullMQ wakes a worker, reloads the exact checkpoint by `thread_id` (`executionId`), injects the human event, and resumes from the exact paused edge.

### Concept 5: Agents vs. Skills vs. Orchestrator
- **Orchestrator (LangGraph):** The deterministic traffic controller. Owns the state machine, retries, checkpoints, and routing rules.
- **Agent (Role):** A scoped persona with a dedicated system prompt, context window budget, output schema, and least-privilege tool allowlist (e.g., *Security & QA Agent* vs. *Development Agent*). Keeping roles separate prevents context bloat and stops a single prompt from "grading its own homework."
- **Skill (Capability):** A reusable, testable TypeScript module (often 100% deterministic, e.g., `computeChangedLineCoverage(lcov, gitDiff)` or `extractTsSymbolGraph(entryFiles)`) that one or more agents invoke.

### Concept 6: Context Engineering & Token Management
- **Why dumping the whole repo fails:** Even with 200k–1M token context windows, stuffing 300 irrelevant files into a prompt degrades reasoning accuracy ("lost in the middle"), spikes latency, and wastes dollars.
- **How `packages/ai-core` manages context:**
  - Build a **Repo Map** first (directory tree + exported symbol signatures) using `ts-morph`.
  - Let the agent fetch full file contents *only* for target files and direct AST neighbors.
  - Truncate noisy command logs (e.g., keep failing test stack traces and summary lines, drop 5,000 passing lines).
  - Track input/output tokens per node against a hard `ExecutionBudget`.

### Concept 7: AI Evaluation ("Unit Testing for Probabilistic Components")
- **Deterministic code** passes/fails `expect(fn(x)).toEqual(y)` 100% of the time.
- **LLM steps** require **Evals** (`tests/evals`): a versioned dataset of real/realistic Jira tickets + fixture repos ("Golden Cases") scored on:
  1. **Deterministic assertions:** Did the generated patch compile (`tsc`), pass tests, and modify expected modules?
  2. **Classification metrics:** Did ambiguous tickets trigger `BLOCKED_CLARIFICATION`?
  3. **Rubric scoring:** Does the generated plan cover every acceptance criterion?
- Any prompt or model change runs against the eval suite before promotion—preventing silent regressions.
