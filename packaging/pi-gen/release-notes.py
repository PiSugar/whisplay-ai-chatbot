"""Verify the uploaded image assets and maintain the generated release notes."""

import json
import re
import sys
from pathlib import Path


IMAGES = (
    ("whisplay-basic", "Basic (HAT)"),
    ("whisplay-basic-plus", "Basic Plus (HAT+)"),
    ("whisplay-pi5-offline", "Pi 5 Offline (HAT)"),
    ("whisplay-pi5-offline-plus", "Pi 5 Offline Plus (HAT+)"),
)
LYRA = "lyra-whisplay-plus"
LYRA_GUIDE = "https://github.com/PiSugar/whisplay-ai-chatbot/wiki/Prebuilt-Image-Lyra-Whisplay-Plus"
START = "<!-- whisplay-images:start -->"
END = "<!-- whisplay-images:end -->"
SPLIT_IMAGE_GUIDE = "https://github.com/PiSugar/whisplay-ai-chatbot/blob/master/docs/split-image-downloads.md"


def validate_upload(directory, uploaded, name, archive, download_size, required):
    expected = {
        asset: int(size)
        for asset, size in (
            line.split("\t")
            for line in (directory / f"{name}.assets.tsv").read_text().splitlines()
        )
    }
    for asset, size in expected.items():
        if uploaded.get(asset) != size or not 0 < size < 2**31:
            raise ValueError(f"Missing or invalid upload: {asset}")

    required = {f"{name}.info", f"{archive}.sha256", *required}
    if not required <= expected.keys():
        raise ValueError(f"Missing checksums or software metadata for {name}")
    parts = sorted(asset for asset in expected if asset.startswith(f"{archive}.part-"))
    if parts:
        if archive in expected or parts != [
            f"{archive}.part-{number:02}" for number in range(1, len(parts) + 1)
        ] or f"{archive}.parts.sha256" not in expected:
            raise ValueError(f"Invalid split for {name}")
        size = sum(expected[part] for part in parts)
    else:
        size = expected.get(archive)
    if size != download_size:
        raise ValueError(f"Uploaded image size mismatch for {name}")

    return len(parts)


def lyra_note(directory, uploaded):
    archive = f"{LYRA}.img.xz"
    size = int((directory / f"{LYRA}.size").read_text())
    parts = validate_upload(directory, uploaded, LYRA, archive, size, ())
    for asset in ("whisplay-ai-chatbot-luckfox.tar.gz", "whisplay-ai-chatbot-luckfox.tar.gz.sha256"):
        if uploaded.get(asset, 0) <= 0:
            raise ValueError(f"Missing Luckfox bundle asset: {asset}")
    suffix = f" ({parts} parts)" if parts else ""
    return (f"Flash `{archive}`{suffix} for Whisplay HAT+ with LVGL and experimental Chromium quick restore for trusted local apps. "
            f"[Setup and security notes]({LYRA_GUIDE})")


