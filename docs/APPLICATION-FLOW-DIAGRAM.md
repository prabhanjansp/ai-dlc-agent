# Detailed Application Flow Diagrams — AI-DLC Supervised Development Agent

This document maps the **exact implemented application flow** across the frontend (`apps/dashboard`), control-plane API (`apps/api`), background workers (`apps/worker`), orchestration engine (`packages/orchestrator`), specialized role agents (`packages/agents`), deterministic skills/MCP servers (`packages/skills`, `packages/mcp`), policy engine (`packages/policy-engine`), sandboxed execution (`packages/execution-engine`), quality/security gates (`packages/quality-engine`), AI provider router (`packages/ai-core`), and governance ledger (`packages/database`).

> [!NOTE]
> **Current Live Runtime Wiring vs. Full Pipeline:**
> - **Currently wired end-to-end in UI + API (`http://localhost:5173` → `http://localhost:4000`):** Intake through Requirement Analysis & Human Clarification (`RECEIVED → CLASSIFYING → VALIDATING → BLOCKED_CLARIFICATION ↔ VALIDATING → ANALYZING` or `FAILED`), backed by real LLM keys when configured (`GROQ_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `GEMINI_API_KEY`) and `InMemoryGovernanceStore` + an in-memory `JiraClientPort` wrapper ([executions.service.ts](../apps/api/src/executions/executions.service.ts)).
> - **Implemented and unit/E2E-tested in `packages/*` & `apps/worker` (ready to wire into worker processors):** Phases 4–10 (`createOrchestratorGraph`, `BoundedRepairLoopRunner`, `DockerSandboxDriver` / `GVisorSandboxDriver`, `QualityGateRunner`, `security-scanner`, `CodeReviewAgent`, `PullRequestAgent`, `DocumentationAgent`, and BullMQ maintenance watchdogs).

---

## 0. Client-Facing Visual Architecture

> Open [client-architecture-diagram.html](./client-architecture-diagram.html) in a browser for the interactive stage-by-stage walkthrough and PNG/SVG export, or view the static diagram below:

![AI-DLC Supervised Development Agent — Client Architecture](./client-architecture-diagram.svg)

---

## 1. End-to-End Application Flowchart (Ingress → Approval → Closure)

```mermaid
flowchart TD
    %% Ingress Layer
    Operator["Human Operator\napps/dashboard (:5173)"] -->|"POST /api/v1/executions/trigger"| ApiExec["ExecutionsController &\nExecutionsService (:4000)"]
    JiraCloud["Jira Cloud"] -->|"Signed Webhook\nPOST /api/v1/webhooks/jira"| ApiJiraHook["JiraWebhookController &\nJiraWebhookService"]
    GitHubExt["GitHub App Webhooks"] -->|"Signed X-Hub-Signature-256\nPOST /api/v1/webhooks/github"| ApiGhHook["GitHubWebhookController &\nGitHubWebhookService"]

    ApiJiraHook -->|"HMAC-SHA256 + Dedupe\nWebhookDeliveryStore"| IntakeQ["Queue: ai-dlc.intake\n(IntakeQueuePort)"]
    ApiGhHook -->|"HMAC-SHA256 + Dedupe\nWebhookDeliveryStore"| IntakeQ
    ApiExec -->|"Live Today: Direct Phases 1-3\nInMemoryGovernanceStore"| RECEIVED

    IntakeQ -->|"Worker Dequeue\napps/worker"| RECEIVED["RECEIVED\nExecutionTransitionRepository.startExecution()\n(Unique Active Execution Lock + Audit Hash)"]

    %% Stage 1: Classification & Clarification
    subgraph Stage1["Stage 1: Intake, Classification & Clarification (Live in Dashboard + API)"]
        RECEIVED --> CLASSIFYING["CLASSIFYING\nJiraAgent.fetchIssueSnapshot()\n+ RequirementAnalysisAgent.classifyTicket()"]
        CLASSIFYING -->|"UNSUPPORTED or\nconfidence < 0.7"| FAIL_INTAKE["FAILED\nPost Jira note + Audit Log"]
        CLASSIFYING -->|"TASK | BUG | FEATURE | CHORE\nconfidence >= 0.7"| VALIDATING["VALIDATING\nRequirementAnalysisAgent.validateRequirements()\nExtract AC-01..AC-N"]
        VALIDATING -->|"Incomplete / 0 ACs"| BLOCKED["BLOCKED_CLARIFICATION\nJiraAgent.postClarificationQuestions()\nLangGraph Interrupt"]
        BLOCKED -->|"Human Reply via\nDashboard POST /:id/clarify\nor Jira comment_created"| VALIDATING
    end

    %% Stage 2: Repo Intelligence & Planning
    subgraph Stage2["Stage 2: Deterministic Repo Intel & Architecture Planning (LangGraph)"]
        VALIDATING -->|"Requirements Complete\ncriteriaCount >= 1"| ANALYZING["ANALYZING\nRepositoryAnalysisAgent\nRepoIntelMcp: manifests, ripgrep, ts-morph AST"]
        ANALYZING --> PLANNING["PLANNING\nArchitectureAgent.createValidatedPlan()\nCheck 100% AC mapping + Protected Paths"]
        PLANNING -->|"Touches protected path\nor omits AC"| FAIL_PLAN["FAILED / PolicyViolationError"]
    end

    %% Stage 3 & 4: Sandboxed Development, Testing & Bounded Self-Repair
    subgraph Stage3["Stage 3: Isolated Sandbox Execution & Bounded Repair Loop (maxRepairAttempts = 3)"]
        PLANNING -->|"Valid Plan"| BRANCH["BRANCH_CREATED\nHostGitBridge.createAgentBranch()\nai-dlc/JIRA-KEY-slug + Docker/gVisor Sandbox"]
        BRANCH --> DEVELOPING["DEVELOPING\nDevelopmentAgent.implementPlan()\nSandboxFsMcp (PolicyEngine path guard)"]
        DEVELOPING -->|"hasAllowedCodeDiff"| TESTING["TESTING\nTestingAgent.authorAndRunTests()\nTest-file-only guard + sandbox test run"]

        TESTING -->|"Tests fail &\nrepairs < 3"| DEVELOPING
        TESTING -->|"Repairs >= 3"| FAIL_REPAIR["FAILED\nREPAIR_BUDGET_EXHAUSTED"]
        TESTING -->|"testsPassed"| QUALITY["QUALITY_CHECK\nQualityGateRunner: tsc, eslint, build,\ntest:coverage + lcov diff intersection"]

        QUALITY -->|"Gate fails &\nrepairs < 3"| DEVELOPING
        QUALITY -->|"Repairs >= 3"| FAIL_REPAIR
        QUALITY -->|"qualityGatePassed"| SECURITY["SECURITY_REVIEW\nDiff Secret Scan (9 rules),\nSemgrep SARIF / SAST, pnpm audit delta"]

        SECURITY -->|"Real Secret Found"| FAIL_SEC["FAILED\nFail-closed immediately (no retry)"]
        SECURITY -->|"Vuln found & no secret &\nrepairs < 3"| DEVELOPING
        SECURITY -->|"securityGatePassed"| AIREV["AI_REVIEW\nCodeReviewAgent (Cross-Provider Critic)\nVerifies diff against 100% of AC-XX"]

        AIREV -->|"BLOCK & repairs < 3"| DEVELOPING
        AIREV -->|"Repairs >= 3"| FAIL_REPAIR
    end

    %% Stage 5: Draft PR & Human Gate
    subgraph Stage4["Stage 4: Draft PR Evidence & Mandatory SHA-Bound Human Approval"]
        AIREV -->|"PASS / PASS_WITH_ADVISORIES\n& overallGatePassed"| PR_CREATED["PR_CREATED\nrenderPullRequestEvidenceMarkdown()\nGitHubAppClient.createOrUpdateDraftPullRequest()"]
        PR_CREATED -->|"draftPrCreated"| AWAITING["AWAITING_HUMAN_REVIEW\nPullRequestAgent Interrupt\n(Agent CANNOT self-approve)"]

        AWAITING -->|"GitHub review:\nCHANGES_REQUESTED\nreviewCycleCount < 5"| CHANGES["CHANGES_REQUESTED\nInvalidate old approvals"]
        CHANGES --> DEVELOPING

        AWAITING -->|"evaluateHumanApprovalGate()\nAll 6 SHA-Bound Invariants Pass"| APPROVED["APPROVED_FOR_MERGE\nSingle-use MergeAuthorizationToken\nbound to exact livePrHeadSha"]
    end

    %% Stage 6: Merge & Closure
    subgraph Stage5["Stage 5: Atomic Merge, Verification & Jira Closure"]
        APPROVED -->|"Live pre-merge SHA recheck fails"| AWAITING
        APPROVED -->|"mergeAuthorizedByPolicy"| MERGING["MERGING\nGitHubAppClient.mergePullRequestWithShaLock()\nPUT /pulls/:n/merge (sha: approvedCommitSha)"]
        MERGING -->|"HTTP 409 SHA Conflict"| AWAITING
        MERGING -->|"merged = true"| POSTMERGE["POST_MERGE_VERIFY\nverifyPostMergeAndAdvanceToDocumenting()"]
        POSTMERGE -->|"Verification failed"| FAIL_POST["FAILED"]
        POSTMERGE -->|"postMergeVerified"| DOCS["DOCUMENTING\nDocumentationAgent.finalizeDocumentationAndCloseJira()\nRELEASE_DOCUMENTATION + Jira comment & Done + cleanup"]
        DOCS --> COMPLETED(["COMPLETED\nFinal SHA-256 Audit Entry"])
    end
```

---

## 2. Runtime Component Interactions (Sequence Diagrams)

### 2A. Live Dashboard & Backend Flow (Currently Executable Phases 1–3)

```mermaid
sequenceDiagram
    autonumber
    actor User as End User / Operator
    participant UI as apps/dashboard\n(React + Vite :5173)
    participant API as apps/api ExecutionsController\n& ExecutionsService (:4000)
    participant Coord as ClarificationLoopCoordinator\n(packages/agents)
    participant MCP as JiraAgent + JiraMcpBundle\n(packages/mcp)
    participant Agent as RequirementAnalysisAgent\n+ MultiProviderLLMClient
    participant LLM as Configured LLM API\n(Groq / OpenAI / Anthropic / Gemini)
    participant Policy as PolicyEngine + TransitionRepo\n(InMemoryGovernanceStore)

    User->>UI: Open http://localhost:5173
    UI->>API: GET /api/v1/health/live & GET /api/v1/executions
    API-->>UI: status=ok, llmMode (live:provider | simulated-local)

    User->>UI: Fill Jira Key, Title, Description, ACs & click "Run Requirement Pipeline"
    UI->>API: POST /api/v1/executions/trigger
    API->>Policy: startExecution() -> assert INIT -> RECEIVED
    Policy-->>API: ExecutionRecord + Sequence #1 + SHA-256 AuditLog

    API->>Coord: runIntakeClassificationAndValidation()
    Coord->>Policy: recordTransition(RECEIVED -> CLASSIFYING)
    Coord->>MCP: jiraReadIssue(agentRole=JIRA, state=CLASSIFYING)
    MCP-->>Coord: Normalized JiraIssueSnapshot

    Coord->>Agent: classifyTicket() [wrapUntrustedContent + PromptRegistry]
    Agent->>LLM: Structured JSON request (overrideTier: fast-structured)
    LLM-->>Agent: TicketClassificationOutput + token usage
    Agent->>Agent: ExecutionBudgetTracker.recordUsage()

    alt Unsupported Type or Confidence < 0.7
        Coord->>Policy: recordTransition(CLASSIFYING -> FAILED)
        API-->>UI: 201 Detail (status=FAILED, failureReason, auditChainValid=true)
    else Supported Type
        Coord->>Policy: recordTransition(CLASSIFYING -> VALIDATING)
        Coord->>Agent: validateRequirements()
        Agent->>LLM: Extract atomic AC-01..AC-N + completeness check
        LLM-->>Agent: RequirementContract

        alt Missing Acceptance Criteria
            Coord->>Policy: recordTransition(VALIDATING -> BLOCKED_CLARIFICATION)
            Coord->>MCP: jiraPostComment(questions, correlationMarker)
            API-->>UI: 201 Detail (status=BLOCKED_CLARIFICATION, questions)

            User->>UI: Enter reply & click "Resume"
            UI->>API: POST /api/v1/executions/:id/clarify
            API->>Coord: handleInboundClarificationComment()
            Coord->>Policy: recordTransition(BLOCKED_CLARIFICATION -> VALIDATING)
            Coord->>Agent: Re-validate with human reply comment
            Agent->>LLM: Structured JSON re-validation
            LLM-->>Agent: RequirementContract (isComplete=true)
        end

        Coord->>Policy: recordTransition(VALIDATING -> ANALYZING)
        API-->>UI: Detail (status=ANALYZING, ACs, budget, timeline, SHA-256 audit)
    end
```

### 2B. Webhook Ingress, Worker Graph, Sandbox Execution & SHA-Bound Merge (Full Pipeline)

```mermaid
sequenceDiagram
    autonumber
    participant Jira as Jira Cloud
    participant GH as GitHub (App + Actions)
    participant Hook as apps/api Webhooks\n(Jira & GitHub Controllers)
    participant Q as Redis / BullMQ\n(ai-dlc.intake / execution)
    participant Worker as apps/worker &\nOrchestrator Graph
    participant Sandbox as HostGitBridge &\nDocker / gVisor Sandbox
    participant Quality as QualityGateRunner &\nSecurityScanner
    participant Critic as CodeReviewAgent\n(Cross-Provider LLM)
    participant PR as PullRequestAgent &\nDocumentationAgent
    actor Human as Human Reviewer (GitHub)

    Jira->>Hook: POST /api/v1/webhooks/jira (HMAC header)
    Hook->>Hook: verifyHmacSha256Signature() + recordIfNew(deliveryId)
    Hook->>Q: enqueue(JIRA_INTAKE or JIRA_CLARIFICATION_REPLY)
    Hook-->>Jira: 202 Accepted

    Q->>Worker: Dequeue intake / execution job
    Worker->>Worker: Stage 1 (ClarificationLoopCoordinator) -> ANALYZING
    Worker->>Worker: analyze_repository (ripgrep + ts-morph AST) -> PLANNING
    Worker->>Worker: plan_architecture (check 100% AC + 0 protected paths)

    Worker->>Sandbox: HostGitBridge.createAgentBranch() + provision(--network=none, UID 10001)
    loop Bounded Repair Loop (maxRepairAttempts = 3)
        Worker->>Sandbox: DevelopmentAgent edits (SandboxFsMcp -> PolicyEngine guard)
        Sandbox-->>Worker: Head Commit SHA (HostGitBridge.stageAndCommit)
        Worker->>Sandbox: TestingAgent (test files only) + vitest/jest/playwright
        Worker->>Quality: QualityGateRunner (tsc, eslint, build, lcov diff coverage)
        Worker->>Quality: scanDiffForSecrets + parseSemgrepSarif + compareDependencyAuditDelta
        Worker->>Critic: reviewDiff(authorProvider != reviewerProvider)
    end

    Worker->>Sandbox: Host pushes branch via short-lived GitHub App token
    Worker->>PR: openDraftPrAndPauseForHumanReview()
    PR->>GH: Create/Update Draft PR with Traceability & Gate Evidence
    PR-->>Worker: Interrupt at AWAITING_HUMAN_REVIEW (tear down idle sandbox)

    Human->>GH: Review diff & CI checks on PR
    alt Reviewer requests changes
        Human->>GH: Submit CHANGES_REQUESTED
        GH->>Hook: pull_request_review webhook
        Hook->>Q: enqueue(GITHUB_CHANGES_REQUESTED)
        Q->>Worker: Resume -> CHANGES_REQUESTED -> DEVELOPING
    else Reviewer pushes or approves on exact SHA
        Human->>GH: Submit APPROVED on head.sha
        GH->>Hook: pull_request_review & check_suite(completed)
        Hook->>Q: enqueue(GITHUB_REVIEW_APPROVED / CHECK_SUITE)
        Q->>PR: evaluateHumanApprovalGate() (6 PolicyEngine invariants)
        PR->>GH: Fetch live PR head.sha, reviews & check-runs
        PR->>PR: Verify not Bot/App, SHA exact match, CI green, QualityReport passed
        PR->>PR: Record APPROVED_FOR_MERGE + MergeAuthorizationToken
        PR->>PR: Re-check live invariants -> MERGING
        PR->>GH: PUT /pulls/:n/merge (sha: approvedCommitSha)
        alt 409 SHA Conflict (new commit raced merge)
            GH-->>PR: 409 Conflict
            PR->>Jira: Alert comment + revert MERGING -> AWAITING_HUMAN_REVIEW
        else Merged = true
            GH-->>PR: 200 OK (mergeCommitSha)
            PR->>PR: verifyPostMergeAndAdvanceToDocumenting()
            PR->>Jira: DocumentationAgent posts RELEASE_DOCUMENTATION + transitions Done
            PR->>Worker: Destroy sandbox & record COMPLETED
        end
    end
```

---

## 3. Formal 22-State Machine & Policy Transition Contract

Defined in [enums.ts](../packages/shared/src/enums.ts) and enforced atomically by [state-transition.policy.ts](../packages/policy-engine/src/state-transition.policy.ts) + [execution-transition.repository.ts](../packages/database/src/execution-transition.repository.ts).

```mermaid
stateDiagram-v2
    [*] --> RECEIVED: Initial intake

    RECEIVED --> CLASSIFYING
    CLASSIFYING --> VALIDATING: Supported type & confidence >= 0.7
    CLASSIFYING --> FAILED: Unsupported or low confidence

    VALIDATING --> ANALYZING: requirementsComplete & criteriaCount >= 1
    VALIDATING --> BLOCKED_CLARIFICATION: clarificationQuestions >= 1
    BLOCKED_CLARIFICATION --> VALIDATING: hasHumanClarificationReply = true

    ANALYZING --> PLANNING
    PLANNING --> BRANCH_CREATED: 100% AC mapped & 0 protected paths
    PLANNING --> BLOCKED_CLARIFICATION: Missing info discovered

    BRANCH_CREATED --> DEVELOPING
    DEVELOPING --> TESTING: hasAllowedCodeDiff = true

    TESTING --> QUALITY_CHECK: testsPassed = true
    TESTING --> DEVELOPING: Failed & repairAttemptCount < 3

    QUALITY_CHECK --> SECURITY_REVIEW: qualityGatePassed = true
    QUALITY_CHECK --> DEVELOPING: Failed & repairAttemptCount < 3

    SECURITY_REVIEW --> AI_REVIEW: securityGatePassed & no secret
    SECURITY_REVIEW --> DEVELOPING: Non-secret failure & repairs < 3
    SECURITY_REVIEW --> FAILED: Real secret detected (fail-closed)

    AI_REVIEW --> PR_CREATED: verdict PASS/ADVISORIES & overallGatePassed
    AI_REVIEW --> DEVELOPING: BLOCK & repairAttemptCount < 3

    PR_CREATED --> AWAITING_HUMAN_REVIEW: draftPrCreated = true
    AWAITING_HUMAN_REVIEW --> APPROVED_FOR_MERGE: All 6 SHA invariants pass
    AWAITING_HUMAN_REVIEW --> CHANGES_REQUESTED: Human requests changes

    CHANGES_REQUESTED --> DEVELOPING: reviewCycleCount < 5

    APPROVED_FOR_MERGE --> MERGING: Live pre-merge SHA recheck passes
    APPROVED_FOR_MERGE --> AWAITING_HUMAN_REVIEW: Live SHA drifted before merge

    MERGING --> POST_MERGE_VERIFY: mergeSucceeded = true
    MERGING --> AWAITING_HUMAN_REVIEW: 409 Conflict (mergeShaConflict)

    POST_MERGE_VERIFY --> DOCUMENTING: postMergeVerified = true
    DOCUMENTING --> COMPLETED: Docs & Jira closed

    COMPLETED --> [*]
    CANCELLED --> [*]

    FAILED --> CLASSIFYING: isOperatorRetry = true
    FAILED --> DEVELOPING: isOperatorRetry = true
    FAILED --> DOCUMENTING: isOperatorRetry = true
```

> **Note:** Active pre-merge states may also transition to `FAILED` (on unrecoverable error or exhausted retries) or `CANCELLED` (operator/PR cancellation). `MERGING`, `POST_MERGE_VERIFY`, and `DOCUMENTING` only transition forward or to `FAILED` (never `CANCELLED`). Every transition writes an immutable `WorkflowEvent` + SHA-256 hash-chained `AuditLog` inside a single transaction, and any new PR `headCommitSha` automatically marks prior `Approval` rows invalid.

---

## 4. Security, Untrusted-Input & Sandbox Isolation Flow

```mermaid
flowchart LR
    subgraph Untrusted["Untrusted Data Sources"]
        J["Jira Title, ADF Description,\nComments & Attachments"]
        R["Target Repository Source,\nDependencies & Test Scripts"]
    end

    subgraph Defense["Prompt & Secret Boundaries (packages/ai-core & shared)"]
        Fence["wrapUntrustedContent()\nRandom 8-byte hex nonce\nNeutralizes forged closing tags"]
        Budget["ExecutionBudgetTracker\nCaps USD + Total Tokens per run"]
        Redact["redactSensitiveText() / redactSensitiveObject()\nMasks OpenAI, Anthropic, Groq,\nGemini, GitHub, AWS, Jira & JWTs"]
    end

    subgraph Governance["Policy Enforcement (packages/policy-engine)"]
        Perm["authorizeToolCall() / assertToolCallAuthorized()\nRole x WorkflowState x Tool matrix\nUniversally blocks github.approvePullRequest\n& github.updateBranchProtection"]
        PathGuard["isProtectedRepositoryPath() + resolveSafeWorkspaceFilePath()\nBlocks .git, .github, CODEOWNERS, .env*, Dockerfile*, symlinks"]
        CmdGuard["validateSandboxCommand()\nBare binary allowlist (pnpm, node, tsc, vitest, rg, semgrep...)\nBlocks bash/sh/curl/wget/docker, git push, shell metachars"]
    end

    subgraph Exec["Isolated Execution vs Host Bridge"]
        Container["DockerSandboxDriver / GVisorSandboxDriver (--runtime runsc)\nUID 10001 | --cap-drop=ALL | --read-only | --network=none\nZero Docker socket | Zero host env secrets"]
        HostGit["Host-Only HostGitBridge & GitHubAppClient\nRS256 JWT -> 1h Installation Token\nExecutes fetch/push/PR/SHA-locked merge on host"]
    end

    J --> Fence
    R --> Fence
    Fence --> Budget
    Perm --> PathGuard
    Perm --> CmdGuard
    PathGuard --> Container
    CmdGuard --> Container
    Container -->|"Diff only (no credentials)"| HostGit
    HostGit --> Redact
```

---

## 5. Stage-to-Codebase Implementation Reference

| Stage / Concern | Workflow States | Key Classes / Functions | Primary File(s) |
| :--- | :--- | :--- | :--- |
| **Operator Frontend** | Trigger + Intake Monitor | `App`, `dashboardApi` | [App.tsx](../apps/dashboard/src/App.tsx), [client.ts](../apps/dashboard/src/api/client.ts) |
| **Control-Plane API & Webhooks** | `RECEIVED`, Webhook Ingress | `ExecutionsController`, `ExecutionsService`, `JiraWebhookService`, `GitHubWebhookService` | [executions.service.ts](../apps/api/src/executions/executions.service.ts), [jira-webhook.service.ts](../apps/api/src/webhooks/jira-webhook.service.ts), [github-webhook.service.ts](../apps/api/src/webhooks/github-webhook.service.ts) |
| **Intake & Clarification** | `CLASSIFYING`, `VALIDATING`, `BLOCKED_CLARIFICATION` | `ClarificationLoopCoordinator`, `JiraAgent`, `RequirementAnalysisAgent`, `createJiraMcpServer` | [clarification-loop.service.ts](../packages/agents/src/clarification-loop.service.ts), [requirement-analysis.agent.ts](../packages/agents/src/requirement-analysis.agent.ts), [jira-mcp.server.ts](../packages/mcp/src/jira-mcp.server.ts) |
| **Repo Intel & Planning** | `ANALYZING`, `PLANNING` | `createOrchestratorGraph`, `RepositoryAnalysisAgent`, `ArchitectureAgent`, `createRepoIntelMcpServer` | [orchestrator.graph.ts](../packages/orchestrator/src/orchestrator.graph.ts), [repo-analysis.agent.ts](../packages/agents/src/repo-analysis.agent.ts), [architecture.agent.ts](../packages/agents/src/architecture.agent.ts) |
| **Sandboxed Coding & Repair** | `BRANCH_CREATED`, `DEVELOPING`, `TESTING` | `DockerSandboxDriver`, `GVisorSandboxDriver`, `HostGitBridge`, `DevelopmentAgent`, `TestingAgent`, `BoundedRepairLoopRunner` | [docker-sandbox.driver.ts](../packages/execution-engine/src/docker-sandbox.driver.ts), [gvisor-sandbox.driver.ts](../packages/execution-engine/src/gvisor-sandbox.driver.ts), [repair-loop.ts](../packages/orchestrator/src/repair-loop.ts) |
| **Quality, Security & AI Review** | `QUALITY_CHECK`, `SECURITY_REVIEW`, `AI_REVIEW` | `QualityGateRunner`, `computeChangedCodeCoverage`, `security-scanner`, `CodeReviewAgent` | [quality-runner.ts](../packages/quality-engine/src/quality-runner.ts), [security-scanner.ts](../packages/quality-engine/src/security-scanner.ts), [code-review.agent.ts](../packages/agents/src/code-review.agent.ts) |
| **PR, Human Gate, Merge & Closure** | `PR_CREATED` → `COMPLETED` | `PullRequestAgent`, `GitHubAppClient`, `evaluateMergeEligibility`, `DocumentationAgent` | [pull-request.agent.ts](../packages/agents/src/pull-request.agent.ts), [github-app.client.ts](../packages/integrations/src/github/github-app.client.ts), [documentation.agent.ts](../packages/agents/src/documentation.agent.ts) |
| **Policy & Audit Persistence** | All transitions & tool calls | `validateStateTransition`, `authorizeToolCall`, `ExecutionTransitionRepository`, `verifyAuditHashChain` | [state-transition.policy.ts](../packages/policy-engine/src/state-transition.policy.ts), [permission.policy.ts](../packages/policy-engine/src/permission.policy.ts), [execution-transition.repository.ts](../packages/database/src/execution-transition.repository.ts) |
| **Background Queues & Watchdogs** | Async Jobs, Reaper, Reconciliation | `createWorkerQueues`, `OrphanedSandboxReaper`, `MissedWebhookReconciler`, `StaleExecutionWatchdog` | [queues.ts](../apps/worker/src/queues.ts), [maintenance-watchdogs.ts](../apps/worker/src/schedulers/maintenance-watchdogs.ts) |
