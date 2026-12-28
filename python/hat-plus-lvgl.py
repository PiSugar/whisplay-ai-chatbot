#!/usr/bin/env python3
"""Native HAT+ UI controller. JSON lines on stdin/stdout connect to the Node host."""
import json
import fcntl
import os
from pathlib import Path
import queue
import signal
import subprocess
import sys
import threading
import time
import uuid
import io
import urllib.request
from lvgl_text import InlineTextRenderer
import html

ROOT = Path(__file__).resolve().parents[1]
CAMERA_FRAME = ROOT / "data" / "camera_feed" / "web_live.jpg"
BG = "#0b1016"
FG = "#e1e8ef"
ACCENT = "#44f28a"

# Left-to-right order matches the HAT+ Web status bar.
STATUS_ICONS = (
    ("attached_photo", "image_icon_visible", "image.png"),
    ("rag", "rag_icon_visible", "rag.png"),
    ("vpn", "vpn_connected", "vpn.png"),
    ("net", "network_connected", "wifi.png"),
)

STUDIO_STEP_LABELS = {
    "transcribing": "Transcribing voice request",
    "preparing": "Preparing request",
    "reviewing": "Reading the existing app",
    "generating": "Thinking through the request",
    "diagnostics": "Checking device information",
    "refining": "Continuing with device information",
    "recovering": "Retrying with a complete app package",
    "reading_response": "Reading the model response",
    "creating_file": "Creating app files",
    "editing_file": "Editing app files",
    "naming": "Naming the app",
    "validating": "Validating the app",
    "publishing": "Publishing the app",
    "saving_reply": "Saving the reply",
}
STUDIO_PROGRESS_TITLES = {"failed": "Generation failed", "canceled": "Generation canceled"}


