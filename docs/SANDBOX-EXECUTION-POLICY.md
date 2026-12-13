# Sandbox Execution Policy

## 1. Guiding Principle

Target repository code—including existing `package.json` lifecycle hooks, unit tests, and AI-generated edits—must **never** run directly on the host machine or inside the `apps/worker` container. Every execution allocates an **ephemeral, single-use, non-root Docker workspace** managed by `packages/execution-engine`.

---

## 2. Container Hardening Profile

Every sandbox container spawned via `dockerode` enforces the following mandatory security configuration:

| Control | Required Setting | Security Purpose |
| :--- | :--- | :--- |
| **User Identity** | `User: "10001:10001"` (`sandbox:sandbox`) | Prevents root-inside-container privilege abuse and file ownership corruption. |
| **Linux Capabilities** | `CapDrop: ["ALL"]` | Strips `CAP_NET_RAW`, `CAP_SYS_ADMIN`, `CAP_CHOWN`, `CAP_SETUID`, etc. |
| **Privilege Escalation** | `SecurityOpt: ["no-new-privileges:true", "seccomp=seccomp-profile.json"]` | Blocks `setuid`/`setgid` binaries and dangerous syscalls (`mount`, `ptrace`, `kexec_load`, `bpf`). |
| **Docker Socket** | **NEVER MOUNTED** (`/var/run/docker.sock` forbidden) | Mounting the Docker socket inside a sandbox is equivalent to full host root; strictly banned. |
| **Root Filesystem** | `ReadonlyRootfs: true` + writable `tmpfs` (`/tmp:rw,noexec,nosuid,size=512m`) + dedicated workspace volume `/workspace` | Prevents tampering with `/usr/bin`, `/etc`, or preinstalled scanner binaries inside the image. |
| **CPU Limit** | `NanoCpus: 2_000_000_000` (2 vCPUs default, configurable) | Prevents fork/CPU starvation of the host worker. |
| **Memory Limit** | `Memory: 4 * 1024 * 1024 * 1024` (4 GiB), `MemorySwap: 4 GiB` (no swap thrashing) | Protects host OOM stability against runaway TypeScript/bundler builds. |
| **Process (PID) Limit** | `PidsLimit: 256` | Defeats fork bombs (`:(){ :|:& };:`). |
| **Disk Quota** | Ephemeral workspace directory capped / monitored (`max 4 GiB`) | Prevents disk-exhaustion DoS from infinite log loops. |
| **Wall-Clock Timeouts** | Per-command timeout (default `300s`, Playwright `600s`) + max container lifetime (`45m`) | Reaps hung processes and infinite test loops deterministically. |
| **Environment Variables** | Clean synthetic env (`PATH`, `HOME=/home/sandbox`, `CI=true`, `NODE_ENV=test`) | Zero inheritance of `process.env` from `apps/worker`! |

---

## 3. Two-Phase Network Isolation Model

Untrusted repositories often need `pnpm install` once, after which **zero external network access** should ever occur during code editing, building, linting, or testing:

1. **Phase A — Controlled Dependency Hydration (Host-Prepared or Egress-Restricted Install):**
   - Host `execution-engine` clones the repo at `base_commit_sha` into an isolated workspace directory and strips remote auth tokens from `.git/config`.
   - Dependency installation runs with `--ignore-scripts` where supported (or against an egress proxy allowlisting *only* `registry.npmjs.org` over HTTPS `443`, blocking RFC1918 private LAN IPs `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, loopback host gateway, and cloud instance metadata `169.254.169.254`).
2. **Phase B — Air-Gapped Development, Build, Test & SAST (`NetworkMode: "none"`):**
   - Before `DEVELOPING`, `TESTING`, `QUALITY_CHECK`, and `SECURITY_REVIEW` begin, the container runs with **`--network=none`** (only internal container loopback `127.0.0.1` exists so Playwright/Supertest can talk to a local test server inside the same container, with **zero external egress**).
3. **Phase C — Host-Mediated Git Push:**
   - The container never receives a GitHub token. After `AI_REVIEW` passes, the host `execution-engine` inspects the workspace Git repo (verifying no symlinks escaping `/workspace`, no `.github/**` edits, and clean secret scan) and pushes the commit from the host boundary using a short-lived GitHub App installation token.

---

## 4. Strict Command Allowlist & Argument Validation

`packages/execution-engine` **never passes strings to `/bin/sh -c`**. Commands are invoked as `execFile`-equivalent argument vectors `[executable, ...args]` validated against `CommandAllowlistPolicy`:

### Default Permitted Executables
- Package/Task runners (script names checked against allowlist): `pnpm`, `npm`, `yarn`, `npx` (offline `--no-install` flag enforced!)
- Compilers & Linters: `node` (scoped to local `node_modules/.bin/*`), `tsc`, `eslint`
- Test Runners: `vitest`, `jest`, `playwright`
- Search & Static Analysis: `rg` (`ripgrep`), `semgrep`
- Read-only / Local Git: `git` (`status`, `diff`, `log`, `show`, `blame`, `add`, `commit`, `rev-parse` — `remote`, `push`, `config --global`, and hook alterations blocked inside sandbox)

### Explicitly Denied Patterns
- Shell interpreters & multiplexers: `sh`, `bash`, `zsh`, `tmux`, `screen`
- Network & transfer utilities: `curl`, `wget`, `nc`, `netcat`, `socat`, `ssh`, `scp`, `dig`, `nslookup`
- System/privilege tools: `sudo`, `su`, `chown`, `chmod +s`, `mount`, `umount`, `docker`, `kubectl`
- Path traversal outside `/workspace` (including `realpath` resolution check preventing symlink escape attacks when reading/writing files from host).

---

## 5. Honest Limitations of Standard Docker & Production Hardening Path

While the hardened Docker configuration above mitigates user-space breakouts, secret theft, and network exfiltration, **standard Linux containers share the host OS kernel**:

- **Known Limitation:** A zero-day Linux kernel vulnerability in an allowed syscall could theoretically enable container escape onto the worker node.
- **Production Cloud Mitigation Strategy (documented in [ADR-004](./adr/ADR-004-docker-sandbox-and-production-isolation.md) and Phase 10):**
  1. **Dedicated Sandbox Worker Nodes:** Even in basic cloud deployments, run sandbox workloads on isolated worker VMs separate from the `apps/api` control plane and managed Postgres/Redis, with cloud IAM roles holding **zero** cloud permissions.
  2. **Drop-in Runtime Isolation (`gVisor` / `runsc`):** Configure Docker/containerd on Linux worker hosts to use `--runtime=runsc` (`gVisor`), which intercepts application syscalls in a memory-safe user-space kernel without changing our `dockerode` lifecycle interface.
  3. **Hardware-Virtualization MicroVMs (Firecracker / Kata Containers):** For multi-tenant enterprise SaaS deployments, back `SandboxDriver` (an abstract interface in `packages/execution-engine`) with Kata Containers or AWS Firecracker microVMs so every ticket execution receives its own dedicated guest kernel and hardware KVM boundary.
