# Multi-Agent Architecture

## 1. Architectural Distinction: Orchestrator vs. Agents vs. Skills vs. MCP Servers

A common mistake in AI engineering is turning every helper function into an "LLM Agent." Our architecture enforces a strict four-tier separation so LLM calls are only used where reasoning is required:

| Tier | Package | Nature | Responsibility | Examples |
| :--- | :--- | :--- | :--- | :--- |
| **1. Central Orchestrator** | `packages/orchestrator` | **Deterministic StateGraph** (LangGraph.js) | Controls workflow state transitions, enforces repair/review loop counters, invokes Policy Engine guards, manages Postgres checkpoints and human interrupts. | Routing `QUALITY_CHECK` failure back to `DEVELOPING` if `repair_attempt_count < 3`, else `FAILED`. |
| **2. Specialized Role Agents** | `packages/agents` | **Scoped LLM Personas + Deterministic Drivers** | Own one bounded SDLC responsibility with a focused system prompt, strict Zod output schema, token budget, and role-restricted tool set. | `RequirementAnalysisAgent`, `ArchitectureAgent`, `DevelopmentAgent`, `CodeReviewAgent`. |
| **3. Reusable Skills** | `packages/skills` | **Deterministic or Hybrid TypeScript Capabilities** | Composable domain functions shared across agents; unit-tested like standard TypeScript libraries. Prefer 100% deterministic implementation whenever possible. | `parseJiraAdfToMarkdown()`, `buildTsMorphSymbolGraph()`, `computeLcovDiffCoverage()`, `renderPrEvidenceBody()`. |
| **4. MCP Tool Servers** | `packages/mcp` | **Standardized Tool & Resource Endpoints** | Expose external systems and sandboxed actions over `@modelcontextprotocol/sdk` schemas, wrapped by Policy Engine authorization checks. | `jira-mcp`, `github-mcp`, `repo-intel-mcp`, `sandbox-fs-mcp`, `test-runner-mcp`. |

---

## 2. Multi-Agent Interaction Diagram

```mermaid
flowchart LR
    Orch["Central Orchestrator\n(LangGraph StateGraph + Policy Guards)"]

    subgraph IntakeAndPlan["Intake, Analysis & Planning"]
        JiraAg["1. Jira Agent"]
        ReqAg["2. Requirement Analysis Agent"]
        RepoAg["3. Repository Analysis Agent"]
        ArchAg["4. Architecture & Planning Agent"]
    end

    subgraph BuildAndVerify["Implementation, Testing & Gates"]
        DevAg["5. Development Agent"]
        TestAg["6. Testing Agent"]
        SecAg["7. Security & QA Agent"]
        RevAg["8. Independent Code Review Agent"]
    end

    subgraph ReleaseAndDocs["Governance, PR & Closure"]
        PRAg["9. Pull Request Management Agent"]
        DocAg["10. Documentation Agent"]
    end

    subgraph SharedCapabilities["Deterministic Skills & MCP Servers"]
        JiraMCP["Jira MCP + ADF Skills"]
        RepoMCP["Repo Intel MCP (ripgrep + ts-morph + git)"]
        SandboxMCP["Sandbox FS & Test Runner MCP (Docker)"]
        QualSkills["Quality & SAST Skills (ESLint, tsc, Semgrep, lcov)"]
        GitHubMCP["GitHub App MCP (Branch, Draft PR, Checks, Merge)"]
    end

    Orch -->|"1. Fetch/Sync"| JiraAg
    Orch -->|"2. Classify & Validate"| ReqAg
    Orch -->|"3. Inspect Target Repo"| RepoAg
    Orch -->|"4. Produce Plan"| ArchAg
    Orch -->|"5. Branch & Code"| DevAg
    Orch -->|"6. Author & Run Tests"| TestAg
    Orch -->|"7. Lint, Coverage, SAST"| SecAg
    Orch -->|"8. Adversarial Diff Review"| RevAg
    Orch -->|"9. Draft PR & Post-Approval Merge"| PRAg
    Orch -->|"10. Release Notes & Jira Closure"| DocAg

    JiraAg --> JiraMCP
    ReqAg --> JiraMCP
    RepoAg --> RepoMCP
    ArchAg --> RepoMCP
    DevAg --> SandboxMCP
    DevAg --> RepoMCP
    TestAg --> SandboxMCP
    SecAg --> QualSkills
    RevAg --> RepoMCP
    PRAg --> GitHubMCP
    DocAg --> JiraMCP
    DocAg --> GitHubMCP
```

