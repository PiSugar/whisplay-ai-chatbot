#include "native_pwm.cpp"
#include <cassert>
#include <iostream>
#include <vector>

using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;

int main() {
    std::mutex samplesMutex;
    std::vector<std::pair<Clock::time_point, bool>> samples;
    PwmLoop pwm([&](bool value) {
        std::lock_guard<std::mutex> guard(samplesMutex);
        samples.emplace_back(Clock::now(), value);
        return 0;
    }, 250, true);

    assert(pwm.start(100) == 0);
    std::this_thread::sleep_for(100ms);
    {
        std::lock_guard<std::mutex> guard(samplesMutex);
        assert(samples.size() <= 2);
    }
    assert(pwm.setDuty(90) == 0);
    std::this_thread::sleep_for(600ms);
    assert(pwm.setDuty(0) == 0);
    std::this_thread::sleep_for(100ms);
    std::vector<double> lowLengths;
    size_t count;
    {
        std::lock_guard<std::mutex> guard(samplesMutex);
        count = samples.size();
        assert(samples.back().second == false);
        for (size_t i = 1; i < samples.size(); ++i) {
            if (!samples[i-1].second && samples[i].second) {
                lowLengths.push_back(std::chrono::duration<double, std::micro>(samples[i].first - samples[i-1].first).count());
            }
        }
    }
    std::this_thread::sleep_for(100ms);
    {
        std::lock_guard<std::mutex> guard(samplesMutex);
        assert(samples.size() == count);
    }
    assert(lowLengths.size() > 50);
    std::sort(lowLengths.begin(), lowLengths.end());
    std::cout << "250 Hz, 10% active-low brightness: " << lowLengths.size()
              << " pulses, median " << lowLengths[lowLengths.size()/2]
              << " us, p95 " << lowLengths[lowLengths.size()*95/100] << " us\n";
    pwm.stop();
    assert(samples.back().second == true);
    std::cout << "PASS constant output, duty changes, PWM pulses and safe stop\n";
}
