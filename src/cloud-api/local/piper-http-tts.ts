import * as fs from "fs";
import * as path from "path";
import { getAudioDurationInSeconds } from "get-audio-duration";
import { ChildProcess, execFile, spawn } from "child_process";
import { createConnection } from "node:net";
import { promisify } from "node:util";
import dotenv from "dotenv";
import { ttsDir } from "../../utils/dir";
import { TTSResult, TTSServer } from "../../type";
import { defaultPortMap } from "./common";

dotenv.config();

const piperHttpHost = process.env.PIPER_HTTP_HOST?.trim() || "localhost";
const baseUrl = /^https?:\/\//i.test(piperHttpHost) ? piperHttpHost : `http://${piperHttpHost}`;
const endpoint = URL.canParse(baseUrl) ? new URL(baseUrl) : null;
const piperHttpPort = process.env.PIPER_HTTP_PORT || endpoint?.port || defaultPortMap.piperHttp.toString();
if (endpoint) endpoint.port = piperHttpPort;
const serverUrl = endpoint?.href.replace(/\/$/, "") ?? `${baseUrl}:${piperHttpPort}`;
const piperHttpModel =
  process.env.PIPER_HTTP_MODEL || "en_US-amy-medium";
const pythonPath = process.env.PIPER_HTTP_PYTHON_PATH || "python3";
const piperHttpLengthScale =
  process.env.PIPER_HTTP_LENGTH_SCALE || "1";

const configuredPath = (process.env.PIPER_HTTP_PATH || "").trim();
const explicitPath = configuredPath && !configuredPath.startsWith("/")
  ? `/${configuredPath}`
  : configuredPath;
let detectedPath = "";
const voice = (process.env.PIPER_HTTP_VOICE || "").trim();
const timeout = Number(process.env.PIPER_HTTP_TIMEOUT_SEC || "60");
const requestTimeout = Number.isFinite(timeout) && timeout > 0 ? timeout : 60;
const run = promisify(execFile);
let requestSequence = 0;

const ttsServer = (process.env.TTS_SERVER || "").toLowerCase();

let pyProcess: ChildProcess | null = null;
let stopping = false;

async function startLocalPiper(bindHost: string): Promise<void> {
  const port = Number(piperHttpPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("Invalid Piper HTTP port");
    return;
  }

  // Offline images can already have a systemd-managed Piper on the same port.
  const alreadyListening = await new Promise<boolean>((resolve) => {
    const host = bindHost === "0.0.0.0" ? "127.0.0.1" : bindHost;
    const socket = createConnection({ host, port, timeout: 1000 });
    const finish = (connected: boolean) => {
      socket.destroy();
      resolve(connected);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("timeout", () => finish(false));
  });

  if (stopping) return;
  if (alreadyListening) {
    console.log("Using existing local Piper HTTP server");
    return;
  }

  console.log("Starting Piper HTTP server");
  const args = ["-m", "piper.http_server", "-m", piperHttpModel, "--port", piperHttpPort, "--host", bindHost];
  const noiseScale = process.env.PIPER_HTTP_NOISE_SCALE?.trim();
  const noiseWidthScale = process.env.PIPER_HTTP_NOISE_W_SCALE?.trim();
  if (noiseScale) args.push("--noise-scale", noiseScale);
  if (noiseWidthScale) args.push("--noise-w-scale", noiseWidthScale);
  pyProcess = spawn(pythonPath, args, { detached: true, stdio: "inherit" });
  pyProcess.on("error", () => console.error("Could not start Piper HTTP server"));
}

const bindHost = endpoint?.protocol === "http:" ? endpoint.hostname : "";
const piperStartup = ttsServer === TTSServer.piperhttp &&
  ["localhost", "0.0.0.0", "127.0.0.1"].includes(bindHost)
  ? startLocalPiper(bindHost)
  : undefined;

const piperHttpTTS = async (text: string): Promise<TTSResult> => {
  const id = `${Date.now()}_${process.pid}_${++requestSequence}`;
  const raw = path.join(ttsDir, `piper_http_${id}.wav`);
  const converted = path.join(ttsDir, `piper_http_${id}_converted.wav`);
  let ready = false;
  let stage = "HTTP request";
  try {
    await piperStartup;
    const payload = JSON.stringify({ text, length_scale: Number(piperHttpLengthScale), ...(voice ? { voice } : {}) });
    const requestSynthesis = async (route: string) => {
      const { stdout } = await run("curl", [
        "-sS", "--connect-timeout", "5", "--max-time", String(requestTimeout),
        "--write-out", "%{http_code}", "-H", "Content-Type: application/json",
        "--data-binary", payload,
        "-o", raw, serverUrl + route,
      ]);
      return stdout.trim();
    };

    let route = explicitPath || detectedPath;
    let status = await requestSynthesis(route);
    // Older Piper releases synthesize at POST /; newer ones use POST /synthesize.
    if (!explicitPath && (status === "404" || status === "405")) {
      route = route === "" ? "/synthesize" : "";
      status = await requestSynthesis(route);
    }
    stage = /^\d{3}$/.test(status) ? `HTTP status ${status}` : "invalid HTTP status";
    if (status !== "200") throw new Error();
    stage = "WAV validation";
    const handle = await fs.promises.open(raw, "r");
    try {
      const header = Buffer.alloc(12);
      const { bytesRead } = await handle.read(header, 0, header.length, 0);
      if (bytesRead !== 12 || header.toString("ascii", 0, 4) !== "RIFF" ||
          header.toString("ascii", 8, 12) !== "WAVE") {
        throw new Error("Piper returned no WAV audio");
      }
    } finally {
      await handle.close();
    }
    if (!explicitPath) detectedPath = route;

    // Preserve the format required by the unified Whisplay ALSA device.
    stage = "SoX conversion";
    await run("sox", ["-v", "0.9", raw, "-r", "48000", "-c", "2", "-b", "16", converted]);
    stage = "duration probe";
    const duration = (await getAudioDurationInSeconds(converted)) * 1000;
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("Invalid WAV duration");
    ready = true;
    return { filePath: converted, duration };
  } catch (error) {
    // Child-process errors may contain the complete command line or stderr.
    const timedOut = stage === "HTTP request" && (error as { code?: unknown })?.code === 28;
    console.error("Piper synthesis failed:", timedOut ? "HTTP request timed out" : stage);
    return { duration: 0 };
  } finally {
    for (const file of ready ? [raw] : [raw, converted]) {
      try {
        await fs.promises.unlink(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          console.warn("Could not remove Piper temporary audio");
        }
      }
    }
  }
};

function cleanup() {
  stopping = true;
  if (pyProcess?.pid && pyProcess.exitCode === null && pyProcess.signalCode === null && !pyProcess.killed) {
    console.log("Killing python server...");
    try {
      process.kill(-pyProcess.pid, "SIGTERM");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") console.error("Could not stop Piper HTTP server");
    }
  }
}

process.on("SIGINT", cleanup); // Ctrl+C
process.on("SIGTERM", cleanup); // systemctl / docker stop
process.on("exit", cleanup);
process.on("uncaughtException", () => {
  console.error("Uncaught application exception");
  cleanup();
  process.exit(1);
});
process.on("unhandledRejection", () => {
  console.error("Unhandled application rejection");
  cleanup();
  process.exit(1);
});


export default piperHttpTTS;
