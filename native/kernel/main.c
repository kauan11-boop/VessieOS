#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdnoreturn.h>
#include <limine.h>

__attribute__((used, section(".limine_requests")))
static volatile uint64_t limine_base_revision[] = LIMINE_BASE_REVISION(6);

__attribute__((used, section(".limine_requests")))
static volatile struct limine_framebuffer_request framebuffer_request = {
    .id = LIMINE_FRAMEBUFFER_REQUEST_ID,
    .revision = 0
};

__attribute__((used, section(".limine_requests")))
static volatile struct limine_memmap_request memory_map_request = {
    .id = LIMINE_MEMMAP_REQUEST_ID,
    .revision = 0
};

__attribute__((used, section(".limine_requests_start")))
static volatile uint64_t requests_start[] = LIMINE_REQUESTS_START_MARKER;

__attribute__((used, section(".limine_requests_end")))
static volatile uint64_t requests_end[] = LIMINE_REQUESTS_END_MARKER;

static inline void outb(uint16_t port, uint8_t value) {
    __asm__ volatile ("outb %0, %1" : : "a"(value), "Nd"(port));
}

static inline uint8_t inb(uint16_t port) {
    uint8_t value;
    __asm__ volatile ("inb %1, %0" : "=a"(value) : "Nd"(port));
    return value;
}

static void serial_init(void) {
    outb(0x3F8 + 1, 0x00);
    outb(0x3F8 + 3, 0x80);
    outb(0x3F8 + 0, 0x01);
    outb(0x3F8 + 1, 0x00);
    outb(0x3F8 + 3, 0x03);
    outb(0x3F8 + 2, 0xC7);
    outb(0x3F8 + 4, 0x0B);
}

static void serial_write(const char *text) {
    while (*text) {
        for (uint32_t spin = 0; spin < 1000000 && (inb(0x3F8 + 5) & 0x20) == 0; spin++) {
            __asm__ volatile ("pause");
        }
        outb(0x3F8, (uint8_t)*text++);
    }
}

static noreturn void halt_forever(void) {
    for (;;) {
        __asm__ volatile ("cli; hlt" ::: "memory");
    }
}

static uint32_t channel(uint8_t value, uint8_t bits, uint8_t shift) {
    if (bits == 0) return 0;
    const uint64_t max = ((uint64_t)1 << bits) - 1;
    return (uint32_t)(((uint64_t)value * max / 255) << shift);
}

static uint32_t rgb(struct limine_framebuffer *fb, uint8_t r, uint8_t g, uint8_t b) {
    return channel(r, fb->red_mask_size, fb->red_mask_shift)
         | channel(g, fb->green_mask_size, fb->green_mask_shift)
         | channel(b, fb->blue_mask_size, fb->blue_mask_shift);
}

static void rect(struct limine_framebuffer *fb, size_t x, size_t y, size_t w, size_t h, uint32_t color) {
    if (x >= fb->width || y >= fb->height) return;
    if (w > fb->width - x) w = fb->width - x;
    if (h > fb->height - y) h = fb->height - y;
    volatile uint32_t *pixels = (volatile uint32_t *)fb->address;
    const size_t stride = fb->pitch / sizeof(uint32_t);
    for (size_t row = y; row < y + h; row++) {
        for (size_t col = x; col < x + w; col++) {
            pixels[row * stride + col] = color;
        }
    }
}

static void draw_boot_screen(struct limine_framebuffer *fb) {
    if (fb->memory_model != LIMINE_FRAMEBUFFER_RGB || fb->bpp != 32) return;

    rect(fb, 0, 0, fb->width, fb->height, rgb(fb, 10, 14, 25));
    rect(fb, 0, 0, fb->width, 52, rgb(fb, 18, 27, 48));

    const size_t cx = fb->width / 2;
    const size_t cy = fb->height / 2;
    const size_t unit = fb->height < 600 ? 8 : 12;

    rect(fb, cx - unit * 4, cy - unit * 3, unit, unit * 6, rgb(fb, 108, 92, 231));
    rect(fb, cx - unit * 3, cy + unit * 2, unit, unit, rgb(fb, 108, 92, 231));
    rect(fb, cx - unit * 2, cy + unit, unit, unit, rgb(fb, 108, 92, 231));
    rect(fb, cx - unit, cy, unit, unit, rgb(fb, 108, 92, 231));
    rect(fb, cx, cy + unit, unit, unit, rgb(fb, 108, 92, 231));
    rect(fb, cx + unit, cy + unit * 2, unit, unit, rgb(fb, 108, 92, 231));
    rect(fb, cx + unit * 2, cy - unit * 3, unit, unit * 6, rgb(fb, 108, 92, 231));

    rect(fb, cx - unit * 5, cy + unit * 5, unit * 10, 3, rgb(fb, 55, 65, 92));
    rect(fb, cx - unit * 5, cy + unit * 5, unit * 7, 3, rgb(fb, 65, 205, 160));
}

void kmain(void) {
    serial_init();
    serial_write("\r\n[VessieOS Native] kernel entry reached\r\n");

    if (!LIMINE_BASE_REVISION_SUPPORTED(limine_base_revision)) {
        serial_write("[VessieOS Native] ERROR: unsupported Limine base revision\r\n");
        halt_forever();
    }

    if (memory_map_request.response == NULL) {
        serial_write("[VessieOS Native] ERROR: memory map response missing\r\n");
        halt_forever();
    }

    serial_write("[VessieOS Native] memory map received\r\n");

    if (framebuffer_request.response == NULL ||
        framebuffer_request.response->framebuffer_count == 0) {
        serial_write("[VessieOS Native] ERROR: framebuffer unavailable\r\n");
        halt_forever();
    }

    struct limine_framebuffer *fb = framebuffer_request.response->framebuffers[0];
    draw_boot_screen(fb);

    serial_write("[VessieOS Native] framebuffer initialized; kernel foundation online\r\n");
    serial_write("[VessieOS Native] next: physical memory manager, IDT, timer and scheduler\r\n");

    halt_forever();
}
