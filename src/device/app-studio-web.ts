import { hatPlusUiMode } from "../config/hat-plus-ui";
import type Router from "@koa/router";
import type { IncomingMessage } from "node:http";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { noAppHardware, type AppHardware } from "./hat-plus-app-hardware";
import { appApiOrigins, appAssetType } from "../core/app-studio/app-files";
import { AppBackend } from "./app-backend";
import { appRuntimeDocument } from "./app-runtime-document";
import { appSystemInfo } from "./app-system-info";
import { appIconChoices, AppStudio, AppStudioError, type AppStudioDevice, type AppStudioDraft, type AppStudioResult, type AppStudioStep, type AppVoiceCapture } from "../core/app-studio/studio";

export function isLocalAppRequest(request: IncomingMessage): boolean {
  const address = request.socket.remoteAddress ?? "";
  const host = request.headers.host ?? "";
  return /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host) &&
    (address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1");
}

export function isMatchingBrowserOrigin(request: IncomingMessage): boolean {
  return request.headers.origin === `http://${request.headers.host}` ||
    request.headers.origin === `https://${request.headers.host}`;
}

type StudioOptions = {
  startVoice: (client: WebSocket, onListening: () => void) => AppVoiceCapture;
  device: () => AppStudioDevice;
  hardware?: AppHardware;
  onChatActiveChange?: (active: boolean) => void;
  onBrowserRegistered?: (socket: WebSocket) => void;
};

type AppStudioProgress = {
  generationId: string;
  steps: AppStudioStep[];
  outcome?: AppStudioResult | "failed" | "canceled";
};

const generationCanceled = Symbol("generation canceled");
type HardwareRequest = { action?: unknown; color?: unknown; frequency?: unknown; endFrequency?: unknown; durationMs?: unknown };
type BackendRequest = { requestId?: unknown; method?: unknown; params?: unknown };

function inToneRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

export class AppStudioWeb {
  private readonly studio = new AppStudio();
  private readonly clients = new Set<WebSocket>();
  private voice?: { owner: WebSocket; id: string; capture: AppVoiceCapture };
  private generation?: { id: string; controller: AbortController; progress: AppStudioProgress };
  private stopPublishTone?: () => void;
  private browserClient?: WebSocket;
  private voiceEditor?: WebSocket;
  private browserRequest?: { owner: WebSocket; id: string; rotation: number };
  private runtime?: {
    owner: WebSocket;
    id: string;
    package: NonNullable<ReturnType<AppStudio["package"]>>;
    lastSystemAt?: number;
    backend?: AppBackend;
    lastBackendAt?: number;
    stopSensors?: () => void;
    ledTimer?: ReturnType<typeof setTimeout>;
    color?: string;
    stopTone?: () => void;
    lastToneAt?: number;
  };

