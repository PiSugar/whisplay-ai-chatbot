"""Pillow text layout with the same inline SVG emoji assets as the Web UI."""
from collections import OrderedDict
import hashlib
import math
from pathlib import Path
import re
import tempfile
import unicodedata
from PIL import Image, ImageDraw, ImageFont


class InlineTextRenderer:
    def __init__(self, root, cache=None):
        self.root = Path(root)
        # Streaming frames are disposable; remove them when the frontend exits.
        self.temporary = tempfile.TemporaryDirectory(prefix='whisplay-lvgl-text-') if cache is None else None
        self.cache = Path(cache if cache is not None else self.temporary.name)
        self.cache.mkdir(parents=True, exist_ok=True)
        self.trie = {}
        for source in (self.root / 'python/emoji_svg').glob('*.svg'):
            try:
                codes = [int(c, 16) for c in source.stem.split('-') if c != 'fe0f']
            except ValueError:
                continue
            node = self.trie
            for code in codes:
                node = node.setdefault(code, {})
            node[None] = source
        self.fonts = {}
        self.images = OrderedDict()
        self.emoji_images = {}

    def emoji_at(self, text, start):
        node = self.trie
        match = None
        position = start
        while position < len(text):
            code = ord(text[position])
            if code == 0xfe0f and position > start:
                position += 1
                if match:
                    match = (match[0], position)
                continue
            node = node.get(code)
            if node is None:
                break
            position += 1
            if None in node:
                match = (node[None], position)
        return match

    def tokens(self, text):
        position = 0
        plain = ''
        while position < len(text):
            match = self.emoji_at(text, position)
            if match:
                if plain:
                    yield ('text', plain)
                    plain = ''
                yield ('emoji', match[0])
                position = match[1]
            else:
                plain += text[position]
                position += 1
        if plain:
            yield ('text', plain)

    def face(self, size, cjk=False):
        key = (size, cjk)
        if key not in self.fonts:
            filename = self.root / 'python/NotoSansSC-Bold.ttf' if cjk else Path('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf')
            if not filename.is_file():
                filename = self.root / 'python/NotoSansSC-Bold.ttf'
            self.fonts[key] = ImageFont.truetype(str(filename), size)
        return self.fonts[key]

    def runs(self, text, size):
        pending = ''
        previous = None
        for char in text:
            cjk = unicodedata.east_asian_width(char) in 'WF'
            if unicodedata.combining(char) and previous is not None:
                cjk = previous
            if previous is not None and cjk != previous:
                yield pending, self.face(size, previous)
                pending = ''
            pending += char
            previous = cjk
        if pending:
            yield pending, self.face(size, previous)

    def width(self, text, size):
        return sum(face.getlength(run) for run, face in self.runs(text, size))

    def layout(self, text, width, size):
        lines = [[]]
        widths = [0.0]
        def add(kind, value, advance):
            if widths[-1] and widths[-1] + advance > width:
                lines.append([])
                widths.append(0.0)
            lines[-1].append((kind, value, widths[-1]))
            widths[-1] += advance
        for kind, value in self.tokens(text):
            if kind == 'emoji':
                add(kind, value, round(size * 1.2) + 2)
                continue
            for word in re.findall(r'\n|[^\S\n]+|[^\s]+', value):
                if word == '\n':
                    lines.append([])
                    widths.append(0.0)
                    continue
                advance = self.width(word, size)
                if advance <= width:
                    add('text', word, advance)
                else:
                    # Break long words/CJK at grapheme boundaries, retaining accents.
                    for cluster in re.findall(r'.[\u0300-\u036f]*', word):
                        add('text', cluster, self.width(cluster, size))
        return lines, max(1, min(width, math.ceil(max(widths))))

    def emoji_image(self, source, size):
        key = (source, size)
        if key not in self.emoji_images:
            target = self.cache / ('inline-' + source.stem + '-' + str(size) + '.png')
            if not target.exists():
                import cairosvg
                cairosvg.svg2png(url=str(source), write_to=str(target), output_width=size, output_height=size)
            with Image.open(target) as image:
                self.emoji_images[key] = image.convert('RGBA')
        return self.emoji_images[key]

    def render(self, text, max_width, size=20, color='#e4ecf4', background=None,
               user=False, line_height=None, padding=(0, 0)):
        text = str(text).replace('\r\n', '\n').replace('\r', '\n')
        signature = repr((text, max_width, size, color, background, user, line_height, padding))
        key = hashlib.sha256(signature.encode()).hexdigest()[:24]
        if key in self.images:
            result = self.images.pop(key)
            self.images[key] = result
            return result
        horizontal, vertical = padding
        lines, width = self.layout(text, max(1, max_width - horizontal * 2), size)
        line_height = line_height or round(size * 1.38)
        width += horizontal * 2
        height = max(1, len(lines) * line_height + vertical * 2)
        image = Image.new('RGBA', (width, height))
        draw = ImageDraw.Draw(image)
        if background:
            scale = 3
            mask = Image.new('RGBA', (width * scale, height * scale))
            shape = ImageDraw.Draw(mask)
            shape.rounded_rectangle((0, 0, width * scale - 1, height * scale - 1), radius=15 * scale, fill=background)
            corner = min(16, width, height)
            x = width - corner if user else 0
            shape.rounded_rectangle((x * scale, (height - corner) * scale, (x + corner) * scale - 1, height * scale - 1), radius=4 * scale, fill=background)
            image = mask.resize((width, height), Image.Resampling.LANCZOS)
            draw = ImageDraw.Draw(image)
        for row, items in enumerate(lines):
            baseline = vertical + row * line_height + round(size * 1.05)
            for kind, value, offset in items:
                x = horizontal + round(offset)
                if kind == 'emoji':
                    emoji_size = round(size * 1.2)
                    image.alpha_composite(self.emoji_image(value, emoji_size), (x + 1, baseline - emoji_size + round(size * .2)))
                else:
                    for run, face in self.runs(value, size):
                        draw.text((x, baseline), run, font=face, fill=color, anchor='ls')
                        x += face.getlength(run)
        target = self.cache / ('text-' + key + '.png')
        image.save(target)
        result = ('A:' + str(target), width, height)
        self.images[key] = result
        # Current transcript images are refreshed before old streaming frames expire.
        while len(self.images) > 512:
            _, expired = self.images.popitem(last=False)
            Path(expired[0][2:]).unlink(missing_ok=True)
        return result
