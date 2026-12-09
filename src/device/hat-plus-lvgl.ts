import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { resolve } from "node:path";
import { WebSocket } from "ws";

/** Owns the native frontend and bridges its JSON messages to the existing local API. */
export class HatPlusLvgl {
  private child?: ChildProcessWithoutNullStreams;
  private socket?: WebSocket;
  private retry?: NodeJS.Timeout;
  private closed = false;

  constructor(private readonly port: number) { this.connect(); }

  private connect(): void {
    if (this.closed) return;
    const socket = new WebSocket(`ws://127.0.0.1:${this.port}/ws`, {
      origin: `http://127.0.0.1:${this.port}`, maxPayload: 1024 * 1024,
    });
    this.socket = socket;
    socket.on("open", () => {
      if (this.closed) { socket.close(); return; }
      const child = spawn("python3", [resolve(__dirname, "../../python/hat-plus-lvgl.py")], { stdio: ["pipe", "pipe", "pipe"] });
      this.child = child;
      let input = "";
      child.stdout.on("data", (chunk: Buffer) => {
        input += chunk.toString();
        let end: number;
        while ((end = input.indexOf("\n")) >= 0) {
          const line = input.slice(0, end); input = input.slice(end + 1);
          if (socket.readyState === WebSocket.OPEN) socket.send(line);
        }
      });
      child.stderr.on("data", chunk => process.stderr.write(chunk));
      child.stdin.on("error", () => {});
      child.on("error", error => console.error("[LVGL] Could not start frontend:", error.message));
      child.on("exit", () => { if (this.child === child) this.child = undefined; socket.close(); });
      child.stdin.write(JSON.stringify({ type: "transport", message: "" }) + "\n");
    });
    socket.on("message", (message, binary) => {
      if (!binary && this.child?.stdin.writable) this.child.stdin.write(message.toString() + "\n");
    });
    socket.on("error", error => console.error("[LVGL] Local transport:", error.message));
    socket.on("close", () => {
      this.child?.kill("SIGTERM");
      if (!this.closed) this.retry = setTimeout(() => this.connect(), 3000);
    });
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.retry);
    this.child?.kill("SIGTERM");
    this.socket?.close();
  }
}
