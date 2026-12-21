#include <algorithm>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cerrno>
#include <functional>
#include <linux/gpio.h>
#include <mutex>
#include <new>
#include <sys/ioctl.h>
#include <thread>
#include <unistd.h>
#include <utility>

class PwmLoop {
public:
    using Writer = std::function<int(bool)>;

    PwmLoop(Writer writer, int frequency, bool stopValue)
        : writer_(std::move(writer)), period_(1.0 / frequency), stopValue_(stopValue) {}

    ~PwmLoop() { stop(); }

    int start(double duty) {
        std::lock_guard<std::mutex> guard(mutex_);
        if (!std::isfinite(duty)) return EINVAL;
        if (worker_.joinable()) return EBUSY;
        duty_ = std::clamp(duty, 0.0, 100.0);
        error_ = writer_(duty_ > 0.0);
        if (error_ != 0) return error_;
        running_ = true;
        try {
            worker_ = std::thread(&PwmLoop::run, this);
        } catch (...) {
            running_ = false;
            writer_(stopValue_);
            return EAGAIN;
        }
        return 0;
    }

    int setDuty(double duty) {
        std::lock_guard<std::mutex> guard(mutex_);
        if (!std::isfinite(duty)) return EINVAL;
        if (!running_) return error_ != 0 ? error_ : EINVAL;
        const double next = std::clamp(duty, 0.0, 100.0);
        if (next != duty_) {
            duty_ = next;
            ++revision_;
            changed_.notify_one();
        }
        return 0;
    }

    void stop() {
        {
            std::lock_guard<std::mutex> guard(mutex_);
            if (!worker_.joinable()) return;
            running_ = false;
            changed_.notify_all();
        }
        worker_.join();
        writer_(stopValue_);
    }

private:
    using Clock = std::chrono::steady_clock;
    using Seconds = std::chrono::duration<double>;

    bool write(bool value) {
        error_ = writer_(value);
        if (error_ != 0) running_ = false;
        return running_;
    }

    void run() {
        std::unique_lock<std::mutex> lock(mutex_);
        while (running_) {
            const auto revision = revision_;
            const auto interrupted = [&] { return !running_ || revision != revision_; };
            const double duty = duty_;
            if (duty <= 0.0 || duty >= 100.0) {
                if (!write(duty >= 100.0)) break;
                changed_.wait(lock, interrupted);
                continue;
            }
            if (!write(true)) break;
            if (changed_.wait_until(lock, Clock::now() + period_ * (duty / 100.0), interrupted)) continue;
            if (!write(false)) break;
            changed_.wait_until(lock, Clock::now() + period_ * (1.0 - duty / 100.0), interrupted);
        }
    }

    Writer writer_;
    Seconds period_;
    bool stopValue_;
    std::mutex mutex_;
    std::condition_variable changed_;
    std::thread worker_;
    bool running_ = false;
    double duty_ = 0.0;
    unsigned long revision_ = 0;
    int error_ = 0;
};

struct GpioPwm {
    int fd;
    PwmLoop loop;

    GpioPwm(int lineFd, int frequency, bool stopValue)
        : fd(lineFd), loop([this](bool value) {
            gpio_v2_line_values values{};
            values.mask = 1;
            values.bits = value ? 1 : 0;
            return ioctl(fd, GPIO_V2_LINE_SET_VALUES_IOCTL, &values) == 0 ? 0 : errno;
        }, frequency, stopValue) {}

    ~GpioPwm() { loop.stop(); close(fd); }
};

extern "C" void* whisplay_pwm_create(int fd, int frequency, int stopValue) {
    if (frequency <= 0 || frequency > 2000) return nullptr;
    const int duplicate = dup(fd);
    if (duplicate < 0) return nullptr;
    try { return new GpioPwm(duplicate, frequency, stopValue != 0); }
    catch (...) { close(duplicate); return nullptr; }
}

extern "C" int whisplay_pwm_start(void* handle, double duty) {
    return handle ? static_cast<GpioPwm*>(handle)->loop.start(duty) : EINVAL;
}

extern "C" int whisplay_pwm_set_duty(void* handle, double duty) {
    return handle ? static_cast<GpioPwm*>(handle)->loop.setDuty(duty) : EINVAL;
}

extern "C" void whisplay_pwm_destroy(void* handle) {
    delete static_cast<GpioPwm*>(handle);
}
