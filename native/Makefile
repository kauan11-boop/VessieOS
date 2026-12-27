SHELL := /bin/sh

NATIVE_DIR := $(abspath $(dir $(lastword $(MAKEFILE_LIST))))
BUILD_DIR := $(NATIVE_DIR)/build
TEMPLATE_DIR := $(BUILD_DIR)/limine-c-template
TEMPLATE_COMMIT := 5daa7902a18067c766adf43a33694985f05e586e
TEMPLATE_URL := https://github.com/Limine-Bootloader/limine-c-template-x86-64.git
ISO := $(BUILD_DIR)/VessieOS-x86_64.iso

.PHONY: all check iso run clean distclean

all: iso

check:
	@command -v git >/dev/null || { echo "missing dependency: git" >&2; exit 1; }
	@command -v make >/dev/null || { echo "missing dependency: make" >&2; exit 1; }
	@command -v curl >/dev/null || { echo "missing dependency: curl" >&2; exit 1; }
	@command -v xorriso >/dev/null || { echo "missing dependency: xorriso" >&2; exit 1; }
	@command -v cc >/dev/null || { echo "missing dependency: C compiler (cc)" >&2; exit 1; }

$(TEMPLATE_DIR)/.git:
	mkdir -p "$(BUILD_DIR)"
	git clone --filter=blob:none "$(TEMPLATE_URL)" "$(TEMPLATE_DIR)"
	git -C "$(TEMPLATE_DIR)" fetch --depth 1 origin "$(TEMPLATE_COMMIT)"
	git -C "$(TEMPLATE_DIR)" checkout --detach "$(TEMPLATE_COMMIT)"

iso: check $(TEMPLATE_DIR)/.git
	git -C "$(TEMPLATE_DIR)" fetch --depth 1 origin "$(TEMPLATE_COMMIT)"
	git -C "$(TEMPLATE_DIR)" checkout --detach "$(TEMPLATE_COMMIT)"
	cp "$(NATIVE_DIR)/kernel/main.c" "$(TEMPLATE_DIR)/kernel/src/main.c"
	cp "$(NATIVE_DIR)/limine.conf" "$(TEMPLATE_DIR)/limine.conf"
	$(MAKE) -C "$(TEMPLATE_DIR)" all
	mkdir -p "$(BUILD_DIR)"
	cp "$(TEMPLATE_DIR)/template.iso" "$(ISO)"
	sha256sum "$(ISO)"

run: iso
	command -v qemu-system-x86_64 >/dev/null || { echo "missing dependency: qemu-system-x86_64" >&2; exit 1; }
	qemu-system-x86_64 -machine q35 -m 1G -cdrom "$(ISO)" -boot d

clean:
	if test -d "$(TEMPLATE_DIR)"; then $(MAKE) -C "$(TEMPLATE_DIR)" clean; fi
	rm -f "$(ISO)"

distclean:
	rm -rf "$(TEMPLATE_DIR)" "$(ISO)"