---

## 3. Specialized Agent Catalog

### Central Orchestrator (`OrchestratorGraph`)
- **Implementation:** Deterministic LangGraph `StateGraph` (zero free-form LLM calls for state routing).
- **Responsibilities:** Validates every transition via `PolicyEngine.validateTransition()`, persists `workflow_events` and `checkpoints`, enforces token/cost ceilings, triggers interrupts at `BLOCKED_CLARIFICATION` and `AWAITING_HUMAN_REVIEW`, and handles `CHANGES_REQUESTED` re-entry.

### 1. Jira Agent (`JiraAgent`)
- **Active States:** `RECEIVED`, `BLOCKED_CLARIFICATION` (outbound comment), `PR_CREATED` (link sync), `COMPLETED` (closure transition).
- **Deterministic vs. LLM:** **95% Deterministic.** Uses `jira-mcp` and `adf-to-markdown` skill to normalize title, description, custom AC/test/UAT fields, comments, and safe text attachments. Uses a lightweight LLM pass only when comment threads require conversational summarization.
- **Output Contract:** `JiraTicketSnapshot`.

### 2. Requirement Analysis Agent (`RequirementAnalysisAgent`)
- **Active States:** `CLASSIFYING`, `VALIDATING`.
- **Responsibilities:**
  1. Classifies ticket (`TASK`, `BUG`, `FEATURE`, `CHORE`, `UNSUPPORTED`) with confidence score.
  2. Extracts numbered, testable Acceptance Criteria (`AC-01..AC-N`), edge cases, and UAT expectations.
  3. Evaluates completeness against ticket-type rubrics (e.g., `BUG` requires expected vs. actual behavior; `FEATURE` requires explicit inputs/outputs/UI states).
  4. Generates concise, numbered clarification questions if critical ambiguities exist.
- **Output Contract:** `RequirementValidationResult` (`isComplete`, `criteria[]`, `clarificationQuestions[]`).

### 3. Repository Analysis Agent (`RepositoryAnalysisAgent`)
- **Active States:** `ANALYZING`.
- **Deterministic-First Execution:** First runs 100% deterministic skills (`scanWorkspaceManifests`, `detectConventions`, `ripgrepKeywordSearch`, `buildTsAstDependencySlice`) to map packages, scripts, frameworks (React/MUI vs. NestJS/Prisma), test conventions, and candidate files. Then runs one bounded LLM synthesis pass to rank relevant files and identify architectural patterns to follow.
- **Output Contract:** `RepositoryContextMap`.

### 4. Architecture & Planning Agent (`ArchitectureAgent`)
- **Active States:** `PLANNING`.
- **Responsibilities:** Synthesizes `RequirementContract` + `RepositoryContextMap` into a step-by-step `ImplementationPlan`:
  - Maps every `AC-XX` to exact files to create/modify and test suites to add/update.
  - Checks planned file paths against `Repository.protected_paths` (immediately flagging policy conflicts before a single line of code is touched).
  - Identifies data contract changes, API backwards-compatibility impacts, and test strategy.
- **Output Contract:** `ImplementationPlan` + persisted `development_tasks` rows.

### 5. Development Agent (`DevelopmentAgent`)
- **Active States:** `BRANCH_CREATED` (via deterministic Git skill), `DEVELOPING`, `CHANGES_REQUESTED` (remediation).
- **Responsibilities:** Applies code edits inside the isolated Docker sandbox strictly following the approved `ImplementationPlan` (or human PR review comments during `CHANGES_REQUESTED`, or compiler/test failure diagnostics during a repair iteration).
- **Tool Discipline:** Uses surgical search-and-replace / AST-aware file edit tools (`sandbox-fs-mcp`) and fast targeted `tsc` syntax checks rather than rewriting entire large files blindly.
- **Output Contract:** `DevelopmentPatchSummary` + local sandbox commit SHA.

