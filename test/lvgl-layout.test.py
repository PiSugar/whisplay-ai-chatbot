import importlib.util
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'python'))
spec = importlib.util.spec_from_file_location('hat_plus_lvgl', ROOT / 'python/hat-plus-lvgl.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class LayoutTests(unittest.TestCase):
    def test_all_rotations_keep_emoji_and_corner_controls_inside_the_page(self):
        layout = json.loads((ROOT / 'native/whisplay-plus-lvgl/assets/web-layout.json').read_text())
        for angle in (0, 90, 180, 270):
            with self.subTest(rotation=angle):
                ui = module.Interface.__new__(module.Interface)
                ui.rotation = angle
                ui.page = 'chat'
                ui.status = {}
                ui.layout = layout
                ui.widgets = []
                ui.handlers = {}
                ui.content_parent = None
                ui.parent_panel = None
                ui.emoji_path = lambda value: 'A:/tmp/layout-test-emoji.png'
                ui.chat_widgets = lambda: []
                ui.web_header()
                self.assertTrue({'chat', 'apps'} <= {w['id'] for w in ui.widgets})
                ui.content_parent = 'page_chat'
                ui.chat_page()
                widgets = {w['id']: w for w in ui.widgets}
                width, height = ui.viewport()
                origin = ui.page_origin()
                self.assertGreater(origin, widgets['chat']['y'] + widgets['chat']['h'])
                for ident in ('emoji', 'record', 'menu', 'conversations'):
                    widget = widgets[ident]
                    self.assertEqual(widget['parent'], 'page_chat')
                    self.assertGreaterEqual(widget['x'], 0)
                    self.assertGreaterEqual(widget['y'], 0)
                    self.assertLessEqual(widget['x'] + widget['w'], width)
                    self.assertLessEqual(widget['y'] + widget['h'], height - origin)
                self.assertGreater(widgets['conversations']['x'], widgets['menu']['x'])

    def test_command_terminal_follows_last_message(self):
        ui = module.Interface.__new__(module.Interface)
        ui.status = {}
        ui.messages = [{"key": "user", "text": "question", "role": "user"}]
        ui.chat_region = lambda: (0, 0, 420, 250)
        renders = []

        class Renderer:
            def render(self, text, width, **style):
                renders.append((text, style))
                return "A:/tmp/test.png", width, 22

        ui.text_renderer = Renderer()
        for mode in ("bubbles", "classic"):
            with self.subTest(mode=mode):
                ui.display_mode = mode
                ui.status["terminal_text"] = "$ pwd"
                previous, terminal = ui.chat_widgets()
                self.assertEqual(terminal["id"], "command_terminal")
                self.assertEqual(terminal["parent"], "chat_messages")
                self.assertGreater(terminal["y"], previous["y"] + previous["h"])
                self.assertEqual(renders[-1], ("$ pwd", dict(size=12, line_height=16,
                                 color="#44f28a", background="#000000", padding=(8, 6))))
                ui.status["terminal_text"] = ""
                self.assertEqual(len(ui.chat_widgets()), 1)

    def test_app_generation_matches_web_card_and_action_placement(self):
        layout = json.loads((ROOT / 'native/whisplay-plus-lvgl/assets/web-layout.json').read_text())
        for angle in (0, 90):
            with self.subTest(rotation=angle):
                ui = module.Interface.__new__(module.Interface)
                ui.rotation = angle
                ui.page = "session"
                ui.layout = layout
                ui.values = {}
                ui.notice = ""
                ui.content_parent = None
                ui.canceling_generation = None
                ui.studio_header = lambda page: None
                panel = ui.panel_rect("session")
                ui.parent_panel = (round(panel["x"]), round(panel["y"]))

                def render(outcome, busy):
                    ui.session = {"busy": busy, "messages": []}
                    ui.progress = {"generationId": "example", "outcome": outcome,
                                   "steps": ["preparing", "generating"]}
                    ui.widgets = []
                    ui.handlers = {}
                    ui.session_page()
                    return {widget["id"]: widget for widget in ui.widgets}

                active = render(None, True)
                self.assertEqual(active["build_progress"]["parent"], "app_messages")
                self.assertEqual(active["build_title"]["text"], "App generation")
                self.assertEqual(active["build_step_0"]["text"], "Preparing request")
                self.assertEqual(active["build_marker_0"]["text"], "✓")
                self.assertEqual(active["build_marker_1"]["type"], "box")
                stop = active["cancel"]
                self.assertEqual(stop["parent"], "panel")
                self.assertLessEqual(stop["y"] + stop["h"], active["prompt"]["y"])
                self.assertLessEqual(active["app_messages"]["y"] + active["app_messages"]["h"], stop["y"])

                failed = render("failed", False)
                self.assertEqual(failed["build_title"]["text"], "Generation failed")
                self.assertEqual(failed["build_marker_1"]["text"], "×")
                self.assertTrue(failed["build_step_1"]["text"].endswith(" (failed)"))
                self.assertNotIn("cancel", failed)
                self.assertEqual(render("canceled", False)["build_title"]["text"], "Generation canceled")
                for outcome in ("published", "reply"):
                    self.assertNotIn("build_progress", render(outcome, False))

    def test_chromium_status_fits_apps_footer(self):
        layout = json.loads((ROOT / 'native/whisplay-plus-lvgl/assets/web-layout.json').read_text())
        for angle in (0, 90, 180, 270):
            with self.subTest(rotation=angle):
                ui = module.Interface.__new__(module.Interface)
                ui.rotation = angle
                ui.page = "apps"
                ui.layout = layout
                ui.content_parent = None
                ui.parent_panel = None
                ui.apps = []
                ui.browser_prewarm = True
                ui.browser_started_at = None
                for ready, text in [(False, "Chromium · Loading 00:00"), (True, "Chromium · Ready")]:
                    ui.browser_warm = ready
                    ui.widgets = []
                    ui.handlers = {}
                    ui.apps_page()
                    widgets = {widget["id"]: widget for widget in ui.widgets}
                    status = widgets["chromium_status"]
                    self.assertEqual(status["text"], text)
                    self.assertLessEqual(widgets["coding"]["x"] + widgets["coding"]["w"], status["x"])
                    self.assertLessEqual(status["x"] + status["w"], ui.viewport()[0])
                    self.assertLessEqual(status["y"] + status["h"], ui.viewport()[1])

    def test_chromium_prewarm_defaults_on_and_can_be_disabled(self):
        setting = "WHISPLAY_HAT_PLUS_CHROMIUM_PREWARM"
        for value in (None, "true", "false"):
            with self.subTest(value=value):
                env = {"WHISPLAY_LVGL_TOUCH": "/dev/input/mock"}
                if value is not None:
                    env[setting] = value
                with patch.dict(os.environ, env, clear=True), \
                     patch.object(module.threading, "Thread"), \
                     patch.object(module, "InlineTextRenderer"), \
                     patch.object(module.Interface, "start_native"), \
                     patch.object(module.Interface, "send"):
                    ui = module.Interface()
                    with patch.object(ui, "browser_root", return_value="/runtime"), \
                         patch.object(ui, "render"), \
                         patch.object(ui, "start_browser") as start, \
                         patch.object(module.time, "monotonic", return_value=100):
                        ui.host({"type": "studio_list"})
                        if value == "false":
                            self.assertIsNone(ui.browser_start_at)
                            self.assertEqual(ui.chromium_status()["text"], "Chromium · Idle")
                            ui.open_browser("example")
                            start.assert_called_once_with("/runtime")
                        else:
                            self.assertEqual(ui.browser_start_at, 101)
                            start.assert_not_called()

    def test_checkpoint_requires_explicit_opt_in_and_an_installed_prewarm_runtime(self):
        for setting, prewarm, installed, request, expected in (
            (None, True, True, None, False),
            ("false", True, True, None, False),
            ("true", False, True, None, False),
            ("true", True, False, None, False),
            ("true", True, True, "manual", False),
            ("true", True, True, None, True),
        ):
            env = {} if setting is None else {"WHISPLAY_HAT_PLUS_CHROMIUM_CHECKPOINT": setting}
            ui = module.Interface.__new__(module.Interface)
            ui.browser_prewarm = prewarm
            ui.browser_request = request
            ui.native = None
            with self.subTest(setting=setting, prewarm=prewarm, installed=installed, request=request), \
                 patch.dict(os.environ, env, clear=True), patch.object(Path, "is_file", return_value=installed), \
                 patch.object(module.threading, "Thread"), patch.object(module.subprocess, "Popen") as launch:
                ui.start_browser("/runtime")
                self.assertEqual("prewarm" in launch.call_args.args[0], expected)
                self.assertEqual(launch.call_args.kwargs["stdin"] == module.subprocess.PIPE, expected)

    def test_checkpoint_ready_stays_in_lvgl_and_only_opens_on_request(self):
        from unittest.mock import Mock
        ui = module.Interface.__new__(module.Interface)
        ui.native = native = object()
        ui.page = "chat"
        ui.browser_request = None
        ui.browser = Mock()
        ui.browser.stdin.closed = False
        ui.browser_warm = False
        ui.browser_prewarm = True
        ui.chromium_footer_text = ""
        ui.patch = Mock()
        ui.notice = "Chromium closed."
        ui.render = Mock()
        ui.browser_event({"event": "checkpoint_ready"})
        self.assertEqual(ui.notice, "")
        ui.render.assert_called_once()
        self.assertIs(ui.native, native)
        self.assertEqual(ui.chromium_status()["text"], "Chromium · Ready")
        ui.browser.stdin.write.assert_not_called()
        ui.rotation = 0
        ui.render, ui.send = Mock(), Mock()
        with patch.object(ui, "browser_root", return_value="/runtime"):
            ui.open_browser("example")
        ui.browser.stdin.write.assert_called_once_with("open\n")
        ui.browser_event({"event": "checkpoint_fallback"})
        self.assertFalse(ui.checkpoint_ready)
        self.assertIn("Loading", ui.chromium_status()["text"])
        ui.notice = "Unrelated notification"
        ui.host({"type": "studio_browser_status", "ready": True})
        self.assertEqual(ui.notice, "Unrelated notification")
        self.assertEqual(ui.chromium_status()["text"], "Chromium · Ready")
        self.assertIs(ui.native, native)

    def test_browser_waits_for_checkpoint_paint_before_switching_vt(self):
        from unittest.mock import Mock
        ui = module.Interface.__new__(module.Interface)
        ui.browser_request = "app"
        ui.awaiting_paint = True
        ui.browser_foreground = False
        ui.stop_native, ui.switch_vt = Mock(), Mock()
        ui.host({"type": "studio_browser_ready", "id": "app"})
        ui.switch_vt.assert_not_called()
        ui.browser_event({"event": "checkpoint_painted"})
        ui.switch_vt.assert_called_once_with(7)
        self.assertTrue(ui.browser_foreground)

    def test_chromium_timer_updates_only_when_the_second_changes(self):
        ui = module.Interface.__new__(module.Interface)
        ui.page = "apps"
        ui.native = object()
        ui.browser_request = None
        ui.browser_warm = False
        ui.browser_prewarm = False
        ui.browser_started_at = 100
        ui.chromium_footer_text = "Chromium · Loading 00:00"
        updates = []
        ui.patch = lambda **kwargs: updates.append(kwargs["chromium_status"]["text"])
        for now in (100.8, 101.1, 101.9, 165.2):
            with patch.object(module.time, "monotonic", return_value=now):
                ui.refresh_chromium_footer()
        ui.browser_warm = True
        ui.refresh_chromium_footer()
        self.assertEqual(updates, ["Chromium · Loading 00:01", "Chromium · Loading 01:05", "Chromium · Ready"])

    def test_conversation_panel_contains_its_own_visible_header(self):
        layout = json.loads((ROOT / 'native/whisplay-plus-lvgl/assets/web-layout.json').read_text())
        for angle in (0, 90, 180, 270):
            with self.subTest(rotation=angle):
                ui = module.Interface.__new__(module.Interface)
                ui.rotation = angle
                ui.page = 'conversations'
                ui.layout = layout
                panel = ui.panel_rect('conversations')
                close = ui.rect('conversationClose', 'conversations')
                self.assertIsNotNone(panel)
                self.assertGreaterEqual(panel['y'], 0)
                self.assertLess(panel['y'], ui.viewport()[1])
                self.assertGreaterEqual(close['y'], panel['y'])
                self.assertLessEqual(close['y'] + close['h'], panel['y'] + panel['h'])


if __name__ == '__main__':
    unittest.main()
