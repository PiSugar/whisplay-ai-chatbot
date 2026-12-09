"""Apply a trusted build-bundle.sh archive on the Buildroot host."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
from urllib.parse import quote
from urllib.request import urlopen

import luckfox_service as service

APP = Path(__file__).resolve().parents[1]
GENERATED = {"dist", "node_modules", "python/emoji_svg"}
LOCAL = {".env", ".git", ".luckfox-root", ".env.backups", "chatbot.log", "data", "history",
         "knowledge", "plugins", "tts_temp", "use_npm", "use_ollama", "docker/volume"}


ASSET = "whisplay-ai-chatbot-luckfox.tar.gz"
RELEASES = "https://github.com/PiSugar/whisplay-ai-chatbot/releases"


def download_release(work, install):
    tag = os.environ.get("WHISPLAY_RELEASE_TAG", "")
    checkout = install and (APP / ".git").exists() and shutil.which("git")
    if checkout:
        dirty = subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=no"], cwd=APP)
        if dirty:
            raise ValueError("Install the release into a clean checkout to preserve local edits.")
    if checkout and not tag:
        result = subprocess.run(["git", "describe", "--tags", "--exact-match", "--match", "v[0-9]*"],
                                cwd=APP, capture_output=True, text=True)
        if result.returncode == 0:
            tag = result.stdout.strip()
    release = f"download/{quote(tag, safe='')}" if tag else "latest/download"
    url = f"{RELEASES}/{release}/{ASSET}"
    print(f"Downloading {url}", flush=True)
    with urlopen(url + ".sha256", timeout=60) as response:
        fields = response.read(512).decode("ascii").split()
    if len(fields) != 2 or fields[1] != ASSET or len(fields[0]) != 64:
        raise ValueError("Invalid release checksum file")
    bundle = work / ASSET
    digest = hashlib.sha256()
    with urlopen(url, timeout=60) as response, bundle.open("wb") as output:
        for block in iter(lambda: response.read(1024 * 1024), b""):
            output.write(block)
            digest.update(block)
    if digest.hexdigest() != fields[0]:
        raise ValueError("Release bundle checksum mismatch")
    return bundle


def unpack(bundle, work):
    with tarfile.open(bundle, "r|gz") as archive:
        def bundle_filter(member, dest):
            parts = Path(member.name).parts
            if not parts or parts[0] != "whisplay-ai-chatbot" or ".." in parts:
                raise ValueError(f"Unexpected package path: {member.name}")
            return tarfile.data_filter(member, dest)
        archive.extractall(work, filter=bundle_filter)
    source = work / "whisplay-ai-chatbot"
    for name in ("dist/index.js", "package.json", "scripts/install-luckfox.sh",
                 "scripts/update-luckfox.py"):
        if not (source / name).is_file():
            raise ValueError(f"Missing {name}. Rebuild the bundle from the current checkout.")
    if not (source / "node_modules").is_dir():
        raise ValueError("Missing node_modules")
    checksum = (source / "luckfox-debian.tgz.sha256").read_text().split()
    digest = hashlib.sha256()
    with (source / "luckfox-debian.tgz").open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    if not checksum or checksum[0] != digest.hexdigest():
        raise ValueError("Debian runtime checksum mismatch")
    return source


def apply(source, app, backup, changes, relative=Path()):
    # Merge source directories to retain local files. Replace compiled trees as units.
    for entry in (source / relative).iterdir():
        name = relative / entry.name
        if str(name) in LOCAL:
            continue
        target = app / name
        if (entry.is_dir() and not entry.is_symlink() and target.is_dir()
                and not target.is_symlink() and str(name) not in GENERATED):
            apply(source, app, backup, changes, name)
            continue
        saved = None
        if os.path.lexists(target):
            saved = backup / name
            saved.parent.mkdir(parents=True, exist_ok=True)
            target.rename(saved)
        changes.append((target, saved))
        entry.rename(target)


def update(bundle=None, *, install=False, build=False):
    if os.geteuid() != 0:
        raise ValueError("Run the Luckfox installer or updater as root")
    with tempfile.TemporaryDirectory(prefix=".chatbot-update-", dir=APP.parent) as temporary:
        work = Path(temporary)
        if bundle is None:
            local = APP.parent / ASSET
            bundle = local if not install and local.is_file() else download_release(work, install)
        source = unpack(bundle, work)
        runtime_link = APP / ".luckfox-root"
        previous_runtime = os.readlink(runtime_link) if runtime_link.is_symlink() else None
        running = not install and service.status()["running"]
        if running:
            service.stop()
        changes = []
        try:
            apply(source, APP, work / "previous", changes)
            command = ["bash", "scripts/install-luckfox.sh"]
            if build:
                command.append("--build")
            subprocess.run(command, cwd=APP, check=True)
        except BaseException:
            for target, saved in reversed(changes):
                if os.path.lexists(target):
                    target.rename(source / target.relative_to(APP))
                if saved is not None:
                    saved.rename(target)
            if previous_runtime is None:
                runtime_link.unlink(missing_ok=True)
            else:
                link = work / "previous-runtime"
                link.symlink_to(previous_runtime)
                link.replace(runtime_link)
            raise
        finally:
            if running:
                service.control("start")
    print("Luckfox chatbot installation complete." if install else "Luckfox chatbot update complete.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", nargs="?", type=Path)
    parser.add_argument("--install-release", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--build", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        update(args.bundle, install=args.install_release, build=args.build)
    except (OSError, RuntimeError, ValueError, tarfile.TarError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
