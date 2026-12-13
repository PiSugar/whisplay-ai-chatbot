"""Exercise publication checks with the same metadata layout as Actions."""
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "packaging/pi-gen/release-notes.py"
RELEASE = runpy.run_path(str(SCRIPT))
LYRA = "lyra-whisplay-plus"
ARCHIVE = LYRA + ".img.xz"


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.uploads = {"whisplay-ai-chatbot-luckfox.tar.gz": 50,
                        "whisplay-ai-chatbot-luckfox.tar.gz.sha256": 99}
        self.files = {ARCHIVE: 100, ARCHIVE + ".sha256": 90, LYRA + ".info": 123}
        (self.root / (LYRA + ".size")).write_text("100")
        self.manifest(LYRA, self.files)

    def manifest(self, name, files):
        self.uploads.update(files)
        (self.root / (name + ".assets.tsv")).write_text(
            "".join(f"{key}\t{value}\n" for key, value in files.items()))

    def render(self, body):
        data = self.root / "release.json"
        assets = [dict(name=k, size=v, state="uploaded") for k, v in self.uploads.items()]
        data.write_text(json.dumps(dict(assets=assets, body=body)))
        return subprocess.check_output([sys.executable, str(SCRIPT), str(self.root), str(data)], text=True)

    def test_notes_keep_four_pi_columns_and_one_lyra_paragraph(self):
        for name, _ in RELEASE["IMAGES"]:
            archive = name + ".img.xz"
            self.manifest(name, {name + ".os.json": 1, name + ".info": 2,
                                 name + ".software.env": 3, archive: 99, archive + ".sha256": 4})
            (self.root / (name + ".os.json")).write_text(json.dumps(dict(
                image_filename=archive, image_download_size=99, kernel_version="6", debian_version="13")))
            (self.root / (name + ".software.env")).write_text(
                "WHISPLAY_IMAGE_MODEL=hat\nWHISPLAY_IMAGE_PROFILE=basic\nWHISPLAY_DRIVER_VERSION=v1\n"
                "WHISPLAY_RELEASE_VERSION=v3\nNODE_VERSION=22\nPISUGAR_POWER_MANAGER_VERSION=v2\n"
                "SUGAR_WIFI_CONFIG_VERSION=v1\nWHISPLAY_UBOOT_VERSION=v1\n")
        notes = self.render("## Changes\nKeep this text.")
        self.assertEqual(notes, self.render(notes))
        self.assertIn("Keep this text.", notes)
        table = [line for line in notes.splitlines() if line.startswith("|")]
        self.assertEqual(table[0].count("|"), 6)
        self.assertNotIn("lyra", "".join(table).lower())
        self.assertEqual(notes.count(ARCHIVE), 1)
        self.assertGreater(notes.index(ARCHIVE), notes.rindex("|"))
        self.assertIn("/wiki/Prebuilt-Image-Lyra-Whisplay-Plus", notes)

    def test_incomplete_upload_blocks_publication(self):
        for asset in self.uploads:
            with self.subTest(asset=asset), self.assertRaises(ValueError):
                RELEASE["lyra_note"](self.root, {k: v for k, v in self.uploads.items() if k != asset})
        self.uploads[ARCHIVE] -= 1
        with self.assertRaises(ValueError):
            RELEASE["lyra_note"](self.root, self.uploads)

    def test_split_must_be_complete_and_match_original_size(self):
        del self.files[ARCHIVE]
        del self.uploads[ARCHIVE]
        self.files.update({ARCHIVE + ".part-01": 60, ARCHIVE + ".part-02": 40,
                           ARCHIVE + ".parts.sha256": 136})
        self.manifest(LYRA, self.files)
        self.assertIn("(2 parts)", RELEASE["lyra_note"](self.root, self.uploads))
        self.files[ARCHIVE + ".part-02"] = 39
        self.manifest(LYRA, self.files)
        with self.assertRaises(ValueError):
            RELEASE["lyra_note"](self.root, self.uploads)
        del self.files[ARCHIVE + ".part-02"]
        self.files[ARCHIVE + ".part-03"] = 40
        self.manifest(LYRA, self.files)
        with self.assertRaises(ValueError):
            RELEASE["lyra_note"](self.root, self.uploads)


if __name__ == "__main__":
    unittest.main()