### 6. Testing Agent (`TestingAgent`)
- **Active States:** `TESTING`.
- **Responsibilities:**
  - Authors or updates Vitest/Jest unit & integration tests (and Playwright specs when frontend user flows are created/modified) traced explicitly to `AC-01..AC-N`.
  - Executes test suites inside the network-disabled Docker sandbox via `test-runner-mcp`.
  - Separates genuine code bugs from faulty test expectations before requesting a `DEVELOPING` repair cycle.
- **Output Contract:** `TestExecutionSummary` + `test_runs` records.

### 7. Security & QA Agent (`SecurityQaAgent`)
- **Active States:** `QUALITY_CHECK`, `SECURITY_REVIEW`.
- **Deterministic-First Execution:** Runs deterministic `quality-engine` runners (`eslint`, `tsc --noEmit`, production `build`, `lcov` diff-coverage calculator, `semgrep`, `pnpm audit`, regex/entropy secret scanner). Uses an LLM pass *only* to triage ambiguous SAST warnings, explain remediation steps if returning to `DEVELOPING`, and verify critical business logic coverage classifications.
- **Output Contract:** `QualityAndSecurityGateReport`.

### 8. Independent Code Review Agent (`CodeReviewAgent`)
- **Active States:** `AI_REVIEW`.
- **Independence Invariant:**
  - Receives **only** the `RequirementContract`, repository conventions summary, `git diff`, and `QualityAndSecurityGateReport`—**never** the Development Agent's internal chain-of-thought or excuses.
  - Configured in `packages/ai-core` to preferably route to a **different model provider/family** than the Development Agent (e.g., if Anthropic Claude authored the patch, OpenAI or Gemini performs independent review, or vice versa) to eliminate correlated blind spots.
- **Checks:** Requirement fulfillment for every `AC-XX`, hidden edge cases, error handling, race conditions, N+1 Prisma queries, React render bugs/accessibility, and unintended behavior changes.
- **Output Contract:** `IndependentReviewReport` (`verdict: PASS | PASS_WITH_ADVISORIES | BLOCK`, `blockingFindings[]`, `advisories[]`).

### 9. Pull Request Management Agent (`PullRequestAgent`)
- **Active States:** `PR_CREATED`, `APPROVED_FOR_MERGE` → `MERGING` → `POST_MERGE_VERIFY`.
- **Deterministic-First Execution:** Assembles the deterministic PR evidence template (`PR_EVIDENCE_MARKDOWN` artifact), pushes the sandbox branch through the host `execution-engine` Git bridge, opens/updates a **Draft GitHub PR**, and links Jira. After human approval + Policy Engine SHA verification succeed, executes the GitHub merge call and verifies post-merge default-branch check status.
- **Hard Prohibition:** Possesses **no** tool binding for `pulls.createReview({ event: 'APPROVE' })` or branch-protection admin overrides.

### 10. Documentation Agent (`DocumentationAgent`)
- **Active States:** `DOCUMENTING`.
- **Responsibilities:** Generates concise engineering change documentation (what changed, architectural impact, migration/operational notes, merge commit SHA, verification summary), updates in-repo docs when required by acceptance criteria, posts final structured closure summary to Jira, and prepares final audit artifacts.
- **Output Contract:** `ReleaseDocumentationArtifact`.

---

## 4. Model Routing Strategy (`packages/ai-core`)

Rather than hardcoding one vendor model, `packages/ai-core` maps agent roles to logical **Model Tiers**, configurable via environment/policy:

| Logical Tier | Assigned Roles | Recommended Capability Profile |
| :--- | :--- | :--- |
| `tier:fast-structured` | `JiraAgent` (comment summary), `RequirementAnalysisAgent` (initial classification) | Low-latency, strict JSON schema adherence (e.g., `gpt-4.1-mini`, `claude-3-5-haiku`, `gemini-2.5-flash`). |
| `tier:deep-reasoning` | `ArchitectureAgent`, `DevelopmentAgent`, `TestingAgent` | High coding & multi-file reasoning capability (e.g., `claude-sonnet-4`, `gpt-4.1`, `gemini-2.5-pro`). |
| `tier:independent-critic` | `CodeReviewAgent`, `SecurityQaAgent` (triage) | Cross-provider frontier reasoning model distinct from `DevelopmentAgent` primary provider whenever multiple API keys are configured. |
