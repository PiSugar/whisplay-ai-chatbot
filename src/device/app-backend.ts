import { performance } from "node:perf_hooks";
import { getQuickJS, type QuickJSContext, type QuickJSHandle } from "quickjs-emscripten";
import { appSystemInfo } from "./app-system-info";

const maxMessageBytes = 32_768;

export class AppBackend {
  private deadline = 0;
  private dispatch?: QuickJSHandle;

  static async start(source: string): Promise<AppBackend> {
    const quickJS = await getQuickJS();
    const runtime = quickJS.newRuntime();
    runtime.setMemoryLimit(12 * 1024 * 1024);
    runtime.setMaxStackSize(512 * 1024);
    const backend = new AppBackend(runtime.newContext());
    try {
      backend.initialize(source);
      return backend;
    } catch (error) {
      backend.close();
      throw error;
    }
  }

  private constructor(private readonly vm: QuickJSContext) {
    vm.runtime.setInterruptHandler(() => performance.now() > this.deadline);
  }

  private initialize(source: string): void {
    // ARMv7 needs extra time for the first cold QuickJS compilation.
    // Per-request execution keeps its separate 50 ms limit.
    this.deadline = performance.now() + 1000;
    const program = this.vm.evalCode(source, "backend.js");
    if (program.error) {
      program.error.dispose();
      throw new Error("App backend script failed to start.");
    }
    program.value.dispose();
    const setup = this.vm.evalCode(`(payload => {
      const { hook, method, params, system } = JSON.parse(payload);
      const backend = globalThis.appBackend;
      if (!backend || typeof backend.handleRequest !== "function") throw new Error("Missing appBackend.handleRequest");
      const result = hook === "handleRequest"
        ? backend.handleRequest(method, params, system) : backend[hook]?.(system);
      if (result && typeof result.then === "function") throw new Error("Use synchronous handlers");
      return JSON.stringify(result ?? null);
    })`);
    if (setup.error) {
      setup.error.dispose();
      throw new Error("App backend could not initialize.");
    }
    this.dispatch = setup.value;
    this.invoke("onStart");
  }

  request(method: string, params: unknown): unknown {
    return this.invoke("handleRequest", method, params);
  }

  private invoke(hook: string, method?: string, params?: unknown): unknown {
    if (!this.dispatch) return null;
    const payload = JSON.stringify({ hook, method, params, system: appSystemInfo() });
    if (Buffer.byteLength(payload) > maxMessageBytes) throw new Error("App backend request is too large.");
    this.deadline = performance.now() + 50;
    const argument = this.vm.newString(payload);
    try {
      const result = this.vm.callFunction(this.dispatch, this.vm.undefined, argument);
      if (result.error) {
        result.error.dispose();
        throw new Error("App backend request failed or exceeded its execution limit.");
      }
      try {
        const output = this.vm.getString(result.value);
        if (Buffer.byteLength(output) > maxMessageBytes) throw new Error("App backend response is too large.");
        return JSON.parse(output);
      } finally {
        result.value.dispose();
      }
    } finally {
      argument.dispose();
    }
  }

  close(): void {
    try {
      if (this.dispatch) this.invoke("onStop");
    } catch { /* A failing shutdown hook must not prevent disposal. */ }
    this.dispatch?.dispose();
    this.dispatch = undefined;
    const runtime = this.vm.runtime;
    this.vm.dispose();
    runtime.dispose();
  }
}
