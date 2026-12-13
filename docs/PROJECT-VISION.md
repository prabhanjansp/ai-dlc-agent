# Project Vision: AI-DLC Supervised Development Agent

## 1. Executive Summary

Software engineering teams spend significant cycle time translating well-scoped Jira tickets into boilerplate setup, repository archaeology, routine full-stack changes, test writing, lint/security validation, and Pull Request evidence preparation. At the same time, **unsupervised autonomous coding agents introduce unacceptable production risk**: hallucinated requirements, subtle security regressions, unverified merges, and opaque audit trails.

The **AI-DLC Development Agent** bridges this gap with **Supervised, Policy-Governed Engineering Automation**. It automates the repeatable, labor-intensive phases of the Software Development Lifecycle—requirement extraction, static repository analysis, planning, sandboxed implementation, automated testing, security scanning, independent AI review, and draft PR evidence assembly—while keeping **human engineers strictly in control of requirement clarification and final merge authorization**.

---

## 2. Core Design Principles

1. **Supervised Autonomy (Human-Gated Merge)**
   - The system may read Jira issues, inspect repositories, run sandboxed commands, push feature branches, and open **draft** GitHub Pull Requests.
   - The system **cannot** approve its own PR, bypass GitHub branch protections, modify approval policies, or merge code without an explicit, verified human review bound to the exact commit SHA (`head.sha`).
2. **Deterministic First, LLM Second**
   - Never spend LLM tokens or introduce stochastic error where deterministic code excels. Parsing `package.json`, traversing AST imports, computing `lcov` line diff coverage, verifying HMAC signatures, running `tsc` or Semgrep, and enforcing state-machine transitions are deterministic tools. LLMs are reserved for semantic synthesis: requirement ambiguity detection, architectural planning, code synthesis, test authoring, and contextual code review.
3. **Zero-Trust Input Model**
   - Every Jira title, description, comment, attachment, and every file inside a target repository is treated as **untrusted data** capable of carrying indirect prompt injection or malicious build scripts. Untrusted text is structurally isolated from system instructions, and untrusted code only executes inside ephemeral, non-root, secret-free Docker containers.
4. **Evidence-Backed Pull Requests**
   - A Pull Request without proof is technical debt. Every PR opened by the agent includes a structured Requirement Traceability table, architectural rationale, test execution output, changed-code coverage metrics, SAST/audit results, and independent AI review findings.
5. **Auditability & Reproducibility**
   - Every state transition, prompt template version, model identifier, tool invocation, commit SHA, quality report, and human approval event is persisted immutably in PostgreSQL and traced via OpenTelemetry and Langfuse.

---

## 3. Target Personas

| Persona | Role in AI-DLC | Primary Value Delivered |
| :--- | :--- | :--- |
| **Product / Engineering Lead** | Assigns Jira ticket to the AI-DLC service user or applies trigger label. Answers clarification questions when tickets are underspecified. | Faster enforcement of Definition-of-Ready; predictable turnaround on scoped tasks and bugs. |
| **Code Reviewer / Senior Engineer** | Reviews the agent's implementation plan (optional gate) and reviews the draft/ready GitHub PR + evidence bundle; approves or requests changes. | Reviews clean, pre-tested, linted, security-scanned PRs with full requirement traceability instead of raw WIP patches. |
| **Platform / Security Architect** | Configures repository command allowlists, protected file globs, coverage thresholds, and approval rules via the Policy Engine & Dashboard. | Cryptographic and policy-enforced guarantee against rogue merges, secret exfiltration, or CI bypass. |
| **Operator / On-Call Engineer** | Monitors active executions, token cost, queue health, sandbox resource usage, and retries/cancels stuck runs via the React + MUI Dashboard. | Full visibility into every LangGraph node, checkpoint, container run, and failure reason. |

---

## 4. What Success Looks Like

### Short-Term (MVP)
- Connected to **1 Jira project** and **1 TypeScript full-stack GitHub repository**.
- Reliably processes well-scoped frontend (React/MUI/Vite) and backend (Node/NestJS) tasks and bugs.
- Rejects ambiguous tickets early (`BLOCKED_CLARIFICATION`) with actionable questions posted back to Jira rather than guessing.
- Produces passing, policy-compliant draft PRs and cleanly pauses at `AWAITING_HUMAN_REVIEW`, resuming on GitHub review webhooks (`CHANGES_REQUESTED` or `APPROVED`) through merge and Jira closure.

### Long-Term (Post-MVP Platform)
- Multi-project, multi-repository organization support with per-repo policy profiles.
- Stronger multi-tenant sandbox isolation (gVisor / Firecracker microVMs) in cloud deployments.
- Optional semantic indexing (hybrid AST + embeddings) only for very large monorepos where lexical/AST retrieval reaches measured recall limits.
- Continuous offline evaluation flywheel powered by historical human review feedback.

---

## 5. Explicit Non-Goals

- **Unrestricted Autonomous Merging:** The agent will never auto-merge PRs without human approval, even for "trivial" one-line changes.
- **Model Training or Fine-Tuning:** We build an industrial-grade AI application using frontier commercial LLMs (OpenAI, Anthropic, Google Gemini) via a clean provider abstraction—not custom model pre-training.
- **Arbitrary Infrastructure Provisioning:** The agent modifies application code and tests inside the target repository; it does not run `terraform apply`, `kubectl apply`, or production database migrations directly against live environments.
- **Bypassing Existing CI/CD:** Local sandbox checks complement—never replace—the target repository's required GitHub Actions / CI status checks.
