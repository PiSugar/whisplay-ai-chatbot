#!/usr/bin/env python3
"""Native HAT+ UI controller. JSON lines on stdin/stdout connect to the Node host."""
import json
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
import math
import html

ROOT = Path(__file__).resolve().parents[1]
BG = "#0b1016"
FG = "#e1e8ef"
ACCENT = "#44f28a"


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
        self.native = subprocess.Popen([binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                       text=True, bufsize=1, env=env)
        self.events = queue.Queue()
        self.handlers = {}
        self.values = {}
        self.status = {}
        self.page = "chat"
        self.apps = []
        self.session = {}
        self.progress = None
        self.app_id = ""
        self.draft = False
        self.recording = False
        self.runtime = None
        self.next_tick = 0
        self.backend_next = 0
        self.pending_backend = {}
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
        self.layout = json.loads((ROOT / "native/whisplay-plus-lvgl/assets/web-layout.json").read_text())
        self.long_press = set()
        self.display_mode = "bubbles"
        self.exit_confirm = False
        self.delete_confirm = False
        self.exit_mask = False
        self.return_page = "apps"
        self.configured_mode = "lvgl"
        self.rotation = 0
        self.preferences = ROOT / "data/lvgl-ui.json"
        try:
            preferences = json.loads(self.preferences.read_text())
            self.rotation = preferences.get("rotation", 0)
            self.display_mode = "classic" if preferences.get("display_mode")=="classic" else "bubbles"
        except (OSError, ValueError):
            pass
        self.output({"cmd": "rotation", "angle": self.rotation})
        threading.Thread(target=self.read_lines, args=(sys.stdin, "host"), daemon=True).start()
        threading.Thread(target=self.read_lines, args=(self.native.stdout, "touch"), daemon=True).start()
        self.render()
        self.send("studio_chat_active", active=True)
        self.send("get_volume")
        self.send("get_auto_listening")
        self.send("get_conversations")
        self.send("studio_list")

    def read_lines(self, stream, kind):
        try:
            for line in stream:
                try:
                    self.events.put((kind, json.loads(line)))
                except ValueError:
                    print("[LVGL] Invalid transport message", file=sys.stderr, flush=True)
        finally:
            self.events.put(("closed", kind))

    def output(self, message):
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
        if self.recording:
            self.voice(False, cancel=True)
        if self.runtime:
            self.send("studio_runtime_close", id=self.app_id)
            self.runtime = None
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
        self.handlers = {}
        self.widgets = []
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
        elif self.page == "runtime":
            self.widgets = []
            self.runtime_page()
        if self.notice:
            width,height=self.viewport()
            y=round(self.rect("studioForm","session")["y"])-34 if self.page=="session" else height-48
            self.label("notice", self.notice, 19,y,width-38,36,font=14,color="#fda58e")
        background = self.runtime.get("background", BG) if self.runtime and self.page == "runtime" else BG
        self.output({"cmd": "scene", "background": background, "widgets": self.widgets,
                     "pager": int(self.page=="apps") if self.page in ("chat","apps") else -1,
                     "chatReset": self.chat_reset})
        self.chat_reset=False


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
            rect = self.rect("conversationBtn", "chat")
            self.button("camera", "▣", 413, round(rect["y"]), round(rect["w"]),
                        self.click(lambda: self.send("camera_open")), h=round(rect["h"]), background="#1a1e24", color="#7f8a99")
        if self.status.get("camera_mode") or self.status.get("image"):
            screen = self.rect("chatPage", "chat")
            self.widget("media", "image", round(screen["x"]), round(screen["y"]), round(screen["w"]), round(screen["h"]),
                        path="A:/tmp/whisplay-lvgl-media.png")
        if self.status.get("camera_mode"):
            self.button("camera_back", "‹", 10, 74, 58, self.click(lambda: self.send("camera_back")), h=58)
            self.button("shutter", "●", 200, 536, 80, self.click(lambda: self.send("camera_shutter")), h=80, radius=40)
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

    def skin_button(self, ident, original, callback, page="chat"):
        size="640x480" if self.rotation in (90,270) else "480x640"
        icon=ROOT/"native/whisplay-plus-lvgl/assets"/f"{size}-{original}.png"
        self.web(ident,"imagebutton",original,page,callback,icon="A:"+str(icon))

    def web_header(self):
        self.parent_panel=None
        page="apps" if self.page in ("apps","session","app_settings") else "chat"
        self.web("led","box","ledDot","chat",background=self.status.get("RGB","#000055"),radius=6,borderWidth=0)
        status = "Apps" if page=="apps" else self.status.get("status","starting")
        self.web("status","label","statusText","chat",text=status,w=120)
        self.web("chat","button","chatTab","chat",self.click(lambda:self.navigate("chat")),text="CHAT",
                 background=BG,border=BG,borderWidth=0,radius=0,color="#e4ecf4" if page=="chat" else "#8491a3",align="center")
        self.web("apps","button","appsTab","chat",self.click(lambda:self.navigate("apps")),text="APP",
                 background=BG,border=BG,borderWidth=0,radius=0,color="#e4ecf4" if page=="apps" else "#8491a3",align="center")
        if self.status.get("network_connected"):
            self.web("net","image","netIcon","chat",path="A:"+str(ROOT/"web/whisplay-hat-plus/img/wifi.png"))
        self.web("battery_shell","box","batteryShell","chat",background=BG,border="#54585e",borderWidth=1,radius=0)
        shell=self.rect("batteryShell","chat")
        battery = self.battery_widgets()
        self.widget("battery_fill", "box", round(shell["x"]+3), round(shell["y"]+3),
                    h=8, **battery["battery_fill"])
        self.widget("battery_tip","box",round(shell["x"]+30),round(shell["y"]+4),2,6,background="#7f8a99")
        bolt = ROOT / "native/whisplay-plus-lvgl/assets/battery-charging.png"
        self.widget("battery_bolt", "image", y=round(shell["y"]+(shell["h"]-20)/2),
                    w=17, h=20, path="A:"+str(bolt), **battery["battery_bolt"])
        self.web("battery_text", "label", "batteryText", "chat", font=14, color="#7f8a99",
                 **battery["battery_text"])

    def panel_rect(self, page):
        ref="settings" if page=="exit_confirm" else page
        studio=page in ("session","app_settings")
        key=".menu-panel.studio-panel" if studio else ".menu-panel"
        anchor=self.rect("studioClose" if studio else "conversationClose" if page=="conversations" else "menuClose",ref)
        size="640x480" if self.rotation in (90,270) else "480x640"
        candidates=self.layout[size].get(ref,{}).get(key,[])
        if anchor:
            x=anchor["x"]+anchor["w"]/2;y=anchor["y"]+anchor["h"]/2
            return next((r for r in candidates if r["x"]<=x<r["x"]+r["w"] and r["y"]<=y<r["y"]+r["h"]),None)
        return None

    def overlay(self, page):
        self.widget("shade","box",0,0,640 if self.rotation in (90,270) else 480,
                    480 if self.rotation in (90,270) else 640,background="#000000",opacity=179)
        # Same bottom sheet as the web Settings, conversations and generation dialogs.
        rect=self.panel_rect(page)
        if not rect:
            return
        self.widget("panel","container",round(rect["x"]),round(rect["y"]),round(rect["w"]),round(rect["h"]),
                    background="#131c2a",borderWidth=0)
        self.parent_panel=(round(rect["x"]),round(rect["y"]))
        if page in ("settings","exit_confirm"):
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
        self.web("exit","button","exitAppBtn","settings",self.click(self.confirm_exit),text="⇥  Exit App",
                 color="#ff8b8b",background="#261f2d",border="#3b3f4a",radius=12,align="center")
        if self.exit_confirm:
            self.widget("exit_question","label",24,480,420,30,parent="panel",text="Exit Whisplay AI Chatbot?",font=15,align="center")
            self.button("exit_cancel","Cancel",24,520,200,self.click(self.cancel_exit),parent="panel")
            self.button("exit_accept","Exit",244,520,200,self.click(lambda:self.send("exit_app")),parent="panel",color="#ff9a9a")

    def choose_display(self, mode):
        self.display_mode=mode
        self.persist_preferences()
        self.render()

    def confirm_exit(self):
        self.exit_confirm=True
        self.render()

    def cancel_exit(self):
        self.exit_confirm=False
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
                    if app.get("revision"):self.open_runtime(app["id"])
                    else:self.open_session(app["id"])
            self.button("tile_"+app["id"],"",x,y,round(tile_width),tile,h=104,parent="app_grid",background="#18253a",border="#354866",radius=14)
            self.draw_app_icon("icon_"+app["id"],app["title"],app.get("icon"),x+11,y+14,34,parent="app_grid")
            self.label("name_"+app["id"],app["title"],x+11,y+52,round(tile_width)-22,42,parent="app_grid",font=16,color="#eff4ff",weight=600)
        i=len(self.apps);x=round((i%columns)*(tile_width+10));y=round((i//columns)*114)
        self.button("new_app","+",x,y,round(tile_width),self.click(self.new_app),h=104,font=30,parent="app_grid",
                    color="#92ead5",background="#18253a",border="#40516d",radius=14)
        self.web("coding","label","studioModel","apps",text="Coding model  "+(getattr(self,"coding_model","") or "unavailable"),
                 color="#a9b7ca",font=14)


    def new_app(self):
        self.app_id = str(uuid.uuid4())
        self.draft = True
        self.values = {}
        self.session = {"id": self.app_id, "title": "New app", "messages": []}
        self.progress = None
        self.page = "session"
        self.render()

    def open_session(self, ident):
        self.app_id = ident
        self.draft = False
        self.values = {}
        self.page = "session"
        self.progress = None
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

    def studio_header(self, page):
        title=self.session.get("title","New app")
        icon_rect=self.rect("studioTitleIcon",page)
        self.web("session_title","label","studioTitleText",page,text=title,weight=600,font=20,
                 y=icon_rect["y"]+3,h=24)
        self.draw_app_icon("title_icon",title,self.session.get("icon"),round(icon_rect["x"]),round(icon_rect["y"]-self.parent_panel[1]),30,parent="panel")
        controls=[("session_close","studioClose","close",lambda:self.navigate("apps"))]
        controls.append(("settings_back","studioSettingsBack","back",lambda:self.change_page("session")) if page=="app_settings" else
                        ("app_settings","studioSettingsButton","settings",lambda:self.change_page("app_settings")))
        for ident,key,shape,action in controls:
            self.web(ident,"imagebutton",key,page,self.click(action),icon=self.icon_path(shape,control=True),background="#222e3f",border="#354866",radius=12)

    def session_page(self):
        self.studio_header("session")
        # Bubbles and actions share a scroll region; no fixed portrait positions.
        self.web("app_messages","container","studioMessages","session",background="#131c2a",borderWidth=0)
        region=self.rect("studioMessages","session")
        width=round(region["w"])-6;y=3
        for i,message in enumerate(self.session.get("messages",[])):
            text=message.get("content","")
            user=message.get("role")=="user"
            bubble_width=max(100,min(round(width*.9),len(text)*9+70))
            import unicodedata
            units=sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in text)
            lines=sum(max(1,math.ceil(sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in line)*8/max(1,bubble_width-60))) for line in text.split("\n"))
            message_path,message_width,message_height=self.text_renderer.render(text,bubble_width-54,size=16,color="#f5f7ff",line_height=23)
            height=message_height+14
            x=width-bubble_width if user else 3
            self.widget(f"bubble_{i}","box",x,y,bubble_width,height,parent="app_messages",background="#214c50" if user else "#25354d",radius=14)
            self.label(f"speaker_{i}","You" if user else "AI",x+9,y+9,30,20,parent="app_messages",font=12,color="#c4efe9",weight=700)
            self.widget(f"message_{i}","image",x+45,y+7,message_width,message_height,parent="app_messages",path=message_path)
            y+=height+10
        if self.progress:
            steps=self.progress.get("steps",[])
            self.label("build_progress","\n".join(steps[-8:]),3,y,width-6,max(26,len(steps[-8:])*22),parent="app_messages",font=14,color="#c5d2e4")
            y+=max(26,len(steps[-8:])*22)+10
            if self.progress.get("outcome") is None:
                self.button("cancel","Stop generation",3,y,170,self.click(lambda:self.send("studio_cancel",id=self.app_id,generationId=self.progress.get("generationId"))),h=40,parent="app_messages",font=14)
                y+=50
            elif self.progress.get("outcome")=="failed":
                self.button("retry","Retry",3,y,100,self.click(lambda:self.send("studio_retry",id=self.app_id)),h=40,parent="app_messages",font=14)
                y+=50
        if self.session.get("revision"):
            self.button("run","Run App",3,y,130,self.click(lambda:self.open_runtime(self.app_id)),h=42,parent="app_messages",font=16,background="#92ead5",color="#112735",border="#92ead5",radius=10)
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

    def generate(self):
        text = self.values.get("prompt", "").strip()
        if not text:
            return
        self.send("studio_send", id=self.app_id, text=text, **self.draft_payload())
        self.values["prompt"] = ""
        self.patch(prompt={"text": ""})

    def voice(self, pressed, cancel=False):
        self.recording = pressed
        if pressed:
            self.send("studio_voice_start", id=self.app_id, **self.draft_payload())
        else:
            self.send("studio_voice_cancel" if cancel else "studio_voice_stop", id=self.app_id)

    def app_voice(self, event):
        if event["event"] in ("press", "release"):
            self.voice(event["event"] == "press")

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

    def open_runtime(self, ident):
        print(f"[LVGL] Opening app {ident}", file=sys.stderr, flush=True)
        self.return_page="session" if self.page=="session" else "apps"
        self.exit_mask=False
        self.app_id = ident
        self.send("studio_runtime_open", id=ident)

    def runtime_page(self):
        if not self.runtime:
            return
        # Same hidden left-edge exit interaction as the web application surface.
        for spec in self.runtime["widgets"]:
            self.widgets.append(dict(spec))
            if spec.get("method"):
                self.handlers[spec["id"]] = lambda e, method=spec["method"]: self.backend(
                    method, {"id": e["id"], "value": e.get("value"), "text": e.get("text")}) if e["event"] in ("click", "change") else None
        if self.exit_mask:
            width,height=self.viewport()
            self.widget("exit_shade","gradient",0,0,width,height,background="#000000",callback=self.click(self.dismiss_exit))
            self.button("host_back","‹  Exit",8,height-63,100,self.click(lambda:self.navigate(self.return_page)),h=55,font=20,radius=15,background="#111826",border="#354052")

    def dismiss_exit(self):
        self.exit_mask=False
        self.render()

    def backend(self, method, params=None):
        now = time.monotonic()
        if now < self.backend_next or not self.runtime:
            return
        self.backend_next = now + .016
        request_id = uuid.uuid4().hex
        self.pending_backend[request_id] = now
        self.send("studio_backend", id=self.app_id, requestId=request_id, method=method, params=params or {})

    def host(self, message):
        kind = message.get("type")
        if kind == "state":
            previous = (bool(self.status.get("camera_mode")),bool(self.status.get("image")), bool(self.status.get("camera_available")))
            old_battery = self.battery_widgets()
            self.status = message.get("payload", {})
            current = (bool(self.status.get("camera_mode")),bool(self.status.get("image")), bool(self.status.get("camera_available")))
            if previous != current and self.page == "chat":
                self.render()
            if self.page == "chat":
                self.patch(status={"text": self.status.get("status", "")},
                           emoji={"path": self.emoji_path(self.status.get("emoji", "😴"))})
            if self.page != "runtime":
                battery = self.battery_widgets()
                if battery != old_battery:
                    self.patch(**battery)
            self.chat_dirty=True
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
            self.apps = message.get("apps", [])
            self.coding_model = message.get("coding", {}).get("model", "")
            if self.page in ("chat","apps"):
                self.render()
        elif kind == "studio_session" and message.get("session", {}).get("id") == self.app_id:
            self.session = message["session"]
            self.progress = message.get("progress")
            self.draft = False
            if self.page in ("session", "app_settings"):
                self.render()
        elif kind == "studio_voice":
            self.patch(voice={"text": "Recording..." if message.get("state") == "recording" else "Hold to speak"})
        elif kind == "studio_error":
            print(f"[LVGL] App error: {message.get('error')}", file=sys.stderr, flush=True)
            self.notice = message.get("error", "App request failed")
            self.render()
        elif kind == "studio_deleted":
            self.navigate("apps")
        elif kind == "studio_settings_saved":
            self.notice = "Saved"
            self.page = "session"
            self.render()
        elif kind == "studio_runtime_opened":
            print(f"[LVGL] App opened: {message.get('id')}", file=sys.stderr, flush=True)
            if message.get("mode") != "lvgl" or not message.get("scene"):
                self.notice = "This app belongs to another interface."
                self.send("studio_runtime_close", id=self.app_id)
                self.render()
                return
            self.runtime = message["scene"]
            self.page = "runtime"
            self.send("studio_chat_active", active=False)
            self.render()
            self.backend("init")
            self.next_tick = time.monotonic() + self.runtime.get("tickMs", 1000) / 1000
        elif kind == "studio_backend":
            self.pending_backend.pop(message.get("requestId"), None)
            result = message.get("result")
            if not self.runtime or not isinstance(result, dict):
                return
            if "scene" in result:
                self.runtime = result["scene"]
                self.render()
            if "updates" in result:
                for widget in self.runtime["widgets"]:
                    if widget["id"] in result["updates"]:
                        widget.update(result["updates"][widget["id"]])
                self.output({"cmd": "patch", "updates": result["updates"]})
            if "led" in result:
                self.send("studio_hardware", id=self.app_id, action="led", color=result["led"])
            if "tone" in result:
                self.send("studio_hardware", id=self.app_id, action="tone", **result["tone"])
            if result.get("sensors"):
                self.send("studio_hardware", id=self.app_id, action="start_sensors")
        elif kind == "studio_hardware" and self.runtime:
            payload = message.get("payload", {})
            if payload.get("event") in ("button", "sensors"):
                self.backend(payload["event"], payload)
        elif kind == "transport":
            self.notice = message.get("message", "")
            self.render()

    def media(self):
        camera = self.status.get("camera_mode")
        key = "camera" if camera else self.status.get("image")
        if not key or (not camera and key == self.media_key) or time.monotonic() < self.media_next:
            return
        self.media_next = time.monotonic() + (0.6 if camera else 2)
        try:
            from PIL import Image
            port = int(os.getenv("WHISPLAY_HAT_PLUS_PORT", "17881"))
            endpoint = "camera" if camera else "image"
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/{endpoint}", timeout=.5) as response:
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
            while self.native.poll() is None:
                try:
                    kind, event = self.events.get(timeout=.05)
                except queue.Empty:
                    kind = ""
                if kind == "closed":
                    break
                if kind == "host":
                    self.host(event)
                elif kind == "touch":
                    if event["event"] == "page":
                        self.navigate("apps" if event.get("index")==1 else "chat")
                    if event["event"] == "swipe":
                        if self.page=="runtime" and event.get("direction")=="right" and event.get("startX",999)<=28:
                            self.exit_mask=True;self.render()
                    if event["event"] == "change":
                        self.values[event["id"]] = event.get("text", event.get("value"))
                    callback = self.handlers.get(event.get("id"))
                    if callback:
                        callback(event)
                if self.page == "chat":
                    self.media()
                    if self.chat_dirty and time.monotonic()>=self.chat_next:
                        self.chat_dirty=False
                        self.chat_next=time.monotonic()+.08
                        self.refresh_chat()
                if self.runtime and time.monotonic() >= self.next_tick:
                    self.next_tick = time.monotonic() + self.runtime.get("tickMs", 1000) / 1000
                    self.backend("tick")
                if len(self.pending_backend) > 16:
                    self.pending_backend.clear()
        finally:
            print(f"[LVGL] Renderer exited: {self.native.poll()}", file=sys.stderr, flush=True)
            self.native.terminate()
            try:
                self.native.wait(timeout=4)
            except subprocess.TimeoutExpired:
                self.native.kill()
                self.native.wait()


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    Interface().run()
