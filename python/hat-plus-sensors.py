#!/usr/bin/env python3
"""Read the Whisplay HAT+ motion sensors while the runtime holds the stream."""

import json
import select
import struct
import sys
import time

BUS = 1
GYRO = 0x6B
MAGNETOMETER = 0x2C
SAMPLE_INTERVAL = 0.05


def setup(bus, address, identity, registers):
    try:
        if bus.read_byte_data(address, 0x00) != identity:
            return None
        previous = [(reg, bus.read_byte_data(address, reg)) for reg, _ in registers]
    except OSError:
        return None
    try:
        for reg, value in registers:
            bus.write_byte_data(address, reg, value)
            if address == MAGNETOMETER:
                time.sleep(0.01)
    except OSError:
        restore(bus, address, previous)
        return None
    return previous


def restore(bus, address, registers):
    for reg, value in reversed(registers):
        try:
            bus.write_byte_data(address, reg, value)
        except OSError:
            pass


def vector(bus, address, register, convert):
    try:
        raw = bytes(bus.read_i2c_block_data(address, register, 6))
        return dict(zip(("x", "y", "z"), convert(*struct.unpack("<hhh", raw))))
    except (OSError, struct.error):
        return None


def main():
    try:
        from smbus2 import SMBus
    except ImportError:
        from smbus import SMBus

    bus = SMBus(BUS)
    try:
        gyro = setup(bus, GYRO, 0x05, [(0x02, 0x60), (0x04, 0x45), (0x08, 0x02)]) if sys.argv[1] == "1" else None
        mag = setup(bus, MAGNETOMETER, 0x80, [(0x0D, 0x40), (0x29, 0x06), (0x0A, 0xCF), (0x0B, 0x08)]) if sys.argv[2] == "1" else None
        try:
            # A readable stdin means the owner closed the pipe. Restore settings
            # before another application can start a new sensor stream.
            while not select.select([sys.stdin], [], [], SAMPLE_INTERVAL)[0]:
                sample = {
                    "gyroscope": vector(bus, GYRO, 0x3B, lambda x, y, z: (x / 64, -y / 64, -z / 64)) if gyro else None,
                    "magnetometer": vector(bus, MAGNETOMETER, 0x01, lambda x, y, z: (y, -x, z)) if mag else None,
                }
                print(json.dumps(sample), flush=True)
        finally:
            if gyro:
                restore(bus, GYRO, gyro)
            if mag:
                restore(bus, MAGNETOMETER, mag)
    finally:
        bus.close()


if __name__ == "__main__":
    try:
        main()
    except (ImportError, OSError) as error:
        print(f"[HatPlusSensors] {error}", file=sys.stderr)
        raise SystemExit(1)
