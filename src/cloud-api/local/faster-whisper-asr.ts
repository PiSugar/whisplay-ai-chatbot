import axios from "axios";
import dotenv from "dotenv";
import { resolve } from "path";
import { ASRServer } from "../../type";
import { ChildProcess, spawn } from "child_process";
import { readFileSync } from "fs";

dotenv.config();

const fasterWhisperPort = process.env.FASTER_WHISPER_PORT || "8803";
const fasterWhisperHost = process.env.FASTER_WHISPER_HOST || "localhost";
const fasterWhisperBindHost = process.env.FASTER_WHISPER_BIND_HOST || "0.0.0.0";
const pythonPath = process.env.FASTER_WHISPER_PYTHON_PATH || "python3";
const fasterWhisperLanguage = process.env.FASTER_WHISPER_LANGUAGE || "en";
const fasterWhisperRequestType =
  process.env.FASTER_WHISPER_REQUEST_TYPE || "filePath";

let pyProcess: ChildProcess | null = null;
const asrServer = process.env.ASR_SERVER || "";

if (
  asrServer.trim().toLowerCase() === ASRServer.fasterwhisper &&
  ["localhost", "0.0.0.0", "127.0.0.1"].includes(fasterWhisperHost)
) {
  pyProcess = spawn(
    pythonPath,
    [
      resolve(__dirname, "../../../python/speech-service/faster-whisper-host.py"),
      "--port",
      fasterWhisperPort,
      "--host",
      fasterWhisperBindHost,
    ],
    {
      detached: true,
      stdio: "inherit",
    }
  );
  pyProcess.on("error", (error) => console.error("Could not start Faster Whisper server:", error.message));
}

interface FasterWhisperResponse {
  filePath: string;
  recognition: string;
}

export const recognizeAudio = async (
  audioFilePath: string
): Promise<string> => {
  const body: { filePath?: string; base64?: string; language?: string } = {};
  body.language = fasterWhisperLanguage;
  if (fasterWhisperRequestType === "filePath") {
    body.filePath = audioFilePath;
  } else if (fasterWhisperRequestType === "base64") {
    const audioData = readFileSync(audioFilePath);
    const base64Audio = audioData.toString("base64");
    body.base64 = base64Audio;
  } else {
    console.error(
      `Invalid FASTER_WHISPER_REQUEST_TYPE: ${fasterWhisperRequestType}, defaulting to filePath`
    );
    body.filePath = audioFilePath;
  }
  return axios
    .post<FasterWhisperResponse>(
      `http://${fasterWhisperHost}:${fasterWhisperPort}/recognize`,
      body
    )
    .then((response) => {
      if (response.data && response.data.recognition) {
        return response.data.recognition;
      } else {
        console.error("Invalid response from Whisper service:", response.data);
        return "";
      }
    })
    .catch((error) => {
      console.error("Error calling Whisper service:", error);
      return "";
    })
};

function cleanup() {
  if (pyProcess?.pid && pyProcess.exitCode === null && pyProcess.signalCode === null) {
    console.log("Killing python server...");
    try {
      process.kill(-pyProcess.pid, "SIGTERM");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") console.error("Could not stop Faster Whisper server");
    }
  }
}

process.on("SIGINT", cleanup); // Ctrl+C
process.on("SIGTERM", cleanup); // systemctl / docker stop
process.on("exit", cleanup);
process.on("uncaughtException", (err) => {
  console.error(err);
  cleanup();
  process.exit(1);
});
process.on("unhandledRejection", (err) => {
  console.error(err);
  cleanup();
  process.exit(1);
});