class Interface:
    def __init__(self):
        env = os.environ.copy()
        env.setdefault("WHISPLAY_LVGL_FONT", str(ROOT / "python/NotoSansSC-Bold.ttf"))
        if not env.get("WHISPLAY_LVGL_TOUCH"):
            for name in Path("/sys/class/input").glob("event*/device/name"):
                if "gt9" in name.read_text().lower() or "goodix" in name.read_text().lower():
                    env["WHISPLAY_LVGL_TOUCH"] = "/dev/input/" + name.parents[1].name
                    break
        binary = env.get("WHISPLAY_LVGL_BINARY", str(ROOT / "native/whisplay-plus-lvgl/build/whisplay-plus-lvgl"))
        self.native_binary = binary
        self.native_env = env
        self.native = None
        self.browser = None
        self.browser_prewarm = (
            env.get("WHISPLAY_HAT_PLUS_CHROMIUM_PREWARM", "true").strip().lower() != "false"
        )
        self.browser_request = None
        self.browser_foreground = False
        self.awaiting_paint = False
        self.pending_foreground = None
        self.browser_warm = False
        self.browser_deadline = 0
        self.prewarm_paused = False
        self.browser_start_at = None
        self.browser_started_at = None
        self.chromium_footer_text = None
        self.events = queue.Queue()
        self.handlers = {}
        self.values = {}
        self.status = {}
        self.page = "chat"
        self.apps = []
        self.session = {}
        self.progress = None
        self.canceling_generation = None
        self.app_id = ""
        self.draft = False
        self.voice_source = None
        self.voice_state = "idle"
        self.voice_focus = False
        self.conversations = None
        self.messages = []
        self.text_renderer = InlineTextRenderer(ROOT)
        self.chat_dirty = True
        self.chat_next = 0
        self.chat_ids = ()
        self.chat_reset = True
        self.transcript_id = None
        self.volume = 50
        self.auto = False
        self.notice = ""
        self.widgets = []
        self.content_parent = None
        self.media_key = None
        self.media_next = 0
        self.camera_frame_version = None
        self.layout = json.loads((ROOT / "native/whisplay-plus-lvgl/assets/web-layout.json").read_text())
        self.long_press = set()
        self.display_mode = "bubbles"
        self.delete_confirm = False
        self.configured_mode = "lvgl"
        self.rotation = 0
        self.preferences = ROOT / "data/lvgl-ui.json"
        try:
            preferences = json.loads(self.preferences.read_text())
            self.rotation = preferences.get("rotation", 0)
            self.display_mode = "classic" if preferences.get("display_mode")=="classic" else "bubbles"
        except (OSError, ValueError):
            pass
        threading.Thread(target=self.read_lines, args=(sys.stdin, "host"), daemon=True).start()
        self.start_native()
        self.send("studio_chat_active", active=True)
        self.send("get_volume")
        self.send("get_auto_listening")
        self.send("get_conversations")
        self.send("studio_list")

    def start_native(self):
        self.native = subprocess.Popen([self.native_binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                       text=True, bufsize=1, env=self.native_env)
        threading.Thread(target=self.read_lines, args=(self.native.stdout, "touch"), daemon=True).start()
        self.output({"cmd": "rotation", "angle": self.rotation})
        self.render()

    def stop_native(self):
        if self.native is None:
            return
        native, self.native = self.native, None
        native.terminate()
        try:
            native.wait(timeout=4)
        except subprocess.TimeoutExpired:
            native.kill()
            native.wait()
        native.stdin.close()
        native.stdout.close()

    def stop_browser(self):
        if self.browser is None:
            return
        browser, self.browser = self.browser, None
        self.awaiting_paint = False
        self.pending_foreground = None
        self.browser_warm = False
        self.browser_started_at = None
        browser.terminate()
        try:
            browser.wait(timeout=8)
        except subprocess.TimeoutExpired:
            os.killpg(browser.pid, signal.SIGKILL)
            browser.wait()
        browser.stdout.close()
        if browser.stdin:
            try:
                browser.stdin.close()
            except BrokenPipeError:
                pass

    def switch_vt(self, number):
        with open("/dev/tty0", "rb") as console:
            fcntl.ioctl(console.fileno(), 0x5606, number)  # VT_ACTIVATE
        active = Path("/sys/class/tty/tty0/active")
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            if active.read_text().strip() == f"tty{number}":
                return
            time.sleep(.05)
        raise OSError(f"Could not activate tty{number}")

    def resume_native(self, notice=""):
        self.notice = notice
        self.pending_foreground = None
        self.browser_request = None
        if self.native is None:
            self.switch_vt(1)
            self.start_native()
        else:
            self.render()
        self.browser_foreground = False

    def cancel_browser_launch(self):
        if self.browser_request:
            self.send("studio_browser_cancel", id=self.browser_request)
            self.resume_native()

    def browser_loading_page(self):
        width, height = self.viewport()
        card = min(380, width - 36)
        x, y = (width - card) // 2, height // 2 - 108
        self.widget("browser_loading", "box", x, y, card, 216, background="#131c2a", radius=16)
        self.label("browser_loading_title", "Opening app…", x + 16, y + 28, card - 32, 38,
                   font=26, weight=700, align="center")
        status = self.chromium_status()
        self.chromium_footer_text = status["text"]
        self.widget("chromium_status", "label", x + 16, y + 84, card - 32, 32,
                    font=18, align="center", **status)
        self.button("browser_loading_cancel", "‹ Back", x + (card - 140) // 2, y + 146, 140,
                    self.click(self.cancel_browser_launch), h=48, align="center",
                    color="#e4ecf4", background="#24364b", radius=11)

    def read_lines(self, stream, kind):
        try:
            for line in stream:
                try:
                    self.events.put((kind, json.loads(line)))
                except ValueError:
                    print("[LVGL] Invalid transport message", file=sys.stderr, flush=True)
        finally:
            if kind == "host":
                self.events.put(("closed", kind))

    def output(self, message):
        if self.native is None:
            return
        self.native.stdin.write(json.dumps(message, ensure_ascii=False) + "\n")
        self.native.stdin.flush()

    def send(self, kind, **payload):
        print(json.dumps({"type": kind, **payload}, ensure_ascii=False), flush=True)

    def widget(self, ident, kind, x, y, w, h, text="", callback=None, **props):
        if self.content_parent and "parent" not in props:
            props["parent"] = self.content_parent
            y -= self.page_origin()
        spec = dict(id=ident, type=kind, x=x, y=y, w=w, h=h, **props)
        if text or kind in ("label", "button", "textarea", "scrolltext"):
            spec["text"] = str(text)
        if callback:
            self.handlers[ident] = callback
        self.widgets.append(spec)

    def button(self, ident, text, x, y, w, callback, h=48, **props):
        self.widget(ident, "button", x, y, w, h, text, callback, **props)

    def label(self, ident, text, x, y, w, h=40, **props):
        self.widget(ident, "label", x, y, w, h, text, **props)

    def click(self, function):
        return lambda event: function() if event["event"] == "click" else None

    def patch(self, **updates):
        self.output({"cmd": "patch", "updates": updates})

    def navigate(self, page):
        self.page = page
        self.notice = ""
        self.send("studio_chat_active", active=page == "chat")
        self.send("button", action="release")
        if page == "apps":
            self.long_press.clear()
            self.send("studio_list")
        if page == "conversations":
            self.send("get_conversations")
        self.render()

    def render(self):
        focused = self.page == "session" and not self.browser_request and self.native is not None
        if focused != getattr(self, "voice_focus", False):
            self.voice_focus = focused
            if not focused and self.voice_state != "idle":
                self.send("studio_voice_cancel", id=self.app_id)
                self.voice_source = None
                self.voice_state = "idle"
            self.send("studio_voice_focus", active=focused)
        if self.native is None:
            return
        self.handlers = {}
        self.widgets = []
        if self.browser_request:
            self.browser_loading_page()
            self.output({"cmd": "scene", "background": BG, "widgets": self.widgets})
            return
        if self.page == "chat" and self.status.get("camera_mode"):
            width, height = self.viewport()
            path = ""
            if self.status.get("camera_shot") == "saved":
                path = "A:" + self.status["capture_image_path"]
            elif self.media_key == "camera":
                path = "A:" + str(CAMERA_FRAME)
            self.widget("media", "image", 0, 0, width, height, path=path)
            self.button("camera_back", "‹", 10, 10, 58, self.click(lambda: self.send("camera_back")),
                        h=58, font=48, weight=600)
            if self.status.get("camera_preview_error"):
                self.label("camera_error", self.status["camera_preview_error"],
                           16, height // 2 - 48, width - 32, 96, font=18, align="center")
                self.output({"cmd": "scene", "background": "#000000", "widgets": self.widgets})
                return
            if self.status.get("camera_rotation") is not None:
                self.button("camera_rotate", text="↻", callback=self.click(self.rotate_camera),
                            y=10, w=58, h=58, radius=12, font=36, **self.camera_rotation_control())
            self.button("shutter", "", (width - 80) // 2, height - 104, 80,
                        self.click(lambda: self.send("camera_shutter")), h=80, radius=40,
                        background="#ffffff", border="#46505c", borderWidth=4)
            self.output({"cmd": "scene", "background": "#000000", "widgets": self.widgets})
            return
        self.web_header()
        if self.page in ("settings", "conversations", "exit_confirm"):
            self.chat_page()
            self.overlay(self.page)
        elif self.page in ("session", "app_settings"):
            self.apps_page()
            self.overlay(self.page)
        elif self.page in ("chat", "apps"):
            width,height=self.viewport()
            origin=self.page_origin()
            self.widget("pager","box",-width*int(self.page=="apps"),origin,width*2,height-origin,background=BG)
            for index,page in enumerate(("chat","apps")):
                self.widget("page_"+page,"box",index*width,0,width,height-origin,parent="pager",background=BG)
                self.content_parent="page_"+page
                (self.chat_page if page=="chat" else self.apps_page)()
            self.content_parent=None
        if self.notice and self.page != "session":
            width,height=self.viewport()
            self.label("notice", self.notice, 19,height-48,width-38,36,font=14,color="#fda58e")
        self.output({"cmd": "scene", "background": BG, "widgets": self.widgets,
                     "pager": int(self.page=="apps") if self.page in ("chat","apps") else -1,
                     "chatReset": self.chat_reset})
        self.chat_reset=False


    def camera_rotation_control(self):
        visible = self.status.get("camera_shot") not in ("pending", "saved")
        return {"x": self.viewport()[0] - 68 if visible else -60}

    def rotate_camera(self):
        self.patch(camera_rotate={"color": FG})
        self.send("camera_rotate")

    def battery_widgets(self):
        shell = self.rect("batteryShell", "chat")
        level = self.status.get("battery_level")
        width = round((shell["w"] - 6) * min(100, max(0, level or 0)) / 100)
        # Keep the overlay offscreen when inactive so a state patch can reveal
        # it without rebuilding the page or disturbing an open settings panel.
        bolt_x = round(shell["x"] + (shell["w"] - 17) / 2)
        return {
            "battery_fill": {"w": width, "background": self.status.get("battery_color") or ACCENT},
            "battery_bolt": {"x": bolt_x if self.status.get("battery_charging") is True else -17},
            "battery_text": {"text": f"{level}%" if level is not None else "--%"},
        }

    def emoji_path(self, emoji):
        name = "-".join(f"{ord(char):x}" for char in emoji if ord(char) != 0xfe0f)
        source = ROOT / "python/emoji_svg" / (name + ".svg")
        if not source.is_file():
            source = ROOT / "python/emoji_svg/1f634.svg"
        cache = ROOT / "data/lvgl-media"
        cache.mkdir(parents=True, exist_ok=True)
        output = cache / (source.stem + ".png")
        if not output.exists():
            import cairosvg
            cairosvg.svg2png(url=str(source), write_to=str(output), output_width=128, output_height=128)
        return "A:" + str(output)

    def chat_region(self):
        start=self.rect("chatMessages","chat")
        record=self.rect("recordBtn","chat")
        return (round(start["x"]),round(start["y"]),round(start["w"]),
                max(40,round(record["y"]-start["y"]-24)))

    def chat_widgets(self):
        width = self.chat_region()[2]
        if self.display_mode=="classic":
            text=self.status.get("text","")
            path,w,h=self.text_renderer.render(text,width,size=20,line_height=31,
                                               tool_placeholders=self.status.get("tool_placeholders", {}))
            specs = [dict(id="chat_classic",type="image",x=0,y=0,w=w,h=h,path=path,parent="chat_messages")]
        else:
            specs = self.chat_bubbles(width)

        terminal = self.status.get("terminal_text", "")
        if terminal:
            y = specs[-1]["y"] + specs[-1]["h"] + 8 if specs else 3
            path, w, h = self.text_renderer.render(terminal, width, size=12, line_height=16,
                                                  color=ACCENT, background="#000000", padding=(8, 6))
            specs.append(dict(id="command_terminal", type="image", parent="chat_messages",
                              x=0, y=y, w=w, h=h, path=path))
        return specs

    def chat_bubbles(self, width):
        import hashlib
        specs = []
        y = 3
        for index,message in enumerate(self.messages):
            user=message.get("role")=="user"
            tool_display={} if user else message.get("tool_display", {})
            text=tool_display.get("text",message.get("text",""))
            if not text:
                continue
            path,w,h=self.text_renderer.render(text,round(width*.86),background="#174b3e" if user else "#1d293a",
                                               user=user,padding=(12,8),tool_placeholders=tool_display.get("placeholders"))
            key=hashlib.sha256(str(message.get("key",index)).encode()).hexdigest()[:16]
            specs.append(dict(id="chat_msg_"+key,type="image",x=width-w if user else 0,y=y,w=w,h=h,path=path,parent="chat_messages"))
            y+=h+10
        state=self.status.get("status","").lower()
        if not self.messages or state in ("listening","recognizing","error"):
            text=self.status.get("text","")
            if text:
                path,w,h=self.text_renderer.render(text,width,color="#b9cadb",padding=(0,4),
                                                   tool_placeholders=self.status.get("tool_placeholders", {}))
                specs.append(dict(id="chat_status",type="image",x=0,y=y-4 if self.messages else 9,w=w,h=h,path=path,parent="chat_messages"))
        return specs

    def refresh_chat(self):
        specs=self.chat_widgets()
        if self.chat_reset or tuple(spec["id"] for spec in specs)!=self.chat_ids:
            self.render()
        else:
            self.output({"cmd":"patch","updates":{spec["id"]:{key:spec[key] for key in ("x","y","w","h","path")} for spec in specs}})

    def chat_page(self):
        self.web("emoji", "image", "emojiText", "chat", path=self.emoji_path(self.status.get("emoji", "😴")))
        region=self.chat_region()
        self.widget("chat_messages","container",*region,background=BG,borderWidth=0,radius=0)
        specs=self.chat_widgets()
        self.widgets.extend(specs)
        self.chat_ids=tuple(spec["id"] for spec in specs)
        self.skin_button("record", "recordBtn", self.chat_record)
        self.skin_button("menu", "menuBtn", self.click(lambda: self.navigate("settings")))
        self.skin_button("conversations", "conversationBtn", self.click(lambda: self.navigate("conversations")))
        if self.status.get("camera_available"):
            self.skin_button("camera", "cameraEntryBtn", self.click(lambda: self.send("camera_open")))
        if self.status.get("image"):
            screen = self.rect("chatPage", "chat")
            self.widget("media", "image", round(screen["x"]), round(screen["y"]), round(screen["w"]), round(screen["h"]),
                        path="A:/tmp/whisplay-lvgl-media.png")
        if self.status.get("music_duration_ms"):
            self.label("music_time", str(round(self.status.get("music_progress", 0) / 1000)) + " / " +
                       str(round(self.status["music_duration_ms"]/1000)), 14, 510, 90, 20, font=12)
            self.widget("music_progress", "bar", 110, 514, 350, 4, min=0, max=100,
                        value=int(100*self.status.get("music_progress",0)/max(1,self.status["music_duration_ms"])))


    def rect(self, key, page=None, index=0):
        size = "640x480" if self.rotation in (90,270) else "480x640"
        items = self.layout[size].get(page or self.page, {}).get(key, [])
        return items[index] if len(items) > index else None

    def css_color(self, value, base="#131c2a"):
        import re
        channels = re.findall(r"[0-9.]+", value or "")
        if len(channels) < 3:
            return base
        alpha = float(channels[3]) if len(channels)>3 else 1
        under = [int(base[i:i+2],16) for i in (1,3,5)]
        rgb = [round(float(channels[i])*alpha+under[i]*(1-alpha)) for i in range(3)]
        return "#" + "".join(f"{v:02x}" for v in rgb)

    def web(self, ident, kind, key, page=None, callback=None, index=0, **extra):
        rect = self.rect(key,page,index)
        if not rect:
            return
        props = dict(font=round(rect["font"]), weight=int(rect.get("weight","400")) if rect.get("weight","400").isdigit() else 400,
                     color=self.css_color(rect.get("color")), radius=round(float(rect["radius"].split("px")[0])) if "px" in rect["radius"] else 0)
        if kind in ("button","textarea","dropdown","box","container"):
            props.update(background=self.css_color(rect.get("background")),border=self.css_color(rect.get("border")),
                         borderWidth=1)
        geometry={key:extra.pop(key,rect[key]) for key in ("x","y","w","h")}
        props.update(extra)
        x,y,w,h=(round(geometry[v]) for v in ("x","y","w","h"))
        if self.parent_panel:
            x-=self.parent_panel[0]; y-=self.parent_panel[1]
            props["parent"]="panel"
        self.widget(ident,kind,x,y,w,h,callback=callback,**props)

    def skin_button(self, ident, original, callback, page="chat", **geometry):
        size="640x480" if self.rotation in (90,270) else "480x640"
        icon=ROOT/"native/whisplay-plus-lvgl/assets"/f"{size}-{original}.png"
        self.web(ident,"imagebutton",original,page,callback,icon="A:"+str(icon),**geometry)

    def header_updates(self):
        net = self.rect("netIcon", "chat")
        apps = self.rect("appsTab", "chat")
        shell = self.rect("batteryShell", "chat")
        count = sum(bool(self.status.get(flag)) for _, flag, _ in STATUS_ICONS)
        x = net["x"]
        # Anchor at the battery and tighten the gaps only when all the visible
        # icons would otherwise cover the App tab on a portrait panel.
        step = shell["x"] - x
        if count > 1:
            step = min(step, (x - apps["x"] - apps["w"] - 4) / (count - 1))
        updates = self.battery_widgets()
        for ident, flag, _ in reversed(STATUS_ICONS):
            visible = self.status.get(flag)
            updates[ident] = {"x": round(x) if visible else -round(net["w"]) - 1}
            if visible:
                x -= step
        apps_page = self.page in ("apps", "session", "app_settings")
        updates["status"] = {"text": "Apps" if apps_page else self.status.get("status", "starting")}
        updates["led"] = {"background": self.status.get("RGB") or "#000055"}
        return updates

    def web_header(self):
        self.parent_panel=None
        page="apps" if self.page in ("apps","session","app_settings") else "chat"
        header = self.header_updates()
        self.web("led","box","ledDot","chat",radius=6,borderWidth=0,**header["led"])
        self.web("status","label","statusText","chat",w=120,**header["status"])
        self.web("chat","button","chatTab","chat",self.click(lambda:self.navigate("chat")),text="CHAT",
                 background=BG,border=BG,borderWidth=0,radius=0,color="#e4ecf4" if page=="chat" else "#8491a3",align="center")
        self.web("apps","button","appsTab","chat",self.click(lambda:self.navigate("apps")),text="APP",
                 background=BG,border=BG,borderWidth=0,radius=0,color="#e4ecf4" if page=="apps" else "#8491a3",align="center")
        for ident, _, filename in STATUS_ICONS:
            self.web(ident, "image", "netIcon", "chat", **header[ident],
                     path="A:" + str(ROOT/"web/whisplay-hat-plus/img"/filename))
        self.web("battery_shell","box","batteryShell","chat",background=BG,border="#54585e",borderWidth=1,radius=0)
        shell=self.rect("batteryShell","chat")
        self.widget("battery_fill", "box", round(shell["x"]+3), round(shell["y"]+3),
                    h=8, **header["battery_fill"])
        self.widget("battery_tip","box",round(shell["x"]+30),round(shell["y"]+4),2,6,background="#7f8a99")
        bolt = ROOT / "native/whisplay-plus-lvgl/assets/battery-charging.png"
        self.widget("battery_bolt", "image", y=round(shell["y"]+(shell["h"]-20)/2),
                    w=17, h=20, path="A:"+str(bolt), **header["battery_bolt"])
        self.web("battery_text", "label", "batteryText", "chat", w=44, font=14, color="#7f8a99",
                 **header["battery_text"])

    def panel_rect(self, page):
        studio=page in ("session","app_settings")
        key=".menu-panel.studio-panel" if studio else ".menu-panel"
        anchor=self.rect("studioClose" if studio else "conversationClose" if page=="conversations" else "menuClose",page)
        size="640x480" if self.rotation in (90,270) else "480x640"
        candidates=self.layout[size].get(page,{}).get(key,[])
        if anchor:
            x=anchor["x"]+anchor["w"]/2;y=anchor["y"]+anchor["h"]/2
            return next((r for r in candidates if r["x"]<=x<r["x"]+r["w"] and r["y"]<=y<r["y"]+r["h"]),None)
        return None

    def overlay(self, page):
        self.widget("shade","box",0,0,640 if self.rotation in (90,270) else 480,
                    480 if self.rotation in (90,270) else 640,background="#000000",opacity=179)
        if page == "exit_confirm":
            width, height = self.viewport()
            card_width = min(420, width - 32)
            card_height = 136
            self.widget("exit_dialog", "box", (width - card_width) // 2, (height - card_height) // 2,
                        card_width, card_height, background="#131c2a", radius=14)
            self.label("exit_question", "Exit Whisplay AI Chatbot?", 16, 20, card_width - 32, 32,
                       parent="exit_dialog", font=18, align="center")
            button_width = (card_width - 44) // 2
            self.button("exit_cancel", "Cancel", 16, 72, button_width,
                        self.click(lambda: self.navigate("settings")), parent="exit_dialog")
            self.button("exit_accept", "Exit", 28 + button_width, 72, button_width,
                        self.click(lambda: self.send("exit_app")), parent="exit_dialog", color="#ff9a9a")
            return
        # Same bottom sheet as the web Settings, conversations and generation dialogs.
        rect=self.panel_rect(page)
        if not rect:
            return
        self.widget("panel","container",round(rect["x"]),round(rect["y"]),round(rect["w"]),round(rect["h"]),
                    background="#131c2a",borderWidth=0)
        self.parent_panel=(round(rect["x"]),round(rect["y"]))
        if page == "settings":
            self.settings_page()
        elif page=="conversations":
            self.conversations_page()
        elif page=="session":
            self.session_page()
        else:
            self.app_settings_page()
        self.parent_panel=None

    def chat_text(self):
        if self.messages:
            return "\n\n".join(("You  " if m.get("role") == "user" else "AI  ") + m.get("text", "")
                              for m in self.messages[-8:])
        return self.status.get("text", "")

    def chat_record(self, event):
        if event["event"] in ("press", "release"):
            self.send("button", action=event["event"])

    def settings_page(self):
        self.web("settings_close","button","menuClose","settings",self.click(lambda:self.navigate("chat")),text="×",align="center",borderWidth=0)
        self.widget("settings_title","label",14,20,350,30,parent="panel",text="Settings",font=18,weight=600,color=FG)
        for i,title in enumerate(("VOLUME","CONVERSATION DISPLAY","INTERFACE","SCREEN ROTATION","APPLICATION")):
            self.web(f"setting_label_{i}","label",".menu-label","settings",index=i,text=title,color="#7f8a99",font=13)
        self.web("volume","slider","volumeSlider","settings",lambda e:self.send("set_volume",percent=e.get("value",50)) if e["event"]=="change" else None,
                 value=self.volume,min=0,max=100,y=self.rect("volumeSlider","settings")["y"]+12,h=10,radius=5)
        self.web("volume_label","label","volumeValue","settings",text=f"{self.volume}%",font=14,align="right")
        auto=self.rect("autoListeningToggle","settings")
        self.widget("auto_label","label",round(auto["x"]),round(auto["y"]-self.parent_panel[1]+12),300,24,
                    parent="panel",text="Auto Listening",font=16,color=FG)
        self.widget("auto","switch",415,round(auto["y"]-self.parent_panel[1]+10),44,24,
                    parent="panel",value=int(self.auto),callback=lambda e:self.send("set_auto_listening",enabled=bool(e.get("value"))) if e["event"]=="change" else None)
        display=self.rect("displayModeSetting","settings")
        for i,(mode,title) in enumerate((("bubbles","Chat bubbles"),("classic","Classic"))):
            self.button("display_"+mode,title,14+i*230,round(display["y"]-self.parent_panel[1]+28),220,
                        self.click(lambda m=mode:self.choose_display(m)),h=44,parent="panel",font=16,
                        background="#212a37",color="#44f28a" if self.display_mode==mode else FG,
                        border="#44f28a" if self.display_mode==mode else "#303b49",radius=10)
        self.web("ui_mode","label","interfaceMode","settings",
                 text="LVGL" if self.configured_mode=="lvgl" else "Web",font=14,color=FG,w=90,h=24)
        rotation=self.rect("rotationSetting","settings")
        for i,angle in enumerate((0,90,180,270)):
            self.button("rotate_"+str(angle),f"{angle}°",14+i*115,round(rotation["y"]-self.parent_panel[1]+28),105,
                        self.click(lambda a=angle:self.rotate({"event":"change","value":a//90})),h=44,parent="panel",font=16,
                        background="#212a37",color="#44f28a" if self.rotation==angle else FG,
                        border="#44f28a" if self.rotation==angle else "#303b49",radius=10)
        self.web("exit","button","exitAppBtn","settings",self.click(lambda: self.navigate("exit_confirm")),text="⇥  Exit App",
                 color="#ff8b8b",background="#261f2d",border="#3b3f4a",radius=12,align="center")

    def choose_display(self, mode):
        self.display_mode=mode
        self.persist_preferences()
        self.render()

    def persist_preferences(self):
        self.preferences.parent.mkdir(exist_ok=True)
        temporary=self.preferences.with_suffix(".tmp")
        temporary.write_text(json.dumps({"rotation":self.rotation,"display_mode":self.display_mode}))
        temporary.replace(self.preferences)

    def rotate(self,event):
        if event["event"]!="change":
            return
        self.rotation=event.get("value",0)*90
        self.persist_preferences()
        self.output({"cmd":"rotation","angle":self.rotation})
        self.render()


    def conversations_page(self):
        self.web("conversations_close","button","conversationClose","conversations",self.click(lambda:self.navigate("chat")),text="×",align="center",borderWidth=0)
        self.web("conversations_title","label","conversationTitle","conversations",text="Conversations",font=18,weight=600)
        rect=self.rect("conversationList","conversations")
        y=round(rect["y"]-self.parent_panel[1]) if rect else 86
        for item in (self.conversations or {}).get("entries",[]):
            current=item["id"]==(self.conversations or {}).get("activeId")
            self.button("conversation_"+item["id"],item["title"],17,y,446,
                        self.click(lambda ident=item["id"]:self.send("change_conversation",action="select",id=ident)),
                        h=44,parent="panel",font=16,align="left",padding=10,radius=12,
                        background="#1b4238" if current else "#202d42",border="#44f28a" if current else "#465875")
            y+=54
        self.button("new_chat","New chat",14,y+4,96,self.click(lambda:self.send("change_conversation",action="create")),
                    h=44,parent="panel",font=16,background="#202d42",border="#465875",radius=12)


    def apps_page(self):
        grid=self.rect("studioApps","apps")
        width=640 if self.rotation in (90,270) else 480
        columns=4 if width>500 else 3
        tile_width=(width-28-10*(columns-1))/columns
        edge=round(grid["x"])
        footer=self.rect("studioModel","apps")
        self.widget("app_grid","container",edge,round(grid["y"]),round(grid["w"]),round(footer["y"]-grid["y"]-10),background=BG)
        tile_width=(grid["w"]-10*(columns-1))/columns
        for i,app in enumerate(self.apps):
            x=round((i%columns)*(tile_width+10)); y=round((i//columns)*114)
            def tile(event, app=app):
                if event["event"]=="long":
                    self.long_press.add(event["id"]);self.open_session(app["id"])
                elif event["event"]=="click":
                    if event["id"] in self.long_press:self.long_press.discard(event["id"]);return
                    if app.get("revision"):self.open_browser(app["id"])
                    else:self.open_session(app["id"])
            self.button("tile_"+app["id"],"",x,y,round(tile_width),tile,h=104,parent="app_grid",background="#18253a",border="#354866",radius=14)
            self.draw_app_icon("icon_"+app["id"],app["title"],app.get("icon"),x+11,y+14,34,parent="app_grid")
            self.label("name_"+app["id"],app["title"],x+11,y+52,round(tile_width)-22,42,parent="app_grid",font=16,color="#eff4ff",weight=600)
        i=len(self.apps);x=round((i%columns)*(tile_width+10));y=round((i//columns)*114)
        self.button("new_app","+",x,y,round(tile_width),self.click(self.new_app),h=104,font=30,parent="app_grid",
                    color="#92ead5",background="#18253a",border="#40516d",radius=14)
        footer_width = round(footer["w"])
        status_width = 208
        self.web("coding", "label", "studioModel", "apps",
                 text="Coding model  " + (getattr(self, "coding_model", "") or "unavailable"),
                 color="#a9b7ca", font=14, w=footer_width - status_width)
        status = self.chromium_status()
        self.chromium_footer_text = status["text"]
        self.widget("chromium_status", "label", round(footer["x"]) + footer_width - status_width,
                    round(footer["y"]), status_width, round(footer["h"]), font=14, align="right", **status)


    def new_app(self):
        self.app_id = str(uuid.uuid4())
        self.draft = True
        self.values = {}
        self.session = {"id": self.app_id, "title": "New app", "messages": []}
        self.progress = None
        self.canceling_generation = None
        self.notice = ""
        self.page = "session"
        self.render()

    def open_session(self, ident):
        self.app_id = ident
        self.draft = False
        self.values = {}
        self.page = "session"
        self.progress = None
        self.canceling_generation = None
        self.notice = ""
        self.send("studio_session", id=ident)

    def page_origin(self):
        return round(self.rect("chatPage","chat")["y"])

    def viewport(self):
        return (640,480) if self.rotation in (90,270) else (480,640)

    def icon_path(self, name, icon=None, control=False):
        icon=icon or {"symbol":"initial","color":"teal"}
        symbol=name if control else icon.get("symbol","initial")
        palette={"teal":("#234b4e","#b8ffec"),"blue":("#294671","#dbeaff"),
                 "violet":("#493b72","#ebd9ff"),"amber":("#634b27","#ffe3a0"),"rose":("#63394c","#ffd7e2")}
        bg,fg=palette.get(icon.get("color"),palette["teal"])
        shapes={"star":'<path d="m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z"/>',
                "timer":'<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M11 5h2v8h-7v-2h5z"/>',
                "game":'<path d="m12 2 10 10-10 10L2 12z"/>',
                "check":'<path d="m4 12 5 5L21 5" fill="none" stroke="currentColor" stroke-width="3"/>',
                "heart":'<path d="M12 21C-7 8 6-3 12 5 18-3 31 8 12 21z"/>',
                "music":'<path d="M9 4v13m11-15v13M9 4l11-2M9 8l11-2" fill="none" stroke="currentColor" stroke-width="2"/><ellipse cx="6" cy="18" rx="4" ry="3"/><ellipse cx="17" cy="16" rx="4" ry="3"/>',
                "close":'<path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
                "back":'<path d="m15 5-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/>',
                "settings":'<path d="m9 2-1 3-3 1-3 3 2 3-2 3 3 3 3 1 1 3h6l1-3 3-1 3-3-2-3 2-3-3-3-3-1-1-3z" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="1.5"/>'}
        initial=html.escape((name.strip() or "+")[0].upper())
        shape=shapes.get(symbol,f'<text x="12" y="18" text-anchor="middle" font-family="DejaVu Sans,Noto Sans CJK SC" font-weight="bold" font-size="18">{initial}</text>')
        svg=f'<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 34 34"><rect width="34" height="34" rx="9" fill="{bg if not control else "none"}"/><g transform="translate(6 6) scale(.92)" fill="{fg if not control else FG}" color="{fg if not control else FG}">{shape}</g></svg>'
        import hashlib
        cache=ROOT/"data/lvgl-media";cache.mkdir(parents=True,exist_ok=True)
        target=cache/("icon-v2-"+hashlib.sha256(svg.encode()).hexdigest()[:16]+".png")
        if not target.exists():
            if symbol=="initial" and not control:
                from PIL import Image,ImageDraw,ImageFont
                picture=Image.new("RGBA",(96,96));draw=ImageDraw.Draw(picture)
                draw.rounded_rectangle((0,0,95,95),radius=25,fill=bg)
                face=ImageFont.truetype(str(ROOT/"python/NotoSansSC-Bold.ttf"),52)
                draw.text((48,48),(name.strip() or "+")[0].upper(),font=face,fill=fg,anchor="mm")
                picture.save(target)
            else:
                import cairosvg
                cairosvg.svg2png(bytestring=svg.encode(),write_to=str(target))
        return "A:"+str(target)

    def draw_app_icon(self, ident, name, icon, x,y,size,**props):
        self.widget(ident,"image",x,y,size,size,path=self.icon_path(name,icon),**props)

    def studio_title(self, title, width):
        # Match the native 20px bold label, including its CJK fallback.
        from PIL import ImageFont
        import math
        import unicodedata

        cjk = self.text_renderer.face(20, True)
        if not hasattr(self, "title_latin"):
            path = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")
            self.title_latin = ImageFont.truetype(str(path), 20) if path.is_file() else cjk

        def advance(char):
            face = cjk if unicodedata.east_asian_width(char) in "WF" else self.title_latin
            return math.ceil(face.getlength(char))

        text = " ".join(title.splitlines())
        remaining = width - 4
        ellipsis = advance("…")
        cut = 0
        for index, char in enumerate(text):
            remaining -= advance(char)
            if remaining < 0:
                return text[:cut].rstrip() + "…"
            if remaining >= ellipsis:
                cut = index + 1
        return text

    def studio_header(self, page):
        title=self.session.get("title","New app")
        icon_rect=self.rect("studioTitleIcon",page)
        # The captured web rectangle only spans the sample text "New app".
        left = round(self.rect("studioTitleText", page)["x"])
        control = "studioSettingsButton" if page == "session" else "studioClose"
        width = round(self.rect(control, page)["x"]) - left - 12
        self.session_title = self.studio_title(title, width)
        self.web("session_title", "label", "studioTitleText", page,
                 text=self.voice_title(), weight=600, font=20,
                 y=icon_rect["y"] + 3, w=width, h=24)
        self.draw_app_icon("title_icon",title,self.session.get("icon"),round(icon_rect["x"])-self.parent_panel[0],round(icon_rect["y"]-self.parent_panel[1]),30,parent="panel")
        controls=[("session_close","studioClose","close",lambda:self.navigate("apps"))]
        controls.append(("settings_back","studioSettingsBack","back",lambda:self.change_page("session")) if page=="app_settings" else
                        ("app_settings","studioSettingsButton","settings",lambda:self.change_page("app_settings")))
        for ident,key,shape,action in controls:
            self.web(ident,"imagebutton",key,page,self.click(action),icon=self.icon_path(shape,control=True),background="#222e3f",border="#354866",radius=12)

    def studio_progress_card(self, width, y):
        progress = self.progress or {}
        steps = progress.get("steps", [])
        outcome = progress.get("outcome")
        if not steps or outcome in ("published", "reply"):
            return

        card_width = round(width * .9)
        self.widget("build_progress", "box", 3, y, card_width, 42 + len(steps) * 22,
                    parent="app_messages", background="#1c3041", radius=14)
        title = STUDIO_PROGRESS_TITLES.get(outcome, "App generation")
        self.label("build_title", title, 12, 9, card_width - 24, 22,
                   parent="build_progress", font=16, color="#f5f7ff", weight=700)

        for i, step in enumerate(steps):
            row_y = 34 + i * 22
            last = i == len(steps) - 1
            failed = last and outcome in STUDIO_PROGRESS_TITLES
            active = last and not failed
            marker = f"build_marker_{i}"
            if active:
                self.widget(marker, "spinner", 13, row_y + 3, 14, 14,
                            parent="build_progress", color="#92ead5")
            else:
                self.label(marker, "×" if failed else "✓", 12, row_y, 15, 20,
                           parent="build_progress", align="center", font=14,
                           color="#ffb1ad" if failed else "#92ead5")
            label = STUDIO_STEP_LABELS.get(step, step)
            if failed:
                label += " (canceled)" if outcome == "canceled" else " (failed)"
            self.label(f"build_step_{i}", label, 34, row_y,
                       card_width - 46, 20, parent="build_progress", font=14,
                       color="#ffb1ad" if failed else "#f5f7ff" if active else "#c5d2e4")

    def stop_generation(self):
        generation = (self.progress or {}).get("generationId")
        if not generation or self.canceling_generation == generation:
            return
        self.canceling_generation = generation
        self.send("studio_cancel", id=self.app_id, generationId=generation)
        self.render()

    def session_page(self):
        self.studio_header("session")
        region = self.rect("studioMessages", "session")
        messages = self.session.get("messages", [])
        progress = self.progress or {}
        busy = bool(self.session.get("busy"))
        can_cancel = busy and progress.get("generationId") and not progress.get("outcome")
        can_retry = not busy and bool(messages) and messages[-1]["role"] == "user"
        controls_height = 50 if can_cancel or can_retry or self.notice else 0
        self.web("app_messages", "container", "studioMessages", "session",
                 h=round(region["h"]) - controls_height, background="#131c2a", borderWidth=0)
        width = round(region["w"]) - 6
        y = 3
        latest_build = next((i for i in range(len(messages) - 1, -1, -1) if messages[i].get("build")), None)

        def add_run_button(top):
            self.button("run", "Run App", 3, top, 130, self.click(lambda: self.open_browser(self.app_id)),
                        h=42, parent="app_messages", font=16, background="#92ead5",
                        color="#112735", border="#92ead5", radius=10)
            return top + 52

        for i, message in enumerate(messages):
            text = message.get("content", "")
            user = message.get("role") == "user"
            bubble_width = max(100, min(round(width * .9), len(text) * 9 + 70))
            path, message_width, message_height = self.text_renderer.render(
                text, bubble_width - 54, size=16, color="#f5f7ff", line_height=23)
            height = message_height + 14
            x = width - bubble_width if user else 3
            self.widget(f"bubble_{i}", "box", x, y, bubble_width, height, parent="app_messages",
                        background="#214c50" if user else "#25354d", radius=14)
            self.label(f"speaker_{i}", "You" if user else "AI", x + 9, y + 9, 30, 20,
                       parent="app_messages", font=12, color="#c4efe9", weight=700)
            self.widget(f"message_{i}", "image", x + 45, y + 7, message_width, message_height,
                        parent="app_messages", path=path)
            y += height + 10
            if self.session.get("revision") and i == latest_build:
                y = add_run_button(y)
        if self.session.get("revision") and latest_build is None:
            y = add_run_button(y)
        if not messages and not progress.get("steps"):
            self.label("empty_session", "What should your app do?", 3, y, width, 25,
                       parent="app_messages", font=16, color="#b8c5da")
        self.studio_progress_card(width, y)

        form = self.rect("studioForm", "session")
        action_width = 158 if can_cancel else 94 if can_retry else 0
        action_y = round(form["y"]) - self.parent_panel[1] - controls_height
        if self.notice:
            self.label("notice", self.notice, round(form["x"]) - self.parent_panel[0], action_y,
                       round(form["w"]) - action_width - 8, 42, parent="panel",
                       font=14, color="#ffb1ad")
        if action_width:
            x = round(form["x"] + form["w"]) - self.parent_panel[0] - action_width
            stopping = can_cancel and self.canceling_generation == progress["generationId"]
            self.button("cancel" if can_cancel else "retry",
                        ("Stopping…" if stopping else "Stop generation") if can_cancel else "Retry",
                        x, action_y, action_width,
                        None if stopping else self.click(self.stop_generation if can_cancel else self.retry_generation),
                        h=42, parent="panel", font=15, background="#18253a", radius=10,
                        border="#9a5a59" if can_cancel else "#405573",
                        color="#ffb1ad" if can_cancel else FG)
        self.web("prompt","textarea","studioInput","session",text=self.values.get("prompt",""),placeholder="Describe your app…",font=16,background="#0d1624",border="#465875",radius=10,padding=10)
        self.skin_button("voice","studioVoice",self.app_voice,"session")
        self.web("send","button","studioSend","session",self.click(self.generate),text="Send",background="#92ead5",color="#112735",radius=12,align="center")

    def change_page(self, page):
        self.page = page
        self.render()

    def draft_payload(self):
        if not self.draft:
            return {}
        result={"create":True}
        if self.session.get("title") and self.session["title"]!="New app":
            result["title"]=self.session["title"]
        if self.session.get("icon"):
            result["icon"]=self.session["icon"]
        return result

    def retry_generation(self):
        self.notice = ""
        self.send("studio_retry", id=self.app_id)
        self.render()

    def generate(self):
        text = self.values.get("prompt", "").strip()
        if not text or self.session.get("busy"):
            return
        self.notice = ""
        self.send("studio_send", id=self.app_id, text=text, **self.draft_payload())
        self.values["prompt"] = ""
        self.patch(prompt={"text": ""})

    def voice_title(self):
        return {"starting": "Starting mic…", "recording": "Recording…",
                "transcribing": "Transcribing…"}.get(
                    getattr(self, "voice_state", "idle"), self.session_title)

    def show_voice(self, state):
        self.voice_state = state
        self.patch(session_title={"text": self.voice_title()})

    def app_voice(self, event, source="touch"):
        if not self.voice_focus:
            return
        if event["event"] == "press":
            if self.session.get("busy") or self.voice_state != "idle":
                return
            self.voice_source = source
            self.show_voice("starting")
            if self.notice:
                self.notice = ""
                self.patch(notice={"text": ""})
            self.send("studio_voice_start", id=self.app_id, **self.draft_payload())
        elif event["event"] == "release" and self.voice_source == source:
            self.voice_source = None
            self.show_voice("transcribing")
            self.send("studio_voice_stop", id=self.app_id)

    def app_settings_page(self):
        self.studio_header("app_settings")
        self.web("app_name","textarea","studioName","app_settings",text=self.values.get("app_name",self.session.get("title","")),font=16,background="#18253a",border="#405573",radius=10,padding=8)
        icon=self.session.get("icon") or {"symbol":"initial","color":"teal"}
        symbols=["initial","star","timer","game","check","music","heart"];colors=["teal","blue","violet","amber","rose"]
        selected_symbol=int(self.values.get("app_icon",symbols.index(icon["symbol"])))
        selected_color=int(self.values.get("app_color",colors.index(icon["color"])))
        for ident,key,options,value in (("app_icon","studioIconSymbol",symbols,selected_symbol),("app_color","studioIconColor",colors,selected_color)):
            self.web(ident,"dropdown",key,"app_settings",lambda e:self.render() if e["event"]=="change" else None,
                     options=[item.title() for item in options],value=value,background="#18253a",border="#405573",color=FG,radius=10,padding=8,font=16)
        self.web("save_app","button","studioSaveSettings","app_settings",self.click(self.save_app),text="Save",align="center",color="#112735",background="#92ead5",radius=10,font=16)
        name=self.rect("studioName","app_settings")
        self.widget("name_caption","label",round(name["x"]),round(name["y"]-self.parent_panel[1]-27),round(name["w"]),20,parent="panel",text="Name",font=16)
        self.web("icon_caption","label","studioIconLabel","app_settings",text="Icon",font=14)
        self.web("color_caption","label","studioColorLabel","app_settings",text="Color",font=14)
        self.web("preview","image","studioIconPreview","app_settings",path=self.icon_path(self.values.get("app_name",self.session.get("title","App")),{"symbol":symbols[selected_symbol],"color":colors[selected_color]}))
        save=self.rect("studioSaveSettings","app_settings");y=round(save["y"]-self.parent_panel[1])
        if not self.draft:
            self.button("delete_app","Delete app",round(name["x"]),y,130,self.click(self.confirm_delete),h=42,parent="panel",font=16,color="#ff9a9a",background="#352336",border="#75424f",radius=10)
        if self.delete_confirm:
            self.widget("delete_question","label",round(name["x"]),y+54,round(name["w"]),40,parent="panel",text="Delete this app and its conversation?",font=16)
            self.button("delete_cancel","Cancel",round(name["x"]),y+104,130,self.click(self.cancel_delete),parent="panel")
            self.button("delete_accept","Delete",round(name["x"])+146,y+104,130,self.click(lambda:self.send("studio_delete",id=self.app_id)),parent="panel",color="#ff9a9a")

    def confirm_delete(self):
        self.delete_confirm=True
        self.render()

    def cancel_delete(self):
        self.delete_confirm=False
        self.render()


    def save_app(self):
        icon=self.session.get("icon") or {"symbol":"initial","color":"teal"}
        symbols=["initial","star","timer","game","check","music","heart"];colors=["teal","blue","violet","amber","rose"]
        settings={"title":self.values.get("app_name",self.session.get("title","App")),
                  "icon":{"symbol":symbols[int(self.values.get("app_icon",symbols.index(icon["symbol"])))],
                          "color":colors[int(self.values.get("app_color",colors.index(icon["color"])))]}}
        if self.draft:
            self.session.update(settings)
            self.page="session"
            self.render()
        else:
            self.send("studio_settings",id=self.app_id,settings=settings)

    def chromium_status(self):
        if self.browser_warm and not getattr(self, "awaiting_paint", False):
            return {"text": "Chromium · Ready", "color": "#92ead5"}
        if getattr(self, "prewarm_paused", False):
            return {"text": "Chromium · On demand", "color": "#a9b7ca"}
        if not self.browser_prewarm and self.browser_started_at is None:
            return {"text": "Chromium · Idle", "color": "#a9b7ca"}
        elapsed = int(time.monotonic() - self.browser_started_at) if self.browser_started_at is not None else 0
        minutes, seconds = divmod(elapsed, 60)
        return {"text": f"Chromium · Loading {minutes:02d}:{seconds:02d}", "color": "#a9b7ca"}

    def refresh_chromium_footer(self):
        if self.native is None or (not self.browser_request and self.page not in ("chat", "apps")):
            return
        status = self.chromium_status()
        if status["text"] != self.chromium_footer_text:
            self.chromium_footer_text = status["text"]
            self.patch(chromium_status=status)

    def browser_root(self):
        root = os.getenv("WHISPLAY_HAT_PLUS_APP_BROWSER_ROOT")
        if root and Path(root, "usr/local/sbin/whisplay-kiosk-session").is_file():
            return root
        return None

    def schedule_browser_start(self, delay):
        if getattr(self, "prewarm_paused", False):
            return
        if self.browser_prewarm and self.browser is None and self.browser_start_at is None and self.browser_root():
            self.browser_start_at = time.monotonic() + delay

    def start_browser(self, root):
        self.prewarm_paused = False
        self.browser_start_at = None
        self.browser_started_at = time.monotonic()
        port = int(os.getenv("WHISPLAY_HAT_PLUS_PORT", "17881"))
        self.stop_native()
        try:
            checkpoint = (self.browser_prewarm and self.browser_request is None and
                          os.getenv("WHISPLAY_HAT_PLUS_CHROMIUM_CHECKPOINT", "").strip().lower() == "true" and
                          Path(root, "usr/local/sbin/whisplay-chromium-checkpoint").is_file())
            self.browser = subprocess.Popen(
                ["/usr/sbin/chroot", root, "/usr/local/sbin/whisplay-kiosk-session",
                 f"http://127.0.0.1:{port}/?appKiosk=1", "background",
                 *(["prewarm"] if checkpoint else [])],
                stdin=subprocess.PIPE if checkpoint else subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=sys.stderr,
                start_new_session=True, text=True,
            )
            threading.Thread(target=self.read_lines, args=(self.browser.stdout, "browser"), daemon=True).start()
        except OSError as error:
            self.browser_started_at = None
            print(f"[LVGL] Chromium startup failed: {error}", file=sys.stderr, flush=True)
            if self.browser_request:
                self.send("studio_browser_cancel", id=self.browser_request)
            self.prewarm_paused = self.browser_prewarm
            self.resume_native("Chromium could not be started." if self.browser_request else "")

    def checkpoint_command(self, command):
        stream = self.browser.stdin if self.browser else None
        if stream and not stream.closed:
            try:
                stream.write(command + "\n")
                stream.flush()
            except BrokenPipeError:
                pass

    def clear_browser_error(self):
        if self.notice in ("Chromium closed.", "Chromium could not be started.", "Chromium did not finish loading."):
            self.notice = ""
            self.render()

    def browser_event(self, event):
        if event.get("event") == "display_ready" and self.native is None:
            self.switch_vt(1)
            self.start_native()
        elif event.get("event") == "checkpoint_ready":
            # Connect only the local kiosk shell. App selection remains in LVGL.
            self.awaiting_paint = True
            self.checkpoint_command("open")
            self.refresh_chromium_footer()
        elif event.get("event") == "checkpoint_painted":
            self.awaiting_paint = False
            self.clear_browser_error()
            self.refresh_chromium_footer()
            pending, self.pending_foreground = self.pending_foreground, None
            if pending:
                self.host(pending)
        elif event.get("event") == "checkpoint_fallback":
            self.awaiting_paint = False
            self.pending_foreground = None
            self.browser_warm = False
            self.browser_started_at = time.monotonic()
            if self.browser_request:
                self.browser_deadline = self.browser_started_at + 480
            self.refresh_chromium_footer()

    def open_browser(self, ident):
        root = self.browser_root()
        if not root:
            self.notice = "Install the Chromium kiosk runtime before opening HTML apps."
            self.render()
            return
        if self.browser_request:
            return
        self.browser_request = ident
        self.browser_deadline = time.monotonic() + (90 if self.browser_warm else 480)
        self.send("studio_chat_active", active=False)
        self.render()
        self.send("studio_browser_prepare", id=ident, rotation=self.rotation)
        if self.browser is None:
            self.start_browser(root)

    def host(self, message):
        kind = message.get("type")
        if kind == "state":
            previous = (bool(self.status.get("camera_mode")),bool(self.status.get("image")), bool(self.status.get("camera_available")))
            old_rotation = self.camera_rotation_control()
            old_header = self.header_updates()
            self.status = message.get("payload", {})
            current = (bool(self.status.get("camera_mode")),bool(self.status.get("image")), bool(self.status.get("camera_available")))
            if previous[0] != current[0]:
                self.camera_frame_version = None
                self.media_key = None
                self.media_next = 0
            if previous != current and self.page == "chat":
                self.render()
            if self.page == "chat" and current[0]:
                rotation = self.camera_rotation_control()
                if self.status.get("camera_rotation") is not None and rotation != old_rotation:
                    self.patch(camera_rotate=rotation)
                return
            if self.page != "runtime":
                updates = {ident: props for ident, props in self.header_updates().items()
                           if props != old_header[ident]}
                if self.page == "chat":
                    updates["emoji"] = {"path": self.emoji_path(self.status.get("emoji", "😴"))}
                if updates:
                    self.patch(**updates)
            self.chat_dirty=True
        elif kind == "camera_rotation_error":
            self.patch(camera_rotate={"color": "#fda58e"})
        elif kind in ("conversation_message", "conversation_transcript"):
            if kind == "conversation_transcript":
                if message.get("id")!=self.transcript_id:
                    self.chat_reset=True
                self.transcript_id=message.get("id")
                self.messages = message.get("messages", [])
            else:
                entry = message.get("message")
                if entry:
                    self.messages = [m for m in self.messages if m.get("key") != entry.get("key")] + [entry]
            self.chat_dirty=True
        elif kind == "conversations":
            self.conversations = message.get("conversations")
            self.messages = message.get("messages", self.messages)
            active=(self.conversations or {}).get("activeId")
            previous_active=getattr(self,"active_conversation",None)
            if active!=previous_active:
                self.chat_reset=True
            if self.page == "conversations" and not message.get("error"):
                # First request opens the list; selecting an item changes activeId.
                active = (self.conversations or {}).get("activeId")
                if getattr(self, "active_conversation", active) != active:
                    self.page = "chat"
                    self.send("studio_chat_active", active=True)
                self.active_conversation = active
            self.active_conversation=active
            self.render()
        elif kind == "volume":
            self.volume = message.get("percent", self.volume)
            if self.page == "settings":
                self.patch(volume_label={"text": f"{self.volume}%"}, volume={"value": self.volume})
        elif kind == "auto_listening":
            self.auto = message.get("enabled", False)
            if self.page == "settings":
                self.patch(auto={"value": int(self.auto)})
        elif kind == "ui_mode":
            self.configured_mode = message.get("mode", self.configured_mode)
            if self.page == "settings":
                self.render()
        elif kind == "studio_list":
            self.browser_warm = message.get("browserReady", False)
            self.schedule_browser_start(1)
            self.apps = message.get("apps", [])
            self.coding_model = message.get("coding", {}).get("model", "")
            if self.page in ("chat","apps"):
                self.render()
        elif kind == "studio_session" and message.get("session", {}).get("id") == self.app_id:
            self.session = message["session"]
            self.progress = message.get("progress")
            if not self.session.get("busy"):
                self.canceling_generation = None
            self.draft = False
            if self.page in ("session", "app_settings"):
                self.render()
        elif kind == "studio_voice_button":
            self.app_voice({"event": "press" if message["pressed"] else "release"}, "physical")
        elif kind == "studio_voice" and message.get("id") == self.app_id and self.voice_focus:
            if message["state"] == "idle":
                self.voice_source = None
                self.show_voice("idle")
            elif self.voice_source:
                self.show_voice(message["state"])
        elif kind == "studio_error":
            if message.get("operation") == "studio_voice_start":
                if message.get("id") != self.app_id or not self.voice_focus:
                    return
                self.voice_source = None
                self.voice_state = "idle"
            print(f"[LVGL] App error: {message.get('error')}", file=sys.stderr, flush=True)
            self.notice = message.get("error", "App request failed")
            self.render()
        elif kind == "studio_deleted":
            self.navigate("apps")
        elif kind == "studio_settings_saved":
            self.notice = "Saved"
            self.page = "session"
            self.render()
        elif kind == "studio_browser_status":
            ready = message.get("ready", False)
            if self.browser_warm and not ready and self.browser is not None:
                self.browser_started_at = time.monotonic()
            self.browser_warm = ready
            if ready:
                if self.awaiting_paint:
                    self.checkpoint_command("ready")
                else:
                    self.clear_browser_error()
            self.refresh_chromium_footer()
        elif kind == "studio_browser_ready" and self.browser_request and message.get("id") == self.browser_request:
            if self.awaiting_paint:
                self.pending_foreground = message
                return
            if not self.browser_foreground:
                self.browser_warm = True
                self.stop_native()
                self.switch_vt(7)
                self.browser_foreground = True
        elif kind == "studio_browser_exited" and self.browser_request and message.get("id") == self.browser_request:
            self.resume_native(message.get("error") or "")
        elif kind == "transport":
            self.notice = message.get("message", "")
            self.render()

    def media(self):
        if self.status.get("camera_mode"):
            shot = self.status.get("camera_shot")
            if shot == "pending":
                return
            if shot == "saved":
                path = self.status["capture_image_path"]
                if self.media_key != path:
                    self.patch(media={"path": "A:" + path})
                    self.media_key = path
                return
            # Both camera providers atomically publish the latest JPEG. LVGL
            # decodes it directly and skips frames superseded between UI ticks.
            try:
                info = CAMERA_FRAME.stat()
            except FileNotFoundError:
                return
            version = (info.st_ino, info.st_mtime_ns)
            if version != self.camera_frame_version:
                self.patch(media={"path": "A:" + str(CAMERA_FRAME)})
                self.camera_frame_version = version
                self.media_key = "camera"
            return

        key = self.status.get("image")
        if not key or key == self.media_key or time.monotonic() < self.media_next:
            return
        self.media_next = time.monotonic() + 2
        try:
            from PIL import Image
            port = int(os.getenv("WHISPLAY_HAT_PLUS_PORT", "17881"))
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/image", timeout=.5) as response:
                image = Image.open(io.BytesIO(response.read(8 * 1024 * 1024)))
            image.thumbnail((440,330))
            target = Path("/tmp/whisplay-lvgl-media.png")
            temporary = target.with_suffix(".tmp.png")
            image.convert("RGB").save(temporary)
            temporary.replace(target)
            self.media_key = key
            self.patch(media={"path": "A:" + str(target)})
        except (OSError, ValueError):
            pass

    def run(self):
        try:
            while self.browser is not None or (self.native is not None and self.native.poll() is None):
                if self.browser is not None and self.browser.poll() is not None:
                    # Starting X releases LVGL's display. Never loop through
                    # black screens when startup fails before reaching Ready.
                    self.prewarm_paused = self.browser_prewarm and not self.browser_warm
                    self.stop_browser()
                    if self.browser_request:
                        self.send("studio_browser_cancel", id=self.browser_request)
                        self.resume_native("Chromium closed.")
                    else:
                        print("[LVGL] Background Chromium closed", file=sys.stderr, flush=True)
                        if self.native is None:
                            self.resume_native()
                        else:
                            self.refresh_chromium_footer()
                    self.schedule_browser_start(15)
                if self.browser_start_at is not None and time.monotonic() >= self.browser_start_at:
                    self.browser_start_at = None
                    root = self.browser_root()
                    if self.browser is None and root:
                        self.start_browser(root)
                if self.browser_request and not self.browser_foreground and time.monotonic() >= self.browser_deadline:
                    self.send("studio_browser_cancel", id=self.browser_request)
                    self.resume_native("Chromium did not finish loading.")
                try:
                    kind, event = self.events.get(timeout=.05)
                except queue.Empty:
                    kind = ""
                if kind == "closed":
                    break
                if kind == "host":
                    self.host(event)
                elif kind == "browser":
                    self.browser_event(event)
                elif kind == "touch" and self.native is not None:
                    if event["event"] == "page":
                        self.navigate("apps" if event.get("index")==1 else "chat")
                    if event["event"] == "change":
                        self.values[event["id"]] = event.get("text", event.get("value"))
                    callback = self.handlers.get(event.get("id"))
                    if callback:
                        callback(event)
                if (self.browser_request or self.page == "apps") and (not self.browser_warm or self.awaiting_paint):
                    self.refresh_chromium_footer()
                if self.page == "chat":
                    self.media()
                    if not self.status.get("camera_mode") and not self.browser_request and self.chat_dirty and time.monotonic()>=self.chat_next:
                        self.chat_dirty=False
                        self.chat_next=time.monotonic()+.08
                        self.refresh_chat()
        finally:
            self.stop_browser()
            self.stop_native()


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    Interface().run()
