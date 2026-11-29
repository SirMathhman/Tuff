/* Context switching for the Tuff scheduler example (examples/scheduler).
 *
 * tuff_ctx_init creates a context that starts running `entry` on its own stack;
 * tuff_ctx_switch saves the running context and resumes another one. Windows uses
 * fibers, other systems use ucontext. The stack slice passed by Tuff is not used
 * on Windows (a fiber owns its stack). */
#include <stdint.h>
#include <stdlib.h>

typedef struct { uint64_t len; uint8_t* ptr; } TuffSlice;
typedef struct { uint64_t sp; } TuffContext;
typedef uint8_t (*TuffEntry)(void);

#ifdef _WIN32
#include <windows.h>

static int converted = 0;
static void ensure_fiber(void) {
    if (!converted) {
        ConvertThreadToFiber(NULL);
        converted = 1;
    }
}

static VOID CALLBACK tramp(PVOID p) {
    ((TuffEntry)p)();
    for (;;) { }
}

TuffContext tuff_ctx_init(TuffSlice stack, TuffEntry entry) {
    (void)stack;
    ensure_fiber();
    TuffContext c;
    c.sp = (uint64_t)(uintptr_t)CreateFiber(256 * 1024, tramp, (PVOID)entry);
    return c;
}

uint8_t tuff_ctx_switch(TuffContext* save, const TuffContext* load) {
    ensure_fiber();
    save->sp = (uint64_t)(uintptr_t)GetCurrentFiber();
    SwitchToFiber((PVOID)(uintptr_t)load->sp);
    return 0;
}
#else
#include <ucontext.h>

typedef struct { ucontext_t uc; TuffEntry entry; } Boxed;

static void tramp(void) {
    /* the entry pointer is stashed in a global because makecontext passes ints */
}

static TuffEntry pending_entry;
static void start(void) { pending_entry(); for (;;) { } }

TuffContext tuff_ctx_init(TuffSlice stack, TuffEntry entry) {
    Boxed* b = (Boxed*)malloc(sizeof(Boxed));
    getcontext(&b->uc);
    b->uc.uc_stack.ss_sp = stack.ptr;
    b->uc.uc_stack.ss_size = stack.len;
    b->uc.uc_link = 0;
    b->entry = entry;
    makecontext(&b->uc, (void (*)(void))start, 0);
    TuffContext c;
    c.sp = (uint64_t)(uintptr_t)b;
    return c;
}

uint8_t tuff_ctx_switch(TuffContext* save, const TuffContext* load) {
    Boxed* from = (Boxed*)(uintptr_t)save->sp;
    Boxed* to = (Boxed*)(uintptr_t)load->sp;
    if (!from) {
        from = (Boxed*)malloc(sizeof(Boxed));
        save->sp = (uint64_t)(uintptr_t)from;
    }
    pending_entry = to->entry;
    swapcontext(&from->uc, &to->uc);
    return 0;
}
#endif
