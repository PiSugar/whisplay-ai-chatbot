import { z } from "zod";
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const lvglWidget = z.object({
  id: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/),
  type: z.enum(["label", "button", "slider", "switch", "bar", "textarea", "dropdown", "chart", "image"]),
  x: z.number().int().min(0).max(1280),
  y: z.number().int().min(0).max(1280),
  w: z.number().int().min(8).max(1280),
  h: z.number().int().min(8).max(1280),
  text: z.string().max(8000).optional(),
  value: z.number().min(-100000).max(100000).optional(),
  min: z.number().min(-100000).max(100000).optional(),
  max: z.number().min(-100000).max(100000).optional(),
  options: z.array(z.string().max(200)).max(40).optional(),
  points: z.array(z.number().min(-100000).max(100000)).max(200).optional(),
  color: color.optional(), background: color.optional(),
  font: z.number().int().min(12).max(48).optional(),
  method: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/).optional(),
  path: z.string().regex(/^[a-zA-Z0-9_-]+\.png$/).optional(),
}).strict();
export const lvglScene = z.object({
  width: z.literal(480), height: z.literal(640),
  background: color.optional(),
  widgets: z.array(lvglWidget).max(200).refine(items =>
    new Set(items.map(w => w.id)).size === items.length &&
    items.every(w => !w.id.startsWith("host_") && w.x + w.w <= 480 && w.y + w.h <= 640)) ,
  tickMs: z.number().int().min(33).max(60000).optional(),
}).strict();
export type LvglScene = z.infer<typeof lvglScene>;
export const lvglPrompt = `Build a native LVGL touchscreen app for Whisplay HAT Plus.
Submit publishLvglApp with scene containing a serialized JSON object and optional files containing backend.js.
Scene format is {width:480,height:640,background:"#0b1018",widgets:[...],tickMs:1000}.
Each widget has a unique id (letters, digits, underscore or hyphen, starting with a letter), type,
x,y,w,h in logical pixels. Types are label, button, slider, switch, bar, textarea, dropdown and chart.
All content must fit inside 480x640. The host supplies the same left-edge swipe exit gesture as the web interface.
Widget optional fields: text, value, min, max, options (dropdown strings), points (chart numbers),
color, background, font (12..48), method (backend method invoked by a touch).
Fonts include Chinese. Use large touch targets and the user's language.
For logic, include files["backend.js"] defining globalThis.appBackend = {
 handleRequest(method, params, system) { ... return {updates:{widgetId:{text:"...",value:1}}}; }
}. The host calls "init" once, "tick" at tickMs intervals, and each widget's method on a click or value
change with params={id,value,text}. Physical button events call "button" with params={pressed:true/false}.
Sensor samples call "sensors". Return {scene:{...}} for a complete replacement or {updates:{...}} for changes.
Updates may change text,value,points,color,background. Never change IDs or widget types through updates.
Return {led:"#RRGGBB"}, {tone:{frequency:440,durationMs:200}}, or {sensors:true} to use the shared peripherals.
Backend handlers are synchronous, sandboxed, limited to 50 ms, and persist state for this app session.
They have no Node, network, filesystem or timers. The system argument contains battery and board status.
An image widget can use path to a bundled PNG exposed by the host only if available.
There is no HTML, browser, DOM or executable native code in this package. For changes publish the full
updated scene and backend.js. Use reply for necessary clarification. Preserve unaffected behavior.`;
