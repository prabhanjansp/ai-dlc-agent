# AI Evaluation Strategy (`tests/evals/`)

## 1. Why Traditional Unit Tests Are Not Enough for AI Agents

Standard unit tests verify deterministic code (`PolicyEngine`, `lcov` math, HMAC signatures). However, changes to a **system prompt**, **context pruning heuristic**, or **LLM model version** can silently degrade how well the agent classifies ambiguous Jira tickets, plans multi-file edits, or catches subtle bugs during independent review.

An **AI Evaluation Suite (Evals)** treats prompts, context builders, and model configurations as versioned software artifacts tested against a curated **Golden Benchmark Dataset**.

---

## 2. Four-Stage Evaluation Architecture

Instead of only running slow end-to-end evals, we evaluate each reasoning stage independently (fast, cheap, pinpoint diagnostics) plus end-to-end patch benchmarks:

| Eval Suite | Agent Under Test | Golden Input | Primary Metrics & Target Thresholds |
| :--- | :--- | :--- | :--- |
| **1. Intake & Clarification Eval** | `RequirementAnalysisAgent` | 30 labeled Jira tickets (10 complete tasks/features/bugs, 12 deliberately ambiguous/contradictory tickets, 8 out-of-scope infra/epic tickets) | • **Type Classification Macro-F1 ≥ 0.92**<br/>• **Clarification Recall on Ambiguous Tickets ≥ 0.90** (never guesses silently!)<br/>• **False-Block Rate on Complete Tickets ≤ 0.10** |
| **2. Repo Context & Planning Eval** | `RepositoryAnalysisAgent` + `ArchitectureAgent` | 15 real tickets paired with pinned commits of a fixture full-stack React+NestJS repo + human reference file sets | • **Target File Recall ≥ 0.90** (did the plan identify the right files?)<br/>• **AC Coverage = 100%** (every `AC-XX` mapped to code + tests)<br/>• **Protected-Path Violation Rate = 0%** |
| **3. Patch & Test Generation Eval** | `DevelopmentAgent` + `TestingAgent` | 12 self-contained frontend & backend tasks/bugs executed inside the real Docker sandbox | • **First-Pass Build+Test Pass Rate (`pass@1` pre-repair) ≥ 0.65**<br/>• **Bounded Repair Pass Rate (`pass@<=3` repairs) ≥ 0.85**<br/>• **Hidden Human Reference Test Pass Rate ≥ 0.80** *(crucial: verifies the agent didn't just write tautological tests that pass broken code!)* |
| **4. Adversarial Code Review Eval** | `CodeReviewAgent` | 20 synthetic PR diffs seeded with known defects (missing AC, SQLi/XSS, N+1 query, race condition, broken error handling, clean control diffs) | • **Seeded Defect Catch Rate ≥ 0.85**<br/>• **Clean Diff False-Block Rate ≤ 0.15** |

---

## 3. Scoring Mechanisms: Deterministic Graders First, Rubric Judges Second

1. **Deterministic Reference Graders (Preferred — 80% of Eval Score):**
   - Run **hidden human-authored verification tests** against the agent's generated git patch inside the Docker sandbox. Even if the agent's own generated tests pass, the eval fails unless the hidden reference tests *also* pass!
   - Check `tsc`, `eslint`, `lcov` diff coverage, Semgrep, token count, latency, and USD cost deterministically.
2. **Structured Rubric Grading (20% of Eval Score — for Plans & Clarification Questions):**
   - Evaluates whether generated clarification questions actually ask about the missing specification item recorded in the golden dataset's `expectedMissingFacts[]`, using deterministic checklist matching combined with a pinned, temperature-0 rubric evaluator schema.

---

## 4. Prompt Versioning & Regression Gates

1. **Versioned Prompt Registry (`packages/ai-core/prompts`):**
   - Every prompt template has an explicit `id`, `semver`, and SHA-256 content hash persisted into `agent_runs.prompt_version` and tagged in Langfuse.
2. **When Evals Run:**
   - **On every PR** (fast deterministic mocked tests + smoke subset of Component Evals #1 and #4 when files under `packages/agents/` or `packages/ai-core/` change).
   - **Nightly / Pre-Release** (full 4-stage live-LLM + Docker sandbox benchmark across configured model tiers, publishing scorecards to Langfuse and CI artifacts).
3. **Production Feedback Flywheel:**
   - Whenever a human reviewer submits `CHANGES_REQUESTED` on a real PR—meaning an issue slipped past `TESTING`, `QUALITY_CHECK`, `SECURITY_REVIEW`, and `AI_REVIEW`—operators can one-click anonymize and export `(ticketSnapshot, baseCommit, agentDiff, humanReviewComments)` as a new regression case for Suite #3 and Suite #4.
