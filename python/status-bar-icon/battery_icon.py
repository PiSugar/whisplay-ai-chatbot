from utils import ColorUtils
from icon_constants import STATUS_ICON_HEIGHT


class BatteryStatusIcon:
    def __init__(self, battery_level, battery_color, battery_font, status_font_size, charging=False):
        self.battery_level = battery_level
        self.battery_color = battery_color
        self.battery_font = battery_font
        self.status_font_size = status_font_size
        self.battery_width = 26
        self.battery_height = STATUS_ICON_HEIGHT
        self.corner_radius = 3
        self.line_width = 2
        self.head_width = 2
        self.head_height = 5
        self.outline_color = "white"
        self.charging = charging
        self.level_text = str(battery_level)
        left, _, right, _ = battery_font.getbbox(self.level_text)
        self.level_text_width = right - left
        self.bolt_space = 11 if charging else 0

    def measure(self):
        return (self.battery_width + self.head_width + self.bolt_space, self.battery_height)

    def get_top_y(self):
        return self.status_font_size // 2

    def render(self, draw, x, y):
        fill_color = self.battery_color or (0, 0, 0)
        battery_x = x + self.bolt_space
        battery_y = y

        # Draw rounded corners
        draw.arc((battery_x, battery_y, battery_x + 2 * self.corner_radius, battery_y + 2 * self.corner_radius),
                 180, 270, fill=self.outline_color, width=self.line_width)
        draw.arc((battery_x + self.battery_width - 2 * self.corner_radius, battery_y,
                  battery_x + self.battery_width, battery_y + 2 * self.corner_radius),
                 270, 0, fill=self.outline_color, width=self.line_width)
        draw.arc((battery_x, battery_y + self.battery_height - 2 * self.corner_radius,
                  battery_x + 2 * self.corner_radius, battery_y + self.battery_height),
                 90, 180, fill=self.outline_color, width=self.line_width)
        draw.arc((battery_x + self.battery_width - 2 * self.corner_radius,
                  battery_y + self.battery_height - 2 * self.corner_radius,
                  battery_x + self.battery_width, battery_y + self.battery_height),
                 0, 90, fill=self.outline_color, width=self.line_width)

        # Draw top and bottom lines
        draw.line([(battery_x + self.corner_radius, battery_y),
                   (battery_x + self.battery_width - self.corner_radius, battery_y)],
                  fill=self.outline_color, width=self.line_width)
        draw.line([(battery_x + self.corner_radius, battery_y + self.battery_height),
                   (battery_x + self.battery_width - self.corner_radius, battery_y + self.battery_height)],
                  fill=self.outline_color, width=self.line_width)

        # Draw left and right lines
        draw.line([(battery_x, battery_y + self.corner_radius),
                   (battery_x, battery_y + self.battery_height - self.corner_radius)],
                  fill=self.outline_color, width=self.line_width)
        draw.line([(battery_x + self.battery_width, battery_y + self.corner_radius),
                   (battery_x + self.battery_width, battery_y + self.battery_height - self.corner_radius)],
                  fill=self.outline_color, width=self.line_width)

        if fill_color != (0, 0, 0):
            draw.rectangle([battery_x + self.line_width // 2, battery_y + self.line_width // 2,
                            battery_x + self.battery_width - self.line_width // 2,
                            battery_y + self.battery_height - self.line_width // 2],
                           fill=fill_color)

        # Battery head
        head_x = battery_x + self.battery_width
        head_y = battery_y + (self.battery_height - self.head_height) // 2
        draw.rectangle([head_x, head_y, head_x + self.head_width, head_y + self.head_height],
                       fill=self.outline_color)

        # Battery level text
        text_y = battery_y + (self.battery_height - (self.battery_font.getmetrics()[0] + self.battery_font.getmetrics()[1])) // 2
        luminance = ColorUtils.calculate_luminance(fill_color)
        text_fill_color = "black" if luminance > 128 else "white"
        if self.charging:
            cx = x + 4
            cy = battery_y + self.battery_height // 2
            points = [(cx + 1, cy - 5), (cx - 4, cy + 1), (cx - 1, cy + 1),
                      (cx - 2, cy + 5), (cx + 4, cy - 1), (cx, cy - 1)]
            draw.polygon(points, fill=self.outline_color)
        text_x = battery_x + (self.battery_width - self.level_text_width) // 2
        draw.text((text_x, text_y), self.level_text, font=self.battery_font, fill=text_fill_color)
