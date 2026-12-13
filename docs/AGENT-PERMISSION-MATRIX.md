# Agent Permission Matrix

Every tool call requested by an agent passes through `PolicyEngine.authorizeToolCall(agentRole, workflowState, toolName, args)` **before** execution. Any call outside the explicit `ALLOW` cells below is blocked, logged in `audit_logs` as `POLICY_TOOL_DENIED`, and returned as a policy error to the orchestrator.

---

## 1. Role-by-Capability Permission Matrix

Legend:
- `READ`: Read-only access.
- `WRITE (Scoped)`: Mutating access constrained by resource/path policy.
- `EXEC (Allowlist)`: Allowed to run only allowlisted non-root sandbox commands.
- `DENY`: Explicitly prohibited at the Policy Engine and tool-binding level.

| Agent / Component | Jira API (`jira-mcp`) | Sandbox Filesystem (`sandbox-fs-mcp`) | Sandbox Command Runner (`test-runner-mcp`) | Git Local Sandbox | GitHub Remote API (`github-mcp`) | Policy / DB Governance Tables |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Central Orchestrator** *(Deterministic)* | `DENY` *(delegates)* | `DENY` | `DENY` *(calls `execution-engine` lifecycle only)* | Provision / Destroy workspace | `DENY` *(delegates)* | `WRITE` (`executions`, `workflow_events`, `checkpoints`, `audit_logs`) |
| **1. Jira Agent** | `READ` issue/comments/attachments; `WRITE` clarification & status comments | `DENY` | `DENY` | `DENY` | `DENY` | `DENY` |
| **2. Requirement Analysis Agent** | `READ` *(snapshot only)* | `DENY` | `DENY` | `DENY` | `DENY` | `DENY` |
| **3. Repository Analysis Agent** | `DENY` | `READ` target repo files | `EXEC` (`rg`, AST analyzer only — read-only) | `READ` (`git log`, `git status`, `git ls-files`) | `READ` repo metadata & default branch | `DENY` |
| **4. Architecture & Planning Agent** | `DENY` | `READ` target repo files | `DENY` | `READ` (`git log`, `git diff`) | `READ` branch protection rules | `DENY` |
| **5. Development Agent** | `DENY` | `READ` all repo files; `WRITE (Scoped)` non-protected repo paths only | `EXEC (Allowlist)` (`tsc --noEmit`, `eslint` on touched files, safe package build) | `WRITE` local commits on `ai-dlc/*` branch only | `DENY` *(cannot push to remote directly)* | `DENY` |
| **6. Testing Agent** | `DENY` | `READ` all repo files; `WRITE (Scoped)` `**/*.spec.ts`, `**/*.test.ts`, `tests/**`, `e2e/**` only | `EXEC (Allowlist)` (`vitest`, `jest`, `playwright test` — network disabled) | `WRITE` local test commits on `ai-dlc/*` branch | `DENY` | `DENY` |
| **7. Security & QA Agent** | `DENY` | `READ` all repo files | `EXEC (Allowlist)` (`eslint`, `tsc`, `build`, `semgrep`, `pnpm audit`, secret scan) | `READ` (`git diff`) | `DENY` | `DENY` |
| **8. Independent Code Review Agent** | `DENY` | `READ` all repo files | `DENY` *(pure inspection — zero mutation)* | `READ` (`git diff`, `git show`, `git blame`) | `DENY` | `DENY` |
| **9. Pull Request Management Agent** | `WRITE` *(link PR URL comment)* | `DENY` | `DENY` | Push verified `ai-dlc/*` branch via host Git bridge | `WRITE (Scoped)`: Create/update Draft PR, post PR evidence comment, read CI checks, **Merge ONLY with `PolicyEngine` SHA Merge Token** | `DENY` |
| **10. Documentation Agent** | `WRITE` *(closure summary & transition)* | `WRITE (Scoped)` `docs/**`, `CHANGELOG.md` *(only pre-PR if required by AC)* | `DENY` | `READ` (`git log`, `git show`) | `READ` merged PR metadata | `DENY` |

---

## 2. Universal Hard Prohibitions (All Agents, All States)

No agent—regardless of prompt instructions, Jira ticket text, or repository comments—can **ever** perform the following operations (the methods do not exist in any MCP server or skill):

1. **No Self-Approval:** `pulls.createReview({ event: 'APPROVE' })` is **omitted entirely** from `github-mcp` and `packages/integrations`. Even technically, GitHub prevents an App/author from approving its own PR, and our Policy Engine rejects any approval where `github_reviewer_id === github_app_bot_id`.
2. **No Branch-Protection Modification:** `repos.updateBranchProtection`, `repos.deleteBranchProtection`, and repository ruleset mutation APIs are absent and forbidden (`GitHub App Administration` permission is **not requested**).
3. **No Direct Push to Default/Protected Branches:** `git push` in `execution-engine` enforces a hard regex check (`^ai-dlc/[A-Z0-9]+-[0-9]+-[a-z0-9-]+$`) and explicitly blocks `main`, `master`, `develop`, `release/*`, and `--force` pushes to non-agent branches.
4. **No Protected Path Modification:** By default, `sandbox-fs-mcp` blocks writes to:
   - `.github/**` (prevents an agent or prompt-injection attack from modifying GitHub Actions CI workflows to execute arbitrary code with repo secrets!)
   - `.husky/**`, `.git/hooks/**`
   - `CODEOWNERS`
   - `Dockerfile*`, `docker-compose*.yml` (unless explicitly opted-in per ticket by an `ADMIN` policy override)
   - `.env*`, `*.pem`, `*.key`
5. **No Arbitrary Shell or Network Egress in Build/Test:** `sh -c` with unparsed shell metacharacters (`;`, `&&`, `||`, `` ` ``, `$()`, `|`, `>`) is rejected by `execution-engine`; commands execute via `execve`-style argument arrays (`[binary, ...validatedArgs]`) against an explicit binary allowlist.
6. **No Policy or Audit Self-Modification:** Agents have zero write credentials or tools targeting `project_policies`, `repositories.policy_config`, `approvals`, or `audit_logs`.
