import importlib.util
from pathlib import Path
import tempfile
import unittest
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('lvgl_text', ROOT / 'python/lvgl_text.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class InlineTextTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.renderer = module.InlineTextRenderer(ROOT, self.temporary.name)

    def test_longest_emoji_sequences_and_plain_text(self):
        tokens = list(self.renderer.tokens('你好 👩🏽‍💻 👍🏿 🇨🇳 1️⃣ ❤️ hello'))
        sources = [value.stem.replace('-fe0f', '') for kind, value in tokens if kind == 'emoji']
        self.assertEqual(sources, ['1f469-1f3fd-200d-1f4bb', '1f44d-1f3ff', '1f1e8-1f1f3', '31-20e3', '2764'])
        self.assertEqual(list(self.renderer.tokens('hello 123')), [('text', 'hello 123')])

    def test_wrapped_colored_bubble_and_cache(self):
        text = '你好 👩🏽‍💻，这里支持彩色 emoji！' * 3
        result = self.renderer.render(text, 220, background='#174b3e', user=True, padding=(12, 8))
        self.assertLessEqual(result[1], 220)
        self.assertGreater(result[2], 44)
        self.assertEqual(result, self.renderer.render(text, 220, background='#174b3e', user=True, padding=(12, 8)))
        with Image.open(result[0][2:]) as image:
            self.assertEqual(image.size, result[1:])
            self.assertEqual(image.getpixel((0, 0))[3], 0)
            self.assertEqual(image.getpixel((2, image.height // 2)), (23, 75, 62, 255))
            colors = {pixel[:3] for pixel in image.getdata() if pixel[3] and max(pixel[:3]) - min(pixel[:3]) > 80}
            self.assertGreater(len(colors), 40)

    def test_tool_tags_wrap_and_update_without_showing_placeholders(self):
        text = '正在处理 {tool:t1} {tool:unknown} 请稍候'
        placeholders = {'t1': '% runCommand...'}
        tokens = list(self.renderer.display_tokens(text, placeholders))
        self.assertIn(('tool', 'runCommand'), tokens)
        self.assertNotIn('tool:', ''.join(value for _, value in tokens))
        first = self.renderer.render(text, 140, tool_placeholders=placeholders)
        placeholders['t1'] = '% runCommand 12s...'
        second = self.renderer.render(text, 140, tool_placeholders=placeholders)
        self.assertNotEqual(first[0], second[0])
        self.assertLessEqual(second[1], 140)
        with Image.open(second[0][2:]) as image:
            self.assertIn((8, 42, 112, 255), image.getdata())
        self.assertEqual(list(self.renderer.display_tokens('{tool:t1}', None)),
                         [('text', '{tool:t1}')])

    def test_explicit_newlines_and_long_words_fit(self):
        path, width, height = self.renderer.render('hello\n' + '长文本' * 20, 100)
        self.assertLessEqual(width, 100)
        self.assertGreater(height, 56)
        self.assertTrue(Path(path[2:]).is_file())


if __name__ == '__main__':
    unittest.main()
