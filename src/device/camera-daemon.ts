import { randomUUID } from "crypto";
import { execFile } from "child_process";
import { Socket } from "net";
import { resolve } from "path";

let starting: Promise<void> | undefined;

export function ensureCameraDaemon(): Promise<void> {
  // Startup, the web display and HAT+ may all see the same outage.
  if (!starting) {
    starting = new Promise<void>((ready, reject) => {
      execFile("python3", ["camera.py", "--ensure-daemon"], {
        cwd: resolve(__dirname, "../../python"),
        timeout: 15000,
      }, error => error ? reject(error) : ready());
    }).finally(() => { starting = undefined; });
  }
  return starting;
}

export function sendCameraDaemonCommand(
  cmd: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
  const port = parseInt(process.env.WHISPLAY_CAMERA_DAEMON_PORT || "18765", 10);
  return new Promise((resolvePromise, rejectPromise) => {
    const socket = new Socket();
    let responseBuffer = "";
    socket.once("close", () => rejectPromise(new Error(`${cmd}: camera daemon closed the connection`)));
    socket.setTimeout(cmd === "capture" ? 12000 : 2000);
    socket.connect(port, "127.0.0.1", () => {
      socket.write(`${JSON.stringify({ cmd, ...payload })}\n`);
    });
    socket.on("data", (chunk) => {
      responseBuffer += chunk.toString();
      const newline = responseBuffer.indexOf("\n");
      if (newline < 0) return;
      try {
        const response = JSON.parse(responseBuffer.slice(0, newline));
        if (response?.ok) {
          resolvePromise();
        } else {
          rejectPromise(new Error(response?.error || `${cmd} failed`));
        }
      } catch (error) {
        rejectPromise(error);
      }
      socket.destroy();
    });
    socket.on("error", (error) => {
      rejectPromise(error);
      socket.destroy();
    });
    socket.on("timeout", () => {
      rejectPromise(new Error(`${cmd} timed out`));
      socket.destroy();
    });
  });
}

// Each display owns one stream reference. Serialize transitions so closing
// during a cold start cannot leave a late start_stream running forever.
export class CameraPreview {
  private transition: Promise<void> = Promise.resolve();
  private active = false;
  private stream?: { stream_id: string };

  start(onError: (error: Error) => void): void {
    if (this.stream) return;
    const stream = { stream_id: randomUUID() };
    this.stream = stream;
    this.transition = this.transition.then(async () => {
      if (this.stream !== stream) return;
      try {
        await sendCameraDaemonCommand("start_stream", stream);
      } catch (error) {
        // Retry only a refused preview connection, never a shutter.
        if ((error as NodeJS.ErrnoException).code !== "ECONNREFUSED") throw error;
        if (this.stream !== stream) return;
        await ensureCameraDaemon();
        if (this.stream !== stream) return;
        await sendCameraDaemonCommand("start_stream", stream);
      }
      this.active = true;
    }).catch(async error => {
      // The daemon may have accepted the subscription before the reply was lost.
      await this.release(stream);
      if (this.stream === stream) onError(error);
    });
  }

  private async release(stream: { stream_id: string }): Promise<void> {
    try {
      await sendCameraDaemonCommand("stop_stream", stream);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ECONNREFUSED") {
        console.warn("[Camera] Stop stream failed:", error);
      }
    }
  }

  async ready(): Promise<void> {
    const stream = this.stream;
    await this.transition;
    if (!stream || stream !== this.stream || !this.active) throw new Error("Camera preview unavailable");
  }

  stop(): void {
    const stream = this.stream;
    if (!stream) return;
    this.stream = undefined;
    this.transition = this.transition.then(async () => {
      if (!this.active) return;
      this.active = false;
      await this.release(stream);
    });
  }
}
