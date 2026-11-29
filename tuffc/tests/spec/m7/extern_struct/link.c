#include <stdint.h>
typedef struct { int32_t f0; int32_t f1; } Pt;
Pt mk(int32_t a, int32_t b) { Pt p = {a, b}; return p; }
