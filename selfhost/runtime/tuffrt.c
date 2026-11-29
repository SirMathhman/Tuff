/* Runtime for the self-hosted Tuff compiler: files, standard streams, argv,
 * processes. Every function is bound in selfhost/common/std/sys.tuff with a
 * Tuff signature that is safe by construction (results are always valid slices;
 * failures return empty slices or error codes, never invalid pointers). */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { uint64_t len; uint8_t* ptr; } TuffSlice;

static int g_argc = 0;
static char** g_argv = 0;

/* The generated program's `main` has no parameters; the Windows/Unix C runtimes
 * expose the command line through these accessors instead. */
#ifdef _WIN32
#include <windows.h>
static void ensure_args(void) {
    if (g_argv) return;
    g_argc = __argc;
    g_argv = __argv;
}
#else
extern char** environ;
static void ensure_args(void) {
    if (g_argv) return;
    /* no portable way without main's arguments: read /proc/self/cmdline */
    FILE* f = fopen("/proc/self/cmdline", "rb");
    static char buf[1 << 16];
    static char* argv_store[1024];
    size_t n = f ? fread(buf, 1, sizeof(buf) - 1, f) : 0;
    if (f) fclose(f);
    buf[n] = 0;
    int c = 0;
    size_t i = 0;
    while (i < n && c < 1023) {
        argv_store[c++] = buf + i;
        i += strlen(buf + i) + 1;
    }
    g_argc = c;
    g_argv = argv_store;
}
#endif

static TuffSlice empty_slice(void) {
    TuffSlice s;
    s.len = 0;
    s.ptr = (uint8_t*)calloc(1, 1);
    return s;
}

static TuffSlice copy_bytes(const uint8_t* p, uint64_t n) {
    TuffSlice s;
    s.len = n;
    s.ptr = (uint8_t*)calloc(n ? n : 1, 1);
    if (n) memcpy(s.ptr, p, n);
    return s;
}

/* Reads a whole file; an unreadable file yields an empty slice. */
TuffSlice tuff_read_file(TuffSlice path) {
    char* p = (char*)calloc(path.len + 1, 1);
    memcpy(p, path.ptr, path.len);
    FILE* f = fopen(p, "rb");
    free(p);
    if (!f) return empty_slice();
    fseek(f, 0, SEEK_END);
    long n = ftell(f);
    fseek(f, 0, SEEK_SET);
    if (n < 0) {
        fclose(f);
        return empty_slice();
    }
    TuffSlice s;
    s.len = (uint64_t)n;
    s.ptr = (uint8_t*)calloc(s.len ? s.len : 1, 1);
    size_t got = s.len ? fread(s.ptr, 1, s.len, f) : 0;
    fclose(f);
    s.len = got;
    return s;
}

/* Returns 1 on success. */
uint8_t tuff_write_file(TuffSlice path, TuffSlice data) {
    char* p = (char*)calloc(path.len + 1, 1);
    memcpy(p, path.ptr, path.len);
    FILE* f = fopen(p, "wb");
    free(p);
    if (!f) return 0;
    size_t put = data.len ? fwrite(data.ptr, 1, data.len, f) : 0;
    fclose(f);
    return put == data.len;
}

uint8_t tuff_file_exists(TuffSlice path) {
    char* p = (char*)calloc(path.len + 1, 1);
    memcpy(p, path.ptr, path.len);
    FILE* f = fopen(p, "rb");
    free(p);
    if (f) fclose(f);
    return f != 0;
}

uint8_t tuff_write_stdout(TuffSlice data) {
    if (data.len) fwrite(data.ptr, 1, data.len, stdout);
    fflush(stdout);
    return 0;
}

uint8_t tuff_write_stderr(TuffSlice data) {
    if (data.len) fwrite(data.ptr, 1, data.len, stderr);
    fflush(stderr);
    return 0;
}

uint64_t tuff_arg_count(void) {
    ensure_args();
    return (uint64_t)g_argc;
}

/* The i-th command-line argument, or an empty slice when out of range. */
TuffSlice tuff_arg(uint64_t i) {
    ensure_args();
    if (i >= (uint64_t)g_argc) return empty_slice();
    return copy_bytes((const uint8_t*)g_argv[i], strlen(g_argv[i]));
}

int32_t tuff_run_command(TuffSlice cmd) {
    char* p = (char*)calloc(cmd.len + 1, 1);
    memcpy(p, cmd.ptr, cmd.len);
    int r = system(p);
    free(p);
    return r;
}

uint8_t tuff_exit(int32_t code) {
    exit(code);
    return 0;
}
