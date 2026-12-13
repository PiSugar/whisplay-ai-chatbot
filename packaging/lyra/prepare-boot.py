"""Validate the Lyra FIT, repairing the known SDK 202610 UART0 omission."""
import hashlib
import importlib.util
from pathlib import Path
import subprocess
import sys
import tempfile

BROKEN_HAT = "be426578e151a205a9af2134ad02087f7c6e8b93575579e55946c1793a7a20b4"
SDK_BOOT = "5cf766a43878b6b0beaf24f828ceeb97c5ecd95095364dc22cdae1db374b9ec0"


def get(file, node, key, fmt="s"):
    return subprocess.check_output(["fdtget", "-t", fmt, file, node, key]).strip()


def payload(fit, name):
    node = "/images/" + name
    pos, size = [int(get(fit, node, key, "u")) for key in ("data-position", "data-size")]
    with fit.open("rb") as stream:
        stream.seek(pos)
        data = stream.read(size)
    digest = bytes(int(b, 16) for b in get(fit, node + "/hash", "value", "bx").split())
    if len(data) != size or hashlib.sha256(data).digest() != digest:
        raise ValueError("Invalid FIT payload: " + name)
    return data


def prepare(base, hat, driver, output, work):
    data = hat.read_bytes()
    if hashlib.sha256(data).hexdigest() == BROKEN_HAT:
        # Use the pinned SDK's stock FIT with the driver's original overlay.
        # Recompiling the flattened aliases with -Wnode_disabled lost UART0.
        with base.open("rb") as stream:
            stock = stream.read(8109568)
        if hashlib.sha256(stock).hexdigest() != SDK_BOOT:
            raise ValueError("Unexpected SDK boot partition")
        spec = importlib.util.spec_from_file_location("boot", driver / "luckfox/build-boot.py")
        boot = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(boot)
        boot.STOCK_SHA256 = SDK_BOOT
        data = boot.build(stock, work)
    output.write_bytes(data)
    if payload(output, "kernel") != payload(hat, "kernel"):
        raise ValueError("Kernel changed during FIT repair")
    dtb = work / "check.dtb"
    dtb.write_bytes(payload(output, "fdt"))
    if dtb.read_bytes() not in payload(output, "resource"):
        raise ValueError("Rockchip resource DTB mismatch")
    uart = get(dtb, "/aliases", "serial0").decode()
    if (uart != "/serial@ff0a0000" or get(dtb, uart, "status") != b"disabled"
            or get(dtb, uart, "clock-names") != b"baudclk apb_pclk"
            or get(dtb, "/sound", "compatible") != b"pisugar,whisplay-soundcard"):
        raise ValueError("Invalid Lyra debug UART or HAT+ sound node")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        prepare(*map(Path, sys.argv[1:]), Path(tmp))
