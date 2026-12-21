"""Native PWM for a single GPIO line already requested through gpiod v2."""

import ctypes
import os
from pathlib import Path


class NativePWM:
    def __init__(self, fd, frequency=250, stop_value=1):
        self._library = ctypes.CDLL(str(Path(__file__).with_name("libwhisplay_pwm.so")))
        self._library.whisplay_pwm_create.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_int]
        self._library.whisplay_pwm_create.restype = ctypes.c_void_p
        self._library.whisplay_pwm_start.argtypes = [ctypes.c_void_p, ctypes.c_double]
        self._library.whisplay_pwm_start.restype = ctypes.c_int
        self._library.whisplay_pwm_set_duty.argtypes = [ctypes.c_void_p, ctypes.c_double]
        self._library.whisplay_pwm_set_duty.restype = ctypes.c_int
        self._library.whisplay_pwm_destroy.argtypes = [ctypes.c_void_p]
        self._library.whisplay_pwm_destroy.restype = None
        self._handle = self._library.whisplay_pwm_create(fd, frequency, stop_value)
        if not self._handle:
            raise RuntimeError("Could not initialize native backlight PWM")

    def start(self, duty_cycle=0):
        result = self._library.whisplay_pwm_start(self._handle, float(duty_cycle))
        if result:
            raise OSError(result, os.strerror(result))

    def ChangeDutyCycle(self, duty_cycle):
        result = self._library.whisplay_pwm_set_duty(self._handle, float(duty_cycle))
        if result:
            raise OSError(result, os.strerror(result))

    def stop(self):
        if self._handle:
            self._library.whisplay_pwm_destroy(self._handle)
            self._handle = None
