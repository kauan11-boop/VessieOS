# VessieOS Native

This directory starts a **separate native x86-64 operating-system target**. It does not replace the React/Vite browser desktop. The browser application and a bootable kernel are different products and must have separate build, runtime, and validation pipelines.

## Current milestone

The first kernel entry is written in freestanding C and uses the Limine boot protocol. It requests the firmware-provided memory map and framebuffer, initializes COM1 serial diagnostics, and paints a minimal VessieOS boot screen.

This is a bootable-kernel foundation, **not yet a complete operating system**. It does not yet provide an allocator, interrupt/exception handling, scheduler, drivers, filesystem, shell, networking, audio, window server, or Windows application compatibility.

Bash is a userspace shell, not a CPU architecture or kernel. The native target is x86-64; Bash can be added later as a userspace program after the process and syscall interfaces exist.

## Build

The build uses the official Limine x86-64 C template pinned to commit `5daa7902a18067c766adf43a33694985f05e586e`. The bootstrap downloads that source into the ignored `native/build/` directory and places the VessieOS kernel entry and boot configuration into it.

Required host tools:
- GNU make
- Git and curl
- A GNU-compatible x86-64 C toolchain (GCC or Clang/LLVM)
- xorriso
- QEMU, only for `make run`

On a Debian/Ubuntu build host, the usual packages include `build-essential git curl xorriso qemu-system-x86`. The pinned template obtains its own freestanding headers, Limine protocol headers, and build helper.

From the repository root:

```sh
make -C native check
make -C native iso
make -C native run
```

The ISO is generated at `native/build/VessieOS-x86_64.iso`; the build prints its SHA-256 checksum.

## Validation status

- Source and build bootstrap added to the repository.
- The template source commit is pinned.
- The ISO has **not yet been built or boot-tested in this ChatGPT session**. Do not treat the presence of the Makefile as proof of a successful image.
- The template's own ISO recipe downloads its Limine binary bundle from its upstream release endpoint. Pinning and checksum-verifying that binary bundle is a follow-up hardening task before claiming fully reproducible builds.

## Architecture milestones

1. Bootable x86-64 kernel entry, serial output, framebuffer and memory-map requests.
2. CPU exceptions, IDT/GDT validation, timer and physical memory allocator.
3. Virtual memory, heap, PCI enumeration and device abstractions.
4. Scheduler, processes, system-call ABI and executable loader.
5. Storage, filesystem, init process and shell.
6. Networking, audio, graphics compositor and desktop.
7. Compatibility layers, each scoped and tested against explicit APIs and binaries.

A milestone is complete only after its build and boot tests pass in CI and its behavior is demonstrated in a clean virtual machine.
