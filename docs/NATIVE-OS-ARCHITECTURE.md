# VessieOS Native — Architecture Decision and Migration Plan

**Status:** Proposed; implementation not started  
**Date:** 2026-12-27  
**Branch:** `architecture/native-vessieos-foundation`

## 1. Decision

Do not attempt to turn the existing Vite `dist/` directory into a bootable operating-system image. The current VessieOS is a browser-hosted desktop and executable-compatibility runtime. A bootable ISO is a different deliverable with a kernel, boot protocol, memory and interrupt management, device drivers, storage, process model, userspace, and an image-generation pipeline.

Preserve the existing web product while creating a separately buildable native operating-system target in the same repository. Share specifications, assets, protocol definitions, and tests only where the boundary is explicit. Do not pretend that browser APIs or the current PE interpreter are a native kernel.

## 2. Verified current repository facts

- The web application is React 19 + TypeScript + Vite 6.
- `package.json` exposes `dev`, `build`, `preview`, `typecheck`, and a Node-based `test` suite.
- `npm run build` runs TypeScript build mode and then Vite. This is a development/CI/release build step, not something that should be run by the browser when a user opens the deployed static application.
- `src/main.tsx` selects the web desktop, emulator frame, or OAuth callback.
- `src/apps/EmulatorExe.tsx` is the UI for the browser executable runtime.
- `Web Assembly/Biblioteca/` contains the PE loader, CPU/runtime components, and RetroTick integration.
- `vite.config.ts` builds `index.html` and `emu.html` as separate web entry points.
- `.github/workflows/ci.yml` runs typecheck, tests, build, and artifact checks on Node 20 and 22.
- The latest Actions run inspected during this audit completed successfully. This confirms that the CI gates passed for that commit; it does not prove that every application, executable, renderer, or device path works in a real browser.
- The defect registry documents remaining limitations, including incomplete graphics APIs, CPU instruction coverage, architectural duplication, and browser-level validation gaps.

## 3. Terminology and technical correction

- **x86-64** is a CPU instruction-set architecture.
- **Bash** is a command interpreter and can be included in a Unix-like userspace; it is not a CPU architecture or a kernel.
- **ISO** is a disc-image/container format. Creating an ISO does not itself create an operating system.
- **Vite dist** is a web deployment artifact, not a bootable disk image.
- **QEMU** may be used as a test harness for a native image, but it is not the operating system and is not a required product runtime.

## 4. Target architecture

Keep two explicit products:

### A. VessieOS Web

Retain the current React/Vite desktop and browser runtime. Fix its defects independently. A normal user launch must load prebuilt static assets; compilation belongs in CI or a release pipeline. Runtime diagnostics must distinguish asset-loading errors, app initialization errors, guest-loader errors, guest CPU faults, and renderer failures.

### B. VessieOS Native

Create a separate native target under a dedicated directory (proposed: `native/`) with its own build system and tests. Initial target: x86-64, with a documented boot protocol and a reproducible bootable ISO artifact.

Required layers, in dependency order:

1. Boot and image pipeline: pinned bootloader/toolchain, reproducible ISO generation, checksums, and boot smoke tests.
2. Kernel foundation: entry point, CPU mode assumptions, GDT/IDT, exception handling, interrupt controller, physical memory map, page allocator, virtual memory, and serial diagnostics.
3. Platform drivers: timer, keyboard, framebuffer or graphics mode, PCI enumeration, block-device interface, and storage filesystem.
4. Runtime and process model: scheduler, address spaces, executable loader, system-call ABI, handles, and process lifecycle.
5. Userspace: init/service manager, shell, core utilities, and an application/runtime contract.
6. Desktop and applications: compositor/window server, input, audio, networking, and application SDK.
7. Compatibility: only after stable native APIs exist, define a deliberate Win32/PE compatibility scope. Do not label partial stubs as broad Windows application support.

## 5. Engineering phases and exit criteria

### Phase 0 — Baseline and regression inventory
- Capture the current main commit and CI status.
- Run all existing tests and typecheck in a reproducible environment.
- Inventory every application entry point and classify launch failures by root cause.
- Build a minimal real-browser smoke suite for desktop boot, app open/close, persistence, and emulator launch.
- Do not mark an application fixed based solely on a successful TypeScript build.

**Exit:** reproducible baseline report with exact failing tests, logs, browser/runtime versions, and affected paths.

