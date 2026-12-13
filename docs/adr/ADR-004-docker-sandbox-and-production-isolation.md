# ADR-004: Hardened Ephemeral Docker Sandboxes in MVP with `SandboxDriver` Path to gVisor/MicroVMs

- **Status:** Accepted
- **Date:** 2026-12-13

## Context
Executing `build`, `eslint`, `tsc`, `vitest`, and `playwright` on target repositories involves running untrusted third-party and AI-modified code. In local development (macOS / Linux workstation), the isolation mechanism must run out-of-the-box without requiring bare-metal KVM nested virtualization on Apple Silicon laptops, while cloud production later requires stronger multi-tenant kernel isolation.

## Decision
1. Define an abstract `SandboxDriver` interface in `packages/execution-engine`.
2. For MVP / local runtime, implement `DockerodeSandboxDriver` using hardened ephemeral containers: non-root UID `10001`, `--cap-drop=ALL`, `no-new-privileges`, custom `seccomp`, read-only rootfs, CPU/RAM/PID/timeout caps, **no Docker socket mount**, **zero host secrets**, argument-array command allowlist, and **`NetworkMode: none`** during code edit, build, lint, test, and SAST execution.
3. For cloud production (Phase 10), run sandboxes on dedicated execution-plane nodes separated from the control plane and swap/configure the runtime to **`gVisor` (`runsc`)** or **Firecracker / Kata microVMs**.

## Alternatives Considered
1. **Running commands in a temporary host directory (`child_process.spawn`):** Rejected immediately—unacceptable host RCE and credential theft risk.
2. **Requiring Firecracker KVM on Day 1 local dev:** Rejected because Firecracker requires Linux `/dev/kvm` and breaks local macOS developer ergonomics.

## Consequences
- **Positive:** Immediate strong user-space, filesystem, secret, and network isolation on every developer laptop; zero code changes in agents or orchestrator when upgrading cloud workers to `gVisor` or Firecracker.
- **Negative:** Standard local Docker shares the host Linux VM kernel (documented transparently in `SANDBOX-EXECUTION-POLICY.md`).
