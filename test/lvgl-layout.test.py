import importlib.util
import itertools
import json
import os
from pathlib import Path
import sys
import tempfile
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
                ui.status = {'camera_available': True}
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
                for ident in ('emoji', 'record', 'menu', 'conversations', 'camera'):
                    widget = widgets[ident]
                    self.assertEqual(widget['parent'], 'page_chat')
                    self.assertGreaterEqual(widget['x'], 0)
                    self.assertGreaterEqual(widget['y'], 0)
                    self.assertLessEqual(widget['x'] + widget['w'], width)
                    self.assertLessEqual(widget['y'] + widget['h'], height - origin)
                menu, conversations, camera, record = (widgets[k] for k in ('menu', 'conversations', 'camera', 'record'))
                if width < height:
                    self.assertAlmostEqual(width - camera['x'] - camera['w'], menu['x'], delta=1)
                    self.assertAlmostEqual(record['x'] + record['w'] / 2, width / 2, delta=1)
                    controls = [menu, conversations, record, camera]
                else:
                    controls = [menu, conversations, camera, record]
                for left, right in zip(controls, controls[1:]):
                    self.assertLessEqual(left['x'] + left['w'], right['x'])
                for key in ('type', 'y', 'w', 'h'):
                    self.assertEqual(camera[key], menu[key])

    def test_exit_confirmation_fits_viewport_and_separates_touch_targets(self):
        ui = module.Interface.__new__(module.Interface)
        ui.content_parent = None
        actions = []
        ui.navigate = ui.send = actions.append
        for ui.rotation in (0, 90, 180, 270):
            with self.subTest(rotation=ui.rotation):
                ui.widgets, ui.handlers = [], {}
                ui.overlay("exit_confirm")
                widgets = {w["id"]: w for w in ui.widgets}
                card = widgets["exit_dialog"]
                width, height = ui.viewport()
                self.assertTrue(0 <= card["x"] <= width - card["w"])
                self.assertTrue(0 <= card["y"] <= height - card["h"])
                question, cancel, accept = (widgets[k] for k in ("exit_question", "exit_cancel", "exit_accept"))
                for control in (question, cancel, accept):
                    self.assertEqual(control["parent"], "exit_dialog")
                    self.assertTrue(0 <= control["x"] <= card["w"] - control["w"])
                    self.assertTrue(0 <= control["y"] <= card["h"] - control["h"])
                self.assertLess(question["y"] + question["h"], min(cancel["y"], accept["y"]))
                self.assertLess(cancel["x"] + cancel["w"], accept["x"])
                for key, action in (("exit_cancel", "settings"), ("exit_accept", "exit_app")):
                    ui.handlers[key]({"event": "click"})
                    self.assertEqual(actions.pop(), action)

    def test_camera_scene_covers_chat_before_and_after_the_first_frame(self):
        ui = module.Interface.__new__(module.Interface)
        ui.native = True
        ui.browser_request = ui.content_parent = None
        ui.page = "chat"
        ui.status = {"camera_mode": True, "image": "previous.jpg", "music_duration_ms": 2000}
        scenes = []
        ui.output = scenes.append
        for ui.rotation in (0, 90, 180, 270):
            for ui.media_key in (None, "camera"):
                ui.render()
                scene = scenes[-1]
                self.assertEqual(scene["background"], "#000000")
                media, back, shutter = scene["widgets"]
                self.assertEqual([w["id"] for w in (media, back, shutter)], ["media", "camera_back", "shutter"])
                self.assertEqual((media["x"], media["y"], media["w"], media["h"]), (0, 0, *ui.viewport()))
                self.assertEqual(bool(media["path"]), ui.media_key == "camera")
                for button in (back, shutter):
                    self.assertLessEqual(button["x"] + button["w"], media["w"])
                    self.assertLessEqual(button["y"] + button["h"], media["h"])

    def test_rotation_control_sends_quarter_turn_and_hides_after_shutter(self):
        ui = module.Interface.__new__(module.Interface)
        ui.native = True
        ui.browser_request = ui.content_parent = ui.media_key = None
        ui.page = "chat"
        ui.status = {"camera_mode": True, "camera_rotation": 90}
        ui.output = lambda message: None
        events = []
        ui.send = events.append
        for ui.rotation in (0, 90, 180, 270):
            ui.status["camera_shot"] = "live"
            ui.render()
            rotate = next(w for w in ui.widgets if w["id"] == "camera_rotate")
            self.assertEqual(rotate["text"], "↻")
            self.assertEqual(rotate["w"], rotate["h"])
            self.assertEqual(rotate["radius"], 12)
            self.assertEqual(rotate["x"] + rotate["w"], ui.viewport()[0] - 10)
            ui.handlers["camera_rotate"]({"event": "click"})
            self.assertEqual(events.pop(), "camera_rotate")
            ui.status["camera_shot"] = "pending"
            self.assertLess(ui.camera_rotation_control()["x"] + rotate["w"], 0)

    def test_camera_preview_refreshes_once_per_published_jpeg(self):
        ui = module.Interface.__new__(module.Interface)
        ui.status = {"camera_mode": True}
        ui.camera_frame_version = None
        updates = []
        ui.patch = lambda **values: updates.append(values)
        with tempfile.TemporaryDirectory() as tmp:
            frame = Path(tmp) / "web_live.jpg"
            with patch.object(module, "CAMERA_FRAME", frame):
                ui.media()
                for i in range(2):
                    pending = frame.with_suffix(".tmp")
                    pending.write_bytes(bytes([i]))
                    pending.replace(frame)
                    ui.media()
                    ui.media()
                frame.unlink()
                ui.media()
            self.assertEqual(updates, [{"media": {"path": "A:" + str(frame)}}] * 2)

    def test_shutter_freezes_preview_then_displays_the_saved_jpeg(self):
        ui = module.Interface.__new__(module.Interface)
        ui.status = {"camera_mode": True, "camera_shot": "pending", "capture_image_path": "/photo.jpg"}
        ui.media_key = "camera"
        updates = []
        ui.patch = lambda **values: updates.append(values)
        ui.media()
        self.assertEqual(updates, [])
        ui.status["camera_shot"] = "saved"
        ui.media()
        ui.media()
        self.assertEqual(updates, [{"media": {"path": "A:/photo.jpg"}}])

    def test_status_icons_fit_between_tabs_and_battery_in_web_order(self):
        ui = module.Interface.__new__(module.Interface)
        ui.page = "chat"
        ui.layout = json.loads((ROOT / "native/whisplay-plus-lvgl/assets/web-layout.json").read_text())
        flags = ("image_icon_visible", "rag_icon_visible", "vpn_connected", "network_connected")
        icons = ("attached_photo", "rag", "vpn", "net")
        for ui.rotation in (0, 90, 180, 270):
            width = round(ui.rect("netIcon", "chat")["w"])
            tab = ui.rect("appsTab", "chat")
            for values in itertools.product((False, True), repeat=len(flags)):
                ui.status = dict(zip(flags, values))
                header = ui.header_updates()
                right = tab["x"] + tab["w"]
                for icon, visible in zip(icons, values):
                    x = header[icon]["x"]
                    if visible:
                        self.assertGreater(x, right)
                        right = x + width
                    else:
                        self.assertLessEqual(x + width, 0)
                self.assertLess(right, ui.rect("batteryShell", "chat")["x"])

    def test_status_updates_patch_open_settings_without_rebuilding(self):
        ui = module.Interface.__new__(module.Interface)
        ui.page, ui.rotation, ui.status = "settings", 0, {}
        ui.layout = json.loads((ROOT / "native/whisplay-plus-lvgl/assets/web-layout.json").read_text())
        patches = []
        ui.patch = lambda **changes: patches.append(changes)
        ui.host({"type": "state", "payload": {
            "rag_icon_visible": True, "vpn_connected": True, "network_connected": True,
            "battery_charging": True, "RGB": "#123456", "status": "listening",
        }})
        self.assertEqual(patches[-1]["led"], {"background": "#123456"})
        self.assertEqual(patches[-1]["status"], {"text": "listening"})
        for key in ("rag", "vpn", "net", "battery_bolt"):
            self.assertGreater(patches[-1][key]["x"], 0)
        ui.host({"type": "state", "payload": {}})
        for key in ("rag", "vpn", "net", "battery_bolt"):
            self.assertLess(patches[-1][key]["x"], 0)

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

    def test_editor_voice_release_matches_press_and_navigation_cancels(self):
        ui = module.Interface.__new__(module.Interface)
        ui.session, ui.app_id, ui.draft = {}, "demo", True
        ui.voice_focus, ui.voice_state, ui.voice_source = True, "idle", None
        ui.session_title, ui.notice = "Demo", ""
        sent, titles = [], []
        ui.send = lambda kind, **data: sent.append((kind, data))
        ui.patch = lambda session_title: titles.append(session_title["text"])
        ui.host({"type": "studio_voice_button", "pressed": True})
        ui.host({"type": "studio_voice", "id": "demo", "state": "recording"})
        ui.app_voice({"event": "release"})
        self.assertEqual(sent, [("studio_voice_start", {"id": "demo", "create": True})])
        self.assertEqual(titles[-1], "Recording…")
        ui.host({"type": "studio_voice_button", "pressed": False})
        self.assertEqual(sent[-1][0], "studio_voice_stop")
        self.assertEqual(titles[-1], "Transcribing…")
        ui.host({"type": "studio_voice", "id": "demo", "state": "idle"})
        self.assertEqual(titles[-1], "Demo")
        ui.app_voice({"event": "press"})
        ui.host({"type": "studio_voice_button", "pressed": False})
        self.assertEqual(sent[-1][0], "studio_voice_start")
        ui.page, ui.native = "apps", None
        ui.render()
        self.assertEqual(sent[-2][0], "studio_voice_cancel")
        self.assertEqual(sent[-1], ("studio_voice_focus", {"active": False}))
        ui.app_voice({"event": "release"})
        self.assertEqual(ui.voice_state, "idle")

    def test_studio_title_uses_header_space_without_covering_controls(self):
        ui = module.Interface.__new__(module.Interface)
        ui.layout = json.loads((ROOT / "native/whisplay-plus-lvgl/assets/web-layout.json").read_text())
        ui.text_renderer = module.InlineTextRenderer(ROOT)
        ui.icon_path = lambda *args, **kwargs: "A:/tmp/icon.png"
        ui.content_parent = None
        for angle, page in itertools.product((0, 90, 180, 270), ("session", "app_settings")):
            with self.subTest(angle=angle, page=page):
                ui.rotation = angle
                panel = ui.panel_rect(page)
                ui.parent_panel = (round(panel["x"]), round(panel["y"]))
                ui.widgets, ui.handlers = [], {}
                title = "我的每日天气预报小助手"
                ui.session = {"title": title}
                ui.studio_header(page)
                widgets = {w["id"]: w for w in ui.widgets}
                label = widgets["session_title"]
                control = widgets["app_settings" if page == "session" else "session_close"]
                self.assertEqual(label["text"], title)
                self.assertEqual(label["x"] + label["w"] + 12, control["x"])
                self.assertGreater(label["x"], widgets["title_icon"]["x"] + 30)
                self.assertTrue(ui.studio_title(title * 4, label["w"]).endswith("…"))
                self.assertEqual(ui.studio_title("App\nName", label["w"]), "App Name")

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
                self.assertEqual(active["build_marker_1"]["type"], "spinner")
                self.assertEqual(sum(w["type"] == "spinner" for w in active.values()), 1)
                for outcome in ("failed", "canceled", "published", "reply"):
                    self.assertFalse(any(w["type"] == "spinner" for w in render(outcome, False).values()))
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

    def test_checkpoint_preconnects_once_and_waits_for_registration_and_paint(self):
        from unittest.mock import Mock, call
        ui = module.Interface.__new__(module.Interface)
        ui.native = native = object()
        ui.page = "chat"
        ui.browser_request = None
        ui.browser = Mock()
        ui.browser.stdin.closed = False
        ui.browser_warm = False
        ui.browser_prewarm = True
        ui.browser_started_at = module.time.monotonic()
        ui.chromium_footer_text = ""
        ui.patch, ui.send, ui.render = Mock(), Mock(), Mock()
        ui.notice = ""
        ui.rotation = 0
        ui.pending_foreground = None
        ui.browser_event({"event": "checkpoint_ready"})
        ui.browser.stdin.write.assert_called_once_with("open\n")
        ui.send.assert_not_called()
        self.assertIn("Loading", ui.chromium_status()["text"])
        with patch.object(ui, "browser_root", return_value="/runtime"):
            ui.open_browser("example")
            ui.cancel_browser_launch()
            ui.open_browser("example")
        ui.browser.stdin.write.assert_called_once_with("open\n")
        ui.host({"type": "studio_browser_status", "ready": True})
        self.assertEqual(ui.browser.stdin.write.call_args_list, [call("open\n"), call("ready\n")])
        self.assertIn("Loading", ui.chromium_status()["text"])
        ui.browser_event({"event": "checkpoint_painted"})
        self.assertEqual(ui.chromium_status()["text"], "Chromium · Ready")
        self.assertIs(ui.native, native)

    def test_opening_app_restarts_timer_on_checkpoint_fallback(self):
        from unittest.mock import Mock
        ui = module.Interface.__new__(module.Interface)
        ui.native = object()
        ui.browser_request = "example"
        ui.browser_prewarm = ui.browser_warm = True
        ui.awaiting_paint = False
        ui.browser_started_at = 10
        ui.page = "session"
        ui.rotation = 90
        ui.content_parent = None
        ui.output = Mock()
        ui.render()
        labels = {w["id"]: w for w in ui.widgets}
        self.assertEqual(labels["chromium_status"]["text"], "Chromium · Ready")
        ui.patch = Mock()
        with patch.object(module.time, "monotonic", return_value=200):
            ui.browser_event({"event": "checkpoint_fallback"})
        self.assertEqual(ui.patch.call_args.kwargs["chromium_status"]["text"], "Chromium · Loading 00:00")
        with patch.object(module.time, "monotonic", return_value=265):
            ui.refresh_chromium_footer()
            ui.render()
        self.assertEqual(ui.patch.call_args.kwargs["chromium_status"]["text"], "Chromium · Loading 01:05")
        self.assertEqual(ui.chromium_footer_text, "Chromium · Loading 01:05")
        ui.notice = ""
        ui.checkpoint_command = Mock()
        ui.host({"type": "studio_browser_status", "ready": True})
        self.assertEqual(ui.patch.call_args.kwargs["chromium_status"]["text"], "Chromium · Ready")

    def test_browser_waits_for_checkpoint_paint_before_switching_vt(self):
        from unittest.mock import Mock
        ui = module.Interface.__new__(module.Interface)
        ui.browser_request = "app"
        ui.native = None
        ui.notice = ""
        ui.awaiting_paint = True
        ui.browser_foreground = False
        ui.stop_native, ui.switch_vt = Mock(), Mock()
        ui.host({"type": "studio_browser_ready", "id": "app"})
        ui.switch_vt.assert_not_called()
        ui.browser_event({"event": "checkpoint_painted"})
        ui.switch_vt.assert_called_once_with(7)
        self.assertTrue(ui.browser_foreground)

    def test_early_browser_exit_pauses_prewarm_until_manual_launch(self):
        from unittest.mock import Mock
        ui = module.Interface.__new__(module.Interface)
        ui.browser = Mock()
        ui.browser.poll.return_value = 1
        ui.browser_prewarm = True
        ui.browser_warm = False
        ui.browser_request = ui.native = ui.browser_start_at = None
        ui.browser_root = lambda: "/runtime"
        ui.events = module.queue.Queue()
        ui.events.put(("closed", None))
        ui.resume_native = Mock()
        with patch.object(module.sys, "stderr"):
            ui.run()
        ui.resume_native.assert_called_once_with()
        ui.schedule_browser_start(1)
        self.assertIsNone(ui.browser_start_at)
        self.assertEqual(ui.chromium_status()["text"], "Chromium · On demand")

        ui.rotation = 0
        ui.send = ui.render = Mock()
        with patch.object(module.threading, "Thread"), patch.object(module.subprocess, "Popen") as launch:
            ui.open_browser("manual")
            launch.assert_called_once()
            self.assertIn("Loading", ui.chromium_status()["text"])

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
