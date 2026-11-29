import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

type Exchange = {
  ready: boolean;
  output: string;
  resolve: (output: string) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

// Each worker uses its stdin/stdout pipes and processes one request at a time.
export function createSpeechWorker(
  binary: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) {
  let child: ChildProcessWithoutNullStreams | undefined;
  let startup: Promise<string> | undefined;
  let pending: Exchange | undefined;
  let failure: Error | undefined;
  let stderr = "";

  const exchange = (ready: boolean, request?: string) =>
    new Promise<string>((resolve, reject) => {
      if (!child || pending) {
        reject(new Error("Speech worker is unavailable or busy"));
        return;
      }
      const timer = setTimeout(() => {
        failure = new Error(`Speech worker ${ready ? "startup" : "request"} timed out`);
        child?.kill("SIGKILL");
      }, 120_000);
      pending = { ready, output: "", resolve, reject, timer };
      if (request !== undefined) child.stdin.write(request + "\n");
    });

  const start = () => {
    if (startup) return startup;
    failure = undefined;
    stderr = "";
    const workerProcess = spawn(binary, [...args, "--whisplay-worker"], options);
    child = workerProcess;
    workerProcess.stderr.setEncoding("utf8");
    workerProcess.stderr.on("data", (data: string) => { stderr = (stderr + data).slice(-4096); });
    workerProcess.on("error", (error) => { failure = error; });
    workerProcess.stdin.on("error", (error) => {
      failure ??= error;
      workerProcess.kill("SIGKILL");
    });
    workerProcess.once("close", (code, signal) => {
      child = undefined;
      startup = undefined;
      const current = pending;
      pending = undefined;
      if (current) {
        clearTimeout(current.timer);
        current.reject(failure ?? new Error(`Speech worker exited (${code ?? signal}) ${stderr.trim()}`.trim()));
      }
    });
    const reader = createInterface({ input: workerProcess.stdout, crlfDelay: Infinity });
    reader.on("line", (line) => {
      const current = pending;
      if (!current || failure) return;
      const done = current.ready ? line === "WHISPLAY_SPEECH_READY"
        : /^WHISPLAY_SPEECH_DONE -?\d+$/.test(line);
      if (done) {
        clearTimeout(current.timer);
        pending = undefined;
        if (current.ready || line === "WHISPLAY_SPEECH_DONE 0") {
          current.resolve(current.output);
        } else {
          current.reject(new Error(`Speech inference failed: ${stderr.trim() || line}`));
        }
        stderr = "";
        return;
      }
      current.output += line + "\n";
      if (current.output.length > 1024 * 1024) {
        failure = new Error("Speech worker output exceeded its limit");
        workerProcess.kill("SIGKILL");
      }
    });
    startup = exchange(true);
    return startup;
  };

  return {
    start,
    async request(input: string) {
      if (/[\r\n\0]/.test(input)) throw new Error("Invalid speech worker request");
      await start();
      return exchange(false, input);
    },
  };
}
