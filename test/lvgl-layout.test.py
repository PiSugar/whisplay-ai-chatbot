import importlib.util
import json
from pathlib import Path
import sys
import unittest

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
