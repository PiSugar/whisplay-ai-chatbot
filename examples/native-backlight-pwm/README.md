# Native backlight PWM experiment for Whisplay HAT

The classic Whisplay HAT on Raspberry Pi Zero 2 W uses GPIO15 for its active-low LCD backlight. On the tested unit the Python software PWM produced visible flickering at 25% and especially 10% brightness.

This companion change is for the separate [PiSugar/Whisplay](https://github.com/PiSugar/Whisplay) driver repository. A C++ worker uses the existing single-line gpiod v2 request's file descriptor and the GPIO v2 set-values ioctl. It does not request a second GPIO line or require a Python callback for each PWM edge. The backlight runs at 250 Hz and constant 0% or 100% duty waits for a setting change instead of polling. The original Python PWM remains a fallback if the native library is unavailable.

## Build and apply on the Pi

This patch was prepared against a locally modified `runtime/whisplay.py` with blob ID `d6ab6df74a44b9073e012ffcbcc2c8df60a82739`, originally based on driver commit `736975188ebbe146d319e450aad19c218a310611`. The preceding button event dispatch adjustment is included as `whisplay-button-queue.patch`. It queues physical GPIO transitions so slow daemon callbacks cannot block polling. Review both patches before applying them to a different driver revision.

```sh
g++ -std=c++17 -O2 -pthread -shared -fPIC native_pwm.cpp -o libwhisplay_pwm.so
g++ -std=c++17 -O2 -pthread test_native_pwm.cpp -o test_pwm
./test_pwm
```

In the matching driver checkout, apply `whisplay-button-queue.patch` first if the queue adjustment is absent, then apply `whisplay-backlight.patch` to `runtime/whisplay.py` and copy `native_pwm.py` and the Pi-built `libwhisplay_pwm.so` into `runtime/`. Restart the Whisplay daemon using the normal service management procedure. Its log should contain `Native GPIO PWM enabled at 250 Hz`.

The chatbot still controls requested brightness using its usual display messages. This change only changes how the driver generates the backlight PWM.

## Validation

The mock-output C++ test on Raspberry Pi Zero 2 W passed constant output, duty changes, pulse generation and safe stopping. At nominal 250 Hz and 10% active-low brightness, 144 measured low intervals had a median of 472 µs and a 95th percentile of 480 µs. These are software timing measurements from the test callback, not oscilloscope measurements of GPIO.

The user confirmed visually that the real LCD was stable and the 10% idle level was suitable. Subsequent live voice tests changed conversation brightness and opened the camera at 100%. The daemon's sampled CPU usage was about 5.8% after the native change versus about 17.7% during the earlier software dimming. These were short process-CPU samples, not a battery life or power measurement. Other hardware platforms and driver versions were not tested.
