import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { getAudioDurationInSeconds } from "get-audio-duration";
import OpenAI from "openai";
import type { ASRProvider, PluginContext, TTSProvider } from "../../plugin/types";

const run = promisify(execFile);

export const EAI182X_DEFAULT_MODEL = "Qwen3.5-2B";

export function createEai182xClient(env: PluginContext["env"]) {
  const baseURL = env.EAI182X_API_BASE_URL || "http://127.0.0.1:8080/v1";
  return new OpenAI({
    baseURL,
    apiKey: env.EAI182X_API_KEY || "local",
    timeout: 120_000,
    maxRetries: 0,
  });
}

async function runDemo(binary: string, args: string[], timeout: number) {
  const cwd = path.dirname(binary);
  const libraryPath = [path.join(cwd, "lib"), process.env.LD_LIBRARY_PATH]
    .filter(Boolean).join(path.delimiter);
  try {
    const { stdout } = await run(binary, args, {
      cwd,
      env: { ...process.env, LD_LIBRARY_PATH: libraryPath },
      timeout,
      maxBuffer: 8 * 1024 * 1024,
      killSignal: "SIGKILL",
    });
    return stdout;
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { signal?: string };
    throw new Error(`${binary} failed (${failure.code ?? failure.signal ?? "unknown error"})`);
  }
}

// The vendor demos load their models for each invocation. Give speech jobs
// exclusive access to the speech models so overlapping turns don't load them twice.
let speechQueue = Promise.resolve();
function queueSpeech<T>(job: () => Promise<T>): Promise<T> {
  const result = speechQueue.then(job);
  speechQueue = result.then(() => undefined, () => undefined);
  return result;
}

export function createEai182xAsrProvider({ env }: PluginContext): ASRProvider {
  const binary = path.resolve(env.EAI182X_ASR_BINARY ||
    "/opt/eai182x/rknn_Qwen3_ASR_demo/rknn_qwen3_asr_demo");
  const modelDir = path.resolve(env.EAI182X_ASR_MODEL_DIR ||
    path.join(path.dirname(binary), "model"));
  const prefix = env.EAI182X_ASR_MODEL_PREFIX ?? "Qwen3-ASR-0.6B-";
  const modelFiles = [
    "encoder.rknn", "encoder.weight", "llm.rknn", "llm.weight",
    "llm.tokenizer.gguf", "llm.embed.bin",
  ].map((file) => path.join(modelDir, prefix + file));

  return {
    async recognizeAudio(audioPath) {
      return queueSpeech(async () => {
        const workDir = await mkdtemp(path.join(tmpdir(), "whisplay-eai182x-asr-"));
        try {
          const wav = path.join(workDir, "input.wav");
          await run("ffmpeg", [
            "-nostdin", "-loglevel", "error", "-i", path.resolve(audioPath),
            "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav,
          ], { timeout: 30_000, killSignal: "SIGKILL" });
          const stdout = await runDemo(binary, [...modelFiles, "0xff", "0xff", wav], 120_000);
          if (stdout.includes("Error occurred during inference")) {
            throw new Error("Qwen3-ASR inference failed");
          }
          const marker = /^text res:[ \t]*\r?\n/m.exec(stdout);
          if (!marker) {
            throw new Error("Qwen3-ASR did not return a transcript");
          }
          return stdout.slice(marker.index + marker[0].length)
            .split(/^-{5,}.*$|^LLM part performance:/m, 1)[0]
            .replace(/^Waiting for UTF-8 encoded character\r?$/gm, "")
            .replace(/<\|[^\n]*?\|>|<\/?asr_text>/g, "")
            .trim();
        } catch (error) {
          console.error("[EAI182X-M2 ASR]", (error as Error).message);
          return "";
        } finally {
          await rm(workDir, { recursive: true, force: true });
        }
      });
    },
  };
}

export function createEai182xTtsProvider({ env, ttsDir }: PluginContext): TTSProvider {
  const legacyQwenConfig = env.EAI182X_TTS_BINARY || env.EAI182X_TTS_MODEL_DIR || env.EAI182X_TTS_SPEAKER;
  const engine = env.EAI182X_TTS_ENGINE || (legacyQwenConfig ? "qwen3" : "vits");
  if (engine !== "vits" && engine !== "qwen3") {
    throw new Error("EAI182X_TTS_ENGINE must be vits or qwen3");
  }
  const useVits = engine === "vits";
  const binary = path.resolve(useVits
    ? env.EAI182X_VITS_BINARY || "/opt/eai182x/rknn_vits_demo/rknn_vits_demo"
    : env.EAI182X_TTS_BINARY || "/opt/eai182x/rknn_Qwen3_TTS_demo/rknn_qwen3_tts_demo");
  const modelDir = path.resolve((useVits ? env.EAI182X_VITS_MODEL_DIR : env.EAI182X_TTS_MODEL_DIR) ||
    path.join(path.dirname(binary), "model"));
  const vitsModelArgs = [
    "--step1_model", path.join(modelDir, "vits_ljs_step1_slid_fp.rknn"),
    "--step1_weight", path.join(modelDir, "vits_ljs_step1_slid_fp.weight"),
    "--step2_model", path.join(modelDir, "vits_ljs_step2_slid_fp.rknn"),
    "--step2_weight", path.join(modelDir, "vits_ljs_step2_slid_fp.weight"),
  ];
  const speaker = env.EAI182X_TTS_SPEAKER || "girl_base";

  return {
    async ttsProcessor(text) {
      const trimmedText = text.trim();
      if (!trimmedText) return { duration: 0 };
      // The VITS demo's eSpeak tokenizer drops the final clause without a terminator.
      const vitsText = /[.!?]$/.test(trimmedText) ? trimmedText : trimmedText + ".";
      return queueSpeech(async () => {
        const workDir = await mkdtemp(path.join(ttsDir, "eai182x-"));
        try {
          const wav = path.join(workDir, "output.wav");
          const args = useVits
            ? [...vitsModelArgs, "--text", vitsText, "--output", wav]
            : [modelDir, speaker, workDir, text];
          const stdout = await runDemo(binary, args, 120_000);
          if (useVits && /^Text length: 0 tokens\s*$/m.test(stdout)) {
            throw new Error("VITS did not produce any speech tokens");
          }
          const duration = (await getAudioDurationInSeconds(wav)) * 1000;
          if (!Number.isFinite(duration) || duration <= 0) {
            throw new Error("TTS demo did not produce playable audio");
          }
          return { buffer: await readFile(wav), duration };
        } catch (error) {
          console.error("[EAI182X-M2 TTS]", (error as Error).message);
          return { duration: 0 };
        } finally {
          await rm(workDir, { recursive: true, force: true });
        }
      });
    },
  };
}