### Phase 1 — Web startup and app lifecycle reliability
- Trace the path from static entry asset to React root, app registry, window manager, app mount, and app-specific initialization.
- Ensure no production startup path invokes Vite or TypeScript compilation.
- Add structured error boundaries and correlated diagnostics per app/window.
- Make app launch failures isolated: one broken app must not take down the desktop or unrelated apps.
- Audit lazy imports, asset base paths, worker/WASM URLs, iframe messaging, and deployment headers.
- Add integration tests for every registered app's mount/unmount contract.

**Exit:** all registered apps either pass launch smoke tests or show a precise, actionable unsupported/dependency error; no silent failures.

### Phase 2 — Emulator and rendering reliability
- Trace file selection → format detection → backend selection → guest load → guest entry point → CPU scheduling → guest API calls → frame presentation.
- Reproduce and fix the active critical defect registry items before broadening compatibility.
- Add bounded resource accounting for guest memory, instruction execution, logs, and VFS.
- Separate guest execution state from renderer state. A running CPU must not be reported as a rendered game.
- Implement explicit renderer capability negotiation and return honest unsupported results for unimplemented graphics paths.
- Add browser E2E tests with deterministic synthetic guests, followed by a small licensed test corpus.
- Keep real-game compatibility claims tied to repeatable test evidence.

**Exit:** each supported test guest reaches a documented outcome, renders when its graphics path is supported, and shuts down cleanly without leaking sessions or freezing the host.

### Phase 3 — Native bootable foundation
- Add `native/README.md`, toolchain lock/pinning, build scripts, linker layout, boot entry, serial output, and ISO generation.
- Start with a minimal x86-64 kernel that boots and prints a version/build identifier.
- Add automated ISO boot smoke tests in CI using a virtual machine only as a test harness.
- Keep generated images out of source control unless the release policy explicitly requires them.

**Exit:** CI produces a checksummed ISO and boots it in a clean VM to a deterministic kernel-ready marker.

### Phase 4 — Native platform and userspace
- Implement memory management, interrupts, timer, input, storage, filesystem, scheduler, system calls, init, and shell incrementally.
- Add a test per subsystem and a boot-to-shell integration test.
- Add a desktop only after the kernel, driver, and userspace contracts are stable.

**Exit:** the ISO boots into a usable native shell, runs multiple user processes, reads/writes persistent storage, and recovers from tested process faults.

### Phase 5 — Compatibility and distribution
- Define compatibility targets per API and executable format.
- Implement APIs against documented ABI contracts; unsupported calls must fail explicitly.
- Build signed/versioned release artifacts, checksums, installation/recovery documentation, and upgrade tests.

**Exit:** published compatibility matrix is backed by repeatable tests; ISO release can be rebuilt from a clean checkout.

## 6. Non-negotiable implementation rules

- Inspect before editing; preserve working behavior and existing user data.
- No mass deletion, wholesale rewrite, or replacement of the current web product to simulate progress.
- No fabricated APIs, drivers, test results, supported games, or hardware claims.
- No empty placeholder modules advertised as implemented subsystems.
- Every code change must identify affected files, rationale, dependencies, tests run, test results, and remaining limitations.
- Use a feature branch and reviewable pull requests; do not force-push or overwrite the default branch.
- Do not claim the whole operating system is complete when only one layer or milestone passes.
- Keep the web product deployable while native work is developed independently.

## 7. Current known blockers and unverified areas

- The defect registry itself records missing browser-level verification for several DOS/RetroTick input, video, and audio paths.
- The registry records incomplete D3D/GDI behavior and remaining CPU instruction coverage.
- The registry records architectural duplication in CPU, PE parsing, HLE, and filesystem layers.
- A Unity-related guest startup failure is still marked as under diagnosis in the inspected registry.
- The latest green CI run does not include a full real-browser compatibility matrix or bootable native ISO test.

## 8. Immediate next implementation sequence

1. Reproduce the current web baseline in a clean checkout and retain logs/artifacts.
2. Add browser-level smoke coverage for the desktop and every registered application.
3. Fix the highest-severity reproducible startup and rendering defects, one root cause per change.
4. Add the isolated native build/boot skeleton and CI artifact test without changing the web build.
5. Expand kernel functionality only when the preceding milestone has repeatable evidence.

This document is an architecture decision and execution contract, not a claim that the native kernel, ISO, or application compatibility has already been implemented.
