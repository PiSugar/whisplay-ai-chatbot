// Lyra ARMhf, Debian bookworm glibc. Build for both time32 and time64.
// Only preload in the checkpoint browser, never in the kiosk or CRIU.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdint.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#if !defined(__arm__) || !defined(__GLIBC__)
#error "Requires the Lyra ARMhf glibc runtime"
#endif

#ifdef _TIME_BITS
#define REAL(f) "__" #f "64"
#define SLEEP "__clock_nanosleep_time64"
extern const volatile uint32_t *offset;
#else
#define REAL(f) #f
#define SLEEP "clock_nanosleep"
__attribute__((visibility("hidden"))) const volatile uint32_t *offset;

// CRIU reopens this mapping from disk. The helper writes it before restore.
// New Chromium subprocesses open the same file on exec.
__attribute__((constructor(101))) static void setup(void) {
    int fd = open("/var/lib/whisplay-chromium/offset", O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    struct stat st;
    if (fd < 0 || fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_size != 4096 ||
            st.st_uid != 0 || (st.st_mode & 022))
        _exit(124);
    void *p = mmap(NULL, 4096, PROT_READ, MAP_SHARED, fd, 0);
    close(fd);
    if (p == MAP_FAILED) _exit(125);
    offset = p;
}
#endif

static inline time_t delta(clockid_t id) {
    if (offset && (id == CLOCK_MONOTONIC || id == CLOCK_MONOTONIC_COARSE || id == CLOCK_BOOTTIME))
        return *offset;
    return 0;
}

// A wrapper may be called before constructors run or by several threads.
#define LOAD(f, symbol) \
    static __typeof__(&f) cached; \
    __typeof__(&f) real = __atomic_load_n(&cached, __ATOMIC_ACQUIRE); \
    if (!real) { \
        real = dlsym(RTLD_NEXT, symbol); \
        if (!real) _exit(126); \
        __atomic_store_n(&cached, real, __ATOMIC_RELEASE); \
    }

int clock_gettime(clockid_t id, struct timespec *ts) {
    LOAD(clock_gettime, REAL(clock_gettime));
    int rc = real(id, ts);
    if (!rc) ts->tv_sec += delta(id);
    return rc;
}

// Convert absolute deadlines back to kernel time. Relative waits stay unchanged.
int pthread_cond_timedwait(pthread_cond_t *cond, pthread_mutex_t *mutex,
                           const struct timespec *deadline) {
    LOAD(pthread_cond_timedwait, REAL(pthread_cond_timedwait));
    struct timespec t = *deadline;
    // glibc NPTL __wrefs bit 1 selects CLOCK_MONOTONIC.
    if (__atomic_load_n(&cond->__data.__wrefs, __ATOMIC_RELAXED) & 2)
        t.tv_sec -= delta(CLOCK_MONOTONIC);
    return real(cond, mutex, &t);
}

int pthread_cond_clockwait(pthread_cond_t *cond, pthread_mutex_t *mutex,
                           clockid_t id, const struct timespec *deadline) {
    LOAD(pthread_cond_clockwait, REAL(pthread_cond_clockwait));
    struct timespec t = *deadline;
    t.tv_sec -= delta(id);
    return real(cond, mutex, id, &t);
}

int clock_nanosleep(clockid_t id, int flags, const struct timespec *req, struct timespec *rem) {
    LOAD(clock_nanosleep, SLEEP);
    if (!(flags & TIMER_ABSTIME)) return real(id, flags, req, rem);
    struct timespec t = *req;
    t.tv_sec -= delta(id);
    return real(id, flags, &t, rem);
}