  constructor(router: Router, private readonly options: StudioOptions) {
    router.get(["/generated-app/:id", "/generated-app/:id/:revision/index.html"], ctx => {
      if (!isLocalAppRequest(ctx.req)) {
        ctx.status = 404;
        return;
      }
      const app = this.appPackage(ctx.params.id, ctx.params.revision);
      if (!app) {
        ctx.status = 404;
        return;
      }
      ctx.set("Cache-Control", "no-store");
      ctx.set("X-Content-Type-Options", "nosniff");
      const assets = `${ctx.protocol}://${ctx.host}/generated-app/${app.id}/${app.revision}/`;
      ctx.set("Content-Security-Policy", [
        "sandbox allow-scripts",
        "default-src 'none'",
        `script-src 'unsafe-inline' ${assets}`,
        `style-src 'unsafe-inline' ${assets}`,
        `img-src data: blob: ${assets}`,
        "media-src data: blob:",
        `connect-src ${[assets, ...appApiOrigins()].join(" ")}`,
        "font-src data:",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'self'",
      ].join("; "));
      ctx.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), serial=(), bluetooth=()");
      ctx.set("Referrer-Policy", "no-referrer");
      ctx.type = "html";
      ctx.body = appRuntimeDocument(app.html);
    });
    router.get("/generated-app/:id/:revision/:file(.+)", ctx => {
      if (!isLocalAppRequest(ctx.req)) {
        ctx.status = 404;
        return;
      }
      const { id, revision, file } = ctx.params;
      const type = appAssetType(file);
      const files = this.appPackage(id, revision)?.files;
      if (file === "backend.js" || !type || !files || !Object.prototype.hasOwnProperty.call(files, file)) {
        ctx.status = 404;
        return;
      }
      ctx.set("Access-Control-Allow-Origin", "null");
      ctx.set("Cache-Control", "no-store");
      ctx.set("Content-Security-Policy", "sandbox; default-src 'none'");
      ctx.set("X-Content-Type-Options", "nosniff");
      ctx.type = type;
      ctx.body = files[file];
    });
  }

  private appPackage(id: string, revision?: string) {
    const runtime = this.runtime;
    if (runtime?.id === id && runtime.package.mode === "web" && String(runtime.package.revision) === revision) return runtime.package;
    const app = this.studio.package(id);
    return app?.mode === "web" && (revision === undefined || String(app.revision) === revision) ? app : undefined;
  }

  addClient(socket: WebSocket, request: IncomingMessage): void {
    if (!isLocalAppRequest(request) || !isMatchingBrowserOrigin(request)) return;
    this.clients.add(socket);
    const disconnect = () => {
      this.clients.delete(socket);
      if (this.voiceEditor === socket) this.voiceEditor = undefined;
      if (this.browserClient === socket) {
        this.browserClient = undefined;
        this.broadcast({ type: "studio_browser_status", ready: false });
        this.finishBrowserRequest();
      } else if (this.browserRequest?.owner === socket) {
        this.finishBrowserRequest();
      }
      if (this.voice?.owner === socket) this.voice.capture.cancel();
      if (this.runtime?.owner === socket) this.releaseRuntime();
    };
    socket.on("close", disconnect);
    socket.on("error", disconnect);
  }

  close(): void {
    this.clients.clear();
    this.voiceEditor = undefined;
    this.voice?.capture.cancel();
    this.generation?.controller.abort();
    this.stopPublishTone?.();
    this.releaseRuntime();
  }

  forwardButton(pressed: boolean): boolean {
    const runtime = this.runtime;
    if (!runtime) {
      if (!this.voiceEditor) return false;
      this.send(this.voiceEditor, { type: "studio_voice_button", pressed });
      return true;
    }
    this.sendRuntime(runtime, { event: "button", pressed });
    return true;
  }

  handle(socket: WebSocket, data: BackendRequest & { type?: string; id?: unknown; text?: unknown; create?: unknown; settings?: unknown; title?: unknown; icon?: unknown; action?: unknown; color?: unknown; active?: unknown; generationId?: unknown }): boolean {
    const type = data?.type;
    if (typeof type !== "string" || !type.startsWith("studio_")) return false;
    if (!this.clients.has(socket)) return true;
    if (type === "studio_voice_focus") {
      if (data.active === true) this.voiceEditor = socket;
      else if (this.voiceEditor === socket) this.voiceEditor = undefined;
      return true;
    }
    if (type === "studio_chat_active") {
      if (data.active === true && this.voiceEditor === socket) this.voiceEditor = undefined;
      if (typeof data.active === "boolean") this.options.onChatActiveChange?.(data.active);
      return true;
    }
    const id = typeof data.id === "string" ? data.id : "";
    const draft = data.create === true ? { title: data.title, icon: data.icon } : undefined;
    void this.request(socket, type, id, data, draft)
      .catch(error => {
        const message = error instanceof AppStudioError ? error.message : "Unable to complete the app request. Check the selected provider and try again.";
        if (type === "studio_runtime_open" && socket === this.browserClient && this.browserRequest?.id === id) {
          this.finishBrowserRequest(message);
        } else {
          this.send(socket, { type: "studio_error", id, operation: type, error: message });
        }
      });
    return true;
  }

  private deliverBrowserRequest(): void {
    if (this.browserClient && this.browserRequest) {
      const { id, rotation } = this.browserRequest;
      this.send(this.browserClient, { type: "studio_browser_open", id, rotation });
    }
  }

  private finishBrowserRequest(error?: string): void {
    const request = this.browserRequest;
    if (!request) return;
    this.browserRequest = undefined;
    if (this.browserClient && this.runtime?.owner === this.browserClient && this.runtime.id === request.id) {
      this.releaseRuntime();
    }
    if (this.browserClient) this.send(this.browserClient, { type: "studio_browser_reset", id: request.id });
    this.send(request.owner, { type: "studio_browser_exited", id: request.id, error });
  }

  private async request(socket: WebSocket, type: string, id: string,
    data: HardwareRequest & BackendRequest & { settings?: unknown; text?: unknown; generationId?: unknown; rotation?: unknown }, draft?: AppStudioDraft) {
    switch (type) {
      case "studio_list":
        this.send(socket, this.listMessage());
        return;
      case "studio_runtime_open": {
        const app = this.studio.package(id);
        if (!app) throw new AppStudioError("App is not available.");
        if (this.runtime || this.options.hardware?.canAcquire() === false) {
          throw new AppStudioError("App hardware is busy. Try opening the app again.");
        }
        const runtime: NonNullable<AppStudioWeb["runtime"]> = { owner: socket, id, package: app };
        this.runtime = runtime;
        const source = app.files["backend.js"];
        if (source !== undefined) {
          try {
            const backend = await AppBackend.start(source);
            if (this.runtime !== runtime) {
              backend.close();
              return;
            }
            runtime.backend = backend;
          } catch (error) {
            console.warn("[AppStudio] Backend startup failed:", error instanceof Error ? error.message : "unknown error");
            if (this.runtime !== runtime) return;
            this.releaseRuntime();
            throw new AppStudioError("The app's backend could not start. Ask for a build that fixes backend.js.");
          }
        }
        this.options.hardware?.setLed("#000000");
        this.send(socket, { type: "studio_runtime_opened", id, revision: app.revision, mode: app.mode });
        return;
      }
      case "studio_runtime_close":
        if (this.runtime?.owner === socket && this.runtime.id === id) this.releaseRuntime();
        return;
      case "studio_browser_register":
        if (hatPlusUiMode() === "lvgl" && !this.browserClient) {
          this.browserClient = socket;
          this.options.onBrowserRegistered?.(socket);
          this.broadcast({ type: "studio_browser_status", ready: true });
          this.deliverBrowserRequest();
        }
        return;
      case "studio_browser_prepare":
        if (hatPlusUiMode() !== "lvgl" || socket === this.browserClient) return;
        if (this.browserRequest || !this.studio.package(id)) {
          this.send(socket, { type: "studio_browser_exited", id, error: "The app is unavailable or the browser is busy." });
          return;
        }
        this.browserRequest = { owner: socket, id,
          rotation: typeof data.rotation === "number" && [0, 90, 180, 270].includes(data.rotation) ? data.rotation : 0 };
        this.deliverBrowserRequest();
        return;
      case "studio_browser_ready":
        if (socket === this.browserClient && this.browserRequest?.id === id && this.runtime?.owner === socket) {
          this.send(this.browserRequest.owner, { type: "studio_browser_ready", id });
        }
        return;
      case "studio_browser_cancel":
        if (this.browserRequest?.owner === socket && this.browserRequest.id === id) this.finishBrowserRequest();
        return;
      case "studio_browser_exit":
        if (socket === this.browserClient && this.browserRequest?.id === id) this.finishBrowserRequest();
        return;
      case "studio_hardware":
        if (this.runtime?.owner === socket && this.runtime.id === id) this.hardwareCommand(this.runtime, data);
        return;
      case "studio_system": {
        const runtime = this.runtime;
        const now = Date.now();
        if (runtime?.owner !== socket || runtime.id !== id || now - (runtime.lastSystemAt ?? 0) < 1000) return;
        runtime.lastSystemAt = now;
        this.send(socket, { type: "studio_system", id, system: appSystemInfo() });
        return;
      }
      case "studio_backend": {
        const runtime = this.runtime;
        const { requestId, method, params } = data;
        if (runtime?.owner !== socket || runtime.id !== id || typeof requestId !== "string" ||
          !/^[\w-]{1,64}$/.test(requestId) || typeof method !== "string" || !/^[\w.-]{1,64}$/.test(method)) return;
        const reply = { type: "studio_backend", id, requestId };
        const now = Date.now();
        if (now - (runtime.lastBackendAt ?? 0) < 100) {
          this.send(socket, { ...reply, error: "App backend request rate exceeded." });
          return;
        }
        runtime.lastBackendAt = now;
        try {
          if (!runtime.backend) throw new Error("This app has no backend.");
          const result = runtime.backend.request(method, params);
          this.send(socket, { ...reply, result });
        } catch (error) {
          this.send(socket, { ...reply, error: (error as Error).message });
        }
        return;
      }
      case "studio_settings":
        this.studio.saveSettings(id, data.settings);
        this.broadcast(this.listMessage());
        this.broadcast(this.sessionMessage(id));
        this.send(socket, { type: "studio_settings_saved", id });
        return;
      case "studio_delete":
        this.studio.delete(id);
        if (this.voice?.id === id) this.voice.capture.cancel();
        if (this.generation?.id === id) this.generation.controller.abort();
        if (this.runtime?.id === id) this.releaseRuntime();
        this.broadcast({ type: "studio_deleted", id });
        this.broadcast(this.listMessage());
        return;
      case "studio_session":
        this.send(socket, this.sessionMessage(id));
        return;
      case "studio_send":
        if (typeof data.text !== "string") return;
        if (this.voice) throw new AppStudioError("Finish the voice recording first.");
        await this.generate(id, data.text, draft);
        return;
      case "studio_retry":
        if (this.voice) throw new AppStudioError("Finish the voice recording first.");
        await this.generate(id, undefined);
        return;
      case "studio_cancel": {
        const generation = this.generation;
        if (generation?.id === id && generation.progress.generationId === data.generationId) {
          generation.controller.abort(generationCanceled);
        }
        return;
      }
      case "studio_voice_start": {
        this.studio.assertReady(id, draft);
        if (this.voice) throw new AppStudioError("The microphone is already in use.");
        const capture = this.options.startVoice(socket, () => {
          this.send(socket, { type: "studio_voice", id, state: "recording" });
        });
        this.voice = { owner: socket, id, capture };
        let transcript: string | undefined;
        try {
          transcript = await capture.result;
        } finally {
          this.voice = undefined;
          this.send(socket, { type: "studio_voice", id, state: "idle" });
        }
        if (!this.clients.has(socket) || transcript === undefined) return;
        if (!transcript) throw new AppStudioError("No speech recognized. Try recording again.");
        await this.generate(id, transcript, draft);
        return;
      }
      case "studio_voice_stop":
      case "studio_voice_cancel":
        if (this.voice?.owner !== socket || this.voice.id !== id) return;
        if (type === "studio_voice_stop") this.voice.capture.stop();
        else this.voice.capture.cancel();
    }
  }

  private releaseRuntime(): void {
    const runtime = this.runtime;
    if (!runtime) return;
    this.runtime = undefined;
    clearTimeout(runtime.ledTimer);
    runtime.stopSensors?.();
    runtime.stopTone?.();
    runtime.backend?.close();
    this.options.hardware?.setLed(null);
  }

  private sendRuntime(runtime: NonNullable<AppStudioWeb["runtime"]>, payload: object): void {
    if (this.runtime === runtime) {
      this.send(runtime.owner, { type: "studio_hardware", id: runtime.id, payload });
    }
  }

  private hardwareCommand(
    runtime: NonNullable<AppStudioWeb["runtime"]>,
    data: HardwareRequest,
  ): void {
    const hardware = this.options.hardware;
    switch (data.action) {
      case "info":
        this.sendRuntime(runtime, { event: "ready", capabilities: hardware?.capabilities() ?? noAppHardware });
        return;
      case "led":
        if (!hardware?.capabilities().led || typeof data.color !== "string" || !/^#[a-f0-9]{6}$/i.test(data.color)) return;
        runtime.color = data.color;
        runtime.ledTimer ??= setTimeout(() => {
          runtime.ledTimer = undefined;
          if (this.runtime === runtime && runtime.color) hardware.setLed(runtime.color);
        }, 33);
        return;
      case "start_sensors":
        if (runtime.stopSensors) return;
        runtime.stopSensors = hardware?.startSensors(sample => this.sendRuntime(runtime, { event: "sensors", ...sample }));
        if (!runtime.stopSensors) this.sendRuntime(runtime, { event: "sensors", gyroscope: null, magnetometer: null });
        return;
      case "stop_sensors":
        runtime.stopSensors?.();
        runtime.stopSensors = undefined;
        return;
      case "tone": {
        if (!hardware?.capabilities().speaker || runtime.stopTone) return;
        const { frequency, endFrequency = frequency, durationMs } = data;
        if (!inToneRange(frequency, 60, 3000) || !inToneRange(endFrequency, 60, 3000) ||
            !inToneRange(durationMs, 60, 500)) return;
        const now = Date.now();
        if (now - (runtime.lastToneAt ?? 0) < 100) return;
        runtime.lastToneAt = now;
        runtime.stopTone = hardware.playTone({ frequency, endFrequency, durationMs }, error => {
          runtime.stopTone = undefined;
          if (this.runtime !== runtime) return;
          if (error) console.warn("[AppStudio] HAT Plus speaker playback failed.", error.message);
          this.sendRuntime(runtime, { event: "tone_finished", played: !error });
        });
        return;
      }
    }
  }

  private async generate(id: string, text: string | undefined, draft?: AppStudioDraft): Promise<void> {
    this.studio.assertReady(id, draft);
    const controller = new AbortController();
    const progress: AppStudioProgress = { generationId: randomUUID(), steps: [] };
    this.generation = { id, controller, progress };
    const timeout = new AppStudioError("App generation timed out. Tap Retry to try again.");
    const timer = setTimeout(() => controller.abort(timeout), 240_000);
    timer.unref();
    try {
      progress.outcome = await this.studio.generate(id, text, this.options.device(), controller.signal, step => {
        progress.steps.push(step);
        if (progress.steps.length === 1) this.broadcast(this.listMessage());
        this.broadcast(this.sessionMessage(id));
      }, draft);
      const hardware = this.options.hardware;
      if (progress.outcome === "published" && !this.stopPublishTone && hardware?.capabilities().speaker) {
        this.stopPublishTone = hardware.playTone({ frequency: 650, endFrequency: 1120, durationMs: 300 }, error => {
          this.stopPublishTone = undefined;
          if (error) console.warn("[AppStudio] Could not play the publish sound.", error.message);
        });
      }
    } catch (error) {
      if (controller.signal.reason === generationCanceled) {
        progress.outcome = "canceled";
        return;
      }
      if (!this.studio.has(id) && controller.signal.aborted) return;
      progress.outcome = "failed";
      const detail = error instanceof AppStudioError ? error.message : error instanceof Error ? error.name : "Unknown error";
      console.warn(`[AppStudio] Generation failed (${this.studio.provider}): ${detail}`);
      throw error;
    } finally {
      clearTimeout(timer);
      if (progress.steps.length && this.studio.has(id)) this.broadcast(this.sessionMessage(id));
      this.generation = undefined;
      this.broadcast(this.listMessage());
    }
  }

  private listMessage() {
    return {
      type: "studio_list",
      browserReady: this.browserClient !== undefined,
      available: !!this.studio.provider,
      coding: this.studio.codingInfo(),
      icons: appIconChoices,
      apps: this.studio.list(),
    };
  }

  private sessionMessage(id: string) {
    return {
      type: "studio_session",
      session: this.studio.session(id),
      progress: this.generation?.id === id && this.generation.progress.steps.length
        ? this.generation.progress
        : undefined,
    };
  }

  private broadcast(data: { type: string; [key: string]: unknown }): void {
    for (const socket of this.clients) {
      if (socket === this.browserClient && (data.type === "studio_list" || data.type === "studio_session")) continue;
      this.send(socket, data);
    }
  }

  private send(socket: WebSocket, data: object): void {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data));
  }
}
