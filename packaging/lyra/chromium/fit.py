"""Replace the external-data FIT kernel while preserving the HAT+ DTB and resources."""
import hashlib
from pathlib import Path
import subprocess
import sys
import tempfile

original, kernel, target = map(Path, sys.argv[1:4])
raw = original.read_bytes()
with tempfile.TemporaryDirectory() as tmp:
    header = Path(tmp) / "fit"
    header.write_bytes(raw[:int.from_bytes(raw[4:8], "big")])
    def number(node, prop):
        return int(subprocess.check_output(["fdtget", "-tu", header, node, prop]))
    def put(node, prop, fmt, *values):
        subprocess.run(["fdtput", "-t", fmt, header, node, prop, *map(str, values)], check=True)
    output = bytearray(number("/images/fdt", "data-position"))
    for name in ("fdt", "kernel", "resource"):
        node = "/images/" + name
        pos = number(node, "data-position")
        data = raw[pos:pos + number(node, "data-size")]
        recorded = subprocess.check_output(["fdtget", "-tbx", header, node + "/hash", "value"]).split()
        if hashlib.sha256(data).digest() != bytes(int(x, 16) for x in recorded):
            raise ValueError(f"Original FIT checksum failed for {name}")
        if name == "kernel":
            data = kernel.read_bytes()
            if data[36:40] != bytes.fromhex("18286f01"):
                raise ValueError("Expected an ARM zImage")
        put(node, "data-position", "u", len(output))
        put(node, "data-size", "u", len(data))
        put(node + "/hash", "value", "bx", *(f"{b:x}" for b in hashlib.sha256(data).digest()))
        output.extend(data)
        output.extend(bytes(-len(output) % 512))
    put("/", "totalsize", "u", len(output))
    if header.stat().st_size > number("/images/fdt", "data-position") or len(output) > int(sys.argv[4]):
        raise ValueError("Replacement FIT exceeds the reserved space")
    output[:header.stat().st_size] = header.read_bytes()
    target.write_bytes(output)