def read_image(directory, uploaded, name):
    image = json.loads((directory / f"{name}.os.json").read_text())
    versions = dict(
        line.split("=", 1)
        for line in (directory / f"{name}.software.env").read_text().splitlines()
    )
    archive = image["image_filename"]
    if archive not in (f"{name}.img.xz", f"{name}.img.gz"):
        raise ValueError(f"Unexpected archive for {name}: {archive}")
    size = image["image_download_size"]
    parts = validate_upload(directory, uploaded, name, archive, size,
                            (f"{name}.os.json", f"{name}.software.env"))

    driver = versions["WHISPLAY_DRIVER_VERSION"]
    if not driver:
        raise ValueError(f"Missing Whisplay driver version for {name}")
    if re.fullmatch(r"[0-9a-f]{40}", driver):
        driver = f"`{driver[:10]}`"
    driver_repo = {"hat": "Whisplay", "hat-plus": "whisplay-plus"}[versions["WHISPLAY_IMAGE_MODEL"]]

    rows = [
        ("Raspberry Pi OS Desktop (ARM64)", image["debian_version"]),
        ("Raspberry Pi kernel", image["kernel_version"]),
        ("Whisplay AI Chatbot", versions["WHISPLAY_RELEASE_VERSION"]),
        ("Node.js", versions["NODE_VERSION"]),
        ("Whisplay driver", f"{driver_repo} {driver}"),
        ("PiSugar Power Manager", versions["PISUGAR_POWER_MANAGER_VERSION"]),
        ("Sugar Wi-Fi Config", versions["SUGAR_WIFI_CONFIG_VERSION"]),
        ("PiSugar U-Boot (whisplay-u-boot)", versions["WHISPLAY_UBOOT_VERSION"]),
    ]
    if "CHROMIUM_VERSION" in versions:
        rows.append(("Chromium", versions["CHROMIUM_VERSION"]))
    if "PISUGAR_KERNEL_MODULE" in versions:
        rows.append(("PiSugar battery kernel module", versions["PISUGAR_KERNEL_MODULE"].replace(",", ", ")))
    if versions["WHISPLAY_IMAGE_PROFILE"] == "offline":
        rows.extend([
            ("Faster Whisper", f'{versions["FASTER_WHISPER_VERSION"]} · `{versions["FASTER_WHISPER_MODEL"]}`'),
            ("Ollama", f'{versions["OLLAMA_VERSION"]} · `{versions["OLLAMA_MODEL"]}` (thinking disabled)'),
            ("Piper HTTP", f'{versions["PIPER_HTTP_VERSION"]} · `{versions["PIPER_VOICE"]}`'),
            ("openWakeWord", f'{versions["OPENWAKEWORD_VERSION"]} · `{versions["OPENWAKEWORD_MODEL"]}`'),
        ])
    if any(not value for _, value in rows):
        raise ValueError(f"Missing software version for {name}")

    download = f"`{archive}`"
    if parts:
        download += f" ({parts} parts)"
    return {
        "Download": download,
        "Compressed size": f"{size / 2**30:.2f} GiB",
        **dict(rows),
    }


def render_table(directory, uploaded):
    images = [read_image(directory, uploaded, name) for name, _ in IMAGES]
    labels = dict.fromkeys(label for image in images for label in image)
    # Keep shared software above hardware- and offline-specific rows.
    header = "| " + " | ".join(["Software and downloads", *(title for _, title in IMAGES)]) + " |"
    divider = "| " + " | ".join(["---"] * (len(IMAGES) + 1)) + " |"
    rows = [
        "| " + " | ".join([label, *(image.get(label, "—") for image in images)]) + " |"
        for label in labels
    ]
    return "\n".join([header, divider, *rows])


def main():
    directory, release_path = map(Path, sys.argv[1:])
    release = json.loads(release_path.read_text())
    uploaded = {asset["name"]: asset["size"] for asset in release["assets"] if asset["state"] == "uploaded"}
    sections = [
        START,
        "## Raspberry Pi images",
        render_table(directory, uploaded),
        "Images that exceed GitHub’s per-file upload limit are split into numbered parts. "
        "Download all parts for your image and join them in order. Verify the archive with its `.sha256` file, "
        "then extract it to `.img` and flash it with Raspberry Pi Imager. "
        f"[Split-image guide for Windows, macOS, and Linux]({SPLIT_IMAGE_GUIDE})",
        "The Pi 5 Offline images require a Raspberry Pi 5 and include chatbot-managed speech services. "
        "Each image includes a separate `.info` package list.",
        "## Luckfox Lyra Zero W",
        lyra_note(directory, uploaded),
        "Download `whisplay-ai-chatbot-luckfox.tar.gz` and its `.sha256` file for the stock Buildroot image.",
        END,
    ]
    managed = "\n\n".join(sections)

    body = release["body"] or ""
    existing = re.compile(re.escape(START) + r".*?" + re.escape(END), re.DOTALL)
    if existing.search(body):
        print(existing.sub(lambda _: managed, body).rstrip())
    else:
        # Replace the older generated Basic section while keeping the changelog.
        legacy = r"(?m)^## Basic images\r?\n(?:(?!^## )[^\n]*\n)*?^\[Basic image startup guide\]\([^\n]+\)\r?$"
        body = re.sub(legacy, "", body).rstrip()
        print(f"{body}\n\n{managed}" if body else managed)


if __name__ == "__main__":
    main()
