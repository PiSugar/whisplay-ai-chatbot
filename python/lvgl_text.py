"""Pillow text layout with the same inline SVG emoji assets as the Web UI."""
from collections import OrderedDict
import hashlib
import math
from pathlib import Path
import re
import tempfile
import unicodedata
from PIL import Image, ImageDraw, ImageFont


TOOL_PLACEHOLDER = re.compile(r'\{tool:([A-Za-z0-9_-]+)\}')
TOOL_TAG = re.compile(r'[%％﹪]\s*([A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*)(?:\s+([0-9]+s))?\.\.\.')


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

    def display_tokens(self, text, placeholders):
        if placeholders is None:
            yield from self.tokens(text)
            return
        cursor = 0
        for marker in TOOL_PLACEHOLDER.finditer(text):
            yield from self.tokens(text[cursor:marker.start()])
            tag = TOOL_TAG.fullmatch(placeholders.get(marker[1], ''))
            if tag:
                yield 'tool', ' '.join(part for part in tag.groups() if part)
            cursor = marker.end()
        yield from self.tokens(text[cursor:])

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

    def layout(self, text, width, size, tool_placeholders=None):
        lines = [[]]
        widths = [0.0]
        def add(kind, value, advance):
            if widths[-1] and widths[-1] + advance > width:
                lines.append([])
                widths.append(0.0)
            lines[-1].append((kind, value, widths[-1]))
            widths[-1] += advance
        for kind, value in self.display_tokens(text, tool_placeholders):
            if kind == 'tool':
                face = self.face(round(size * .72))
                label = value
                if face.getlength(label) + 12 > width:
                    label = label[:128]
                    while label and face.getlength(label + '…') + 12 > width:
                        label = label[:-1]
                    label += '…'
                add(kind, label, min(width, math.ceil(face.getlength(label)) + 12))
                continue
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
               user=False, line_height=None, padding=(0, 0), tool_placeholders=None):
        text = str(text).replace('\r\n', '\n').replace('\r', '\n')
        signature = repr((text, max_width, size, color, background, user, line_height, padding, tool_placeholders))
        key = hashlib.sha256(signature.encode()).hexdigest()[:24]
        if key in self.images:
            result = self.images.pop(key)
            self.images[key] = result
            return result
        horizontal, vertical = padding
        lines, width = self.layout(text, max(1, max_width - horizontal * 2), size, tool_placeholders)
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
                if kind == 'tool':
                    face = self.face(round(size * .72))
                    tag_width = min(width - horizontal - x, math.ceil(face.getlength(value)) + 12)
                    top = baseline - face.size
                    draw.rounded_rectangle((x, top, x + tag_width - 1, baseline + 4), radius=5, fill='#082a70')
                    draw.text((x + 6, baseline), value, font=face, fill='#ffffff', anchor='ls')
                elif kind == 'emoji':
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
