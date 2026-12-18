import fs from "fs";
import { spawnSync } from "node:child_process";
import { HatPlusLvgl } from "./hat-plus-lvgl";
import { hatPlusUiMode } from "../config/hat-plus-ui";
import path from "path";
import http from "http";
import { Socket } from "net";
import Koa from "koa";
import Router from "@koa/router";
import serve from "koa-static";
import { WebSocketServer, WebSocket, RawData } from "ws";
import { dataDir, cameraFeedDir } from "../utils/dir";
import { getImageMimeType } from "../utils/image";
import { getCurrentLogPercent, setVolumeByAmixer } from "../utils/volume";
import { saveEnvSetting } from "../config/save-env-setting";
import { isAutoListeningEnabled, saveAutoListening } from "../config/auto-listening";
import {
  webAudioBridge,
  FRAME_AUDIO_CHUNK,
  FRAME_LIVE_CAMERA,
  FRAME_CAMERA_CAPTURE,
  type WebAudioBridgeServer,
  type WebRecordingClient,
} from "./web-audio-bridge";
import type { Status } from "./display";
import type { ConversationRequest, ConversationResponse } from "../type/conversation";

import { AppStudioWeb, isLocalAppRequest, isMatchingBrowserOrigin } from "./app-studio-web";
import { noAppHardware, type AppHardware } from "./hat-plus-app-hardware";
import { getPiSugarBattery } from "./battery";
import type { AppVoiceCapture } from "../core/app-studio/studio";

type ButtonHandler = () => void;
function isLocalAppRequestForMode(socket: WebSocket): boolean {
  const address = (socket as WebSocket & { _socket?: Socket })._socket?.remoteAddress;
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

export interface HatPlusDisplayOptions {
  host: string;
  port: number;
  cameraAvailable: boolean;
  setUsbCameraRotation?: (angle: number) => Promise<void>;
  onButtonPress: ButtonHandler;
  onButtonRelease: ButtonHandler;
  onChatActiveChange: (active: boolean) => void;
  onAutoListeningChange: (enabled: boolean) => void;
  onConversationRequest: (request?: ConversationRequest) => ConversationResponse;
  onCameraModeRequest: () => void;
  onCameraShutterRequest: () => void;
  onCameraBackRequest: () => void;
  startAppVoice: (client: WebRecordingClient, onListening: () => void) => AppVoiceCapture;
  onExitApp: () => void;
  appHardware?: AppHardware;
}

export class HatPlusDisplayServer implements WebAudioBridgeServer {
  private app: Koa;
  private appStudio: AppStudioWeb;
  private router: Router;
  private currentStatus: Status | null = null;
  private imageRevision = 0;
  private lvgl: HatPlusLvgl | null = null;
  private cameraFramePath: string | null = null;
  private host: string;
  private port: number;
  private cameraAvailable: boolean;
  private cameraPreviewError = "";
  private readonly setUsbCameraRotation: HatPlusDisplayOptions["setUsbCameraRotation"];
  private cameraRotation: number;
  private rotationQueue = Promise.resolve();
  private onButtonPress: ButtonHandler;
  private onButtonRelease: ButtonHandler;
  private onAutoListeningChange: (enabled: boolean) => void;
  private onConversationRequest: HatPlusDisplayOptions["onConversationRequest"];
  private onCameraModeRequest: () => void;
  private onCameraShutterRequest: () => void;
  private onCameraBackRequest: () => void;
  private onExitApp: () => void;
  private exitRequested = false;
  private server: http.Server | null = null;
  private wsServer: WebSocketServer | null = null;
  private wsClients = new Set<WebSocket>();

  constructor(options: HatPlusDisplayOptions) {
    this.host = options.host;
    this.port = options.port;
    this.cameraAvailable = options.cameraAvailable;
    this.setUsbCameraRotation = options.setUsbCameraRotation;
    const rotation = process.env.USB_CAMERA_ROTATION?.trim() || "0";
    this.cameraRotation = ["90", "180", "270"].includes(rotation) ? Number(rotation) : 0;
    this.onButtonPress = options.onButtonPress;
    this.onButtonRelease = options.onButtonRelease;
    this.onAutoListeningChange = options.onAutoListeningChange;
    this.onConversationRequest = options.onConversationRequest;
    this.onCameraModeRequest = options.onCameraModeRequest;
    this.onCameraShutterRequest = options.onCameraShutterRequest;
    this.onCameraBackRequest = options.onCameraBackRequest;
    this.onExitApp = options.onExitApp;
    this.app = new Koa();
    this.router = new Router();
    this.cameraFramePath = this.resolveCameraFramePath();

    const staticRoot = this.resolveWebRoot();
    this.registerRoutes(staticRoot);
    this.appStudio = new AppStudioWeb(this.router, {
      startVoice: options.startAppVoice,
      hardware: options.appHardware,
      onChatActiveChange: options.onChatActiveChange,
      onBrowserRegistered: socket => this.wsClients.delete(socket),
      device: () => {
        const piSugarBattery = getPiSugarBattery();
        return {
          camera: this.cameraAvailable,
          battery: piSugarBattery !== null || this.currentStatus?.battery_level !== undefined,
          piSugarBattery,
          browserAudio: webAudioBridge.isAudioEnabled(),
          appHardware: options.appHardware?.capabilities() ?? noAppHardware,
        };
      },
    });
    this.app.use(this.router.routes());
    this.app.use(this.router.allowedMethods());
    if (hatPlusUiMode() === "lvgl") {
      this.app.use(async (ctx, next) => {
        if (isLocalAppRequest(ctx.req)) await next();
      });
    }
    this.app.use(serve(staticRoot, { index: false }));
    this.app.use(serve(path.resolve(staticRoot, "../shared"), { index: false }));

    this.server = http.createServer(this.app.callback());
    this.wsServer = new WebSocketServer({
      server: this.server,
      path: "/ws",
      verifyClient: ({ req }: { req: http.IncomingMessage }) => !req.headers.origin || isMatchingBrowserOrigin(req),
    });
    this.wsServer.on("connection", (socket, request) => {
      this.appStudio.addClient(socket, request);
      this.wsClients.add(socket);
      if (this.currentStatus) {
        socket.send(JSON.stringify({ type: "state", payload: this.buildStatePayload() }));
      }
      socket.on("message", (message, isBinary) =>
        this.handleWsMessage(socket, message, isBinary),
      );
      socket.on("close", () => this.wsClients.delete(socket));
      socket.on("error", () => this.wsClients.delete(socket));
    });

    // Register with web-audio bridge for browser audio/camera commands
    webAudioBridge.setServer(this);

    this.server.listen(this.port, this.host, () => {
      console.log(
        `[HatPlusDisplay] UI server running at http://${this.host}:${this.port}`,
      );
      if (hatPlusUiMode() === "lvgl") this.lvgl = new HatPlusLvgl(this.port);
    });
  }

  setCameraAvailable(available: boolean): void {
    if (this.cameraAvailable === available) return;
    this.cameraAvailable = available;
    this.broadcastState();
  }

  updateStatus(status: Status): void {
    const prevCameraMode = this.currentStatus?.camera_mode || false;
    const nextImage = status.image || "";
    const prevImage = this.currentStatus?.image || "";
    if (nextImage !== prevImage) {
      this.imageRevision += 1;
    }
    this.currentStatus = { ...status };
    const nextCameraMode = this.currentStatus.camera_mode;
    if (!prevCameraMode && nextCameraMode) {
      this.cameraPreviewError = this.setUsbCameraRotation && spawnSync("which", ["ffmpeg"]).status !== 0
        ? "USB camera preview requires FFmpeg. Install ffmpeg and reopen the camera."
        : "";
      if (webAudioBridge.isCameraEnabled()) {
        webAudioBridge.notifyCameraStreamState(true);
      } else {
        this.sendCameraDaemonCommand("start_stream");
      }
    } else if (prevCameraMode && !nextCameraMode) {
      if (webAudioBridge.isCameraEnabled()) {
        webAudioBridge.notifyCameraStreamState(false);
      } else {
        this.sendCameraDaemonCommand("stop_stream");
      }
    }
    this.broadcastState();
  }

  forwardAppButton(pressed: boolean): boolean {
    return this.appStudio.forwardButton(pressed);
  }

  close(): void {
    this.lvgl?.close();
    this.lvgl = null;
    this.appStudio.close();
    webAudioBridge.setServer(null);
    this.wsServer?.close();
    this.wsServer = null;
    this.wsClients.clear();
    this.server?.close();
    this.server = null;
  }

  broadcastToWebClients(message: string | Buffer): void {
    for (const client of this.wsClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(message);
      }
    }
  }

  getWebClientCount(): number {
    return this.wsClients.size;
  }

  private resolveWebRoot(): string {
    return path.resolve(__dirname, "../..", "web", "whisplay-hat-plus");
  }

  private registerRoutes(staticRoot: string): void {
    this.router.get("/", (ctx) => {
      if (hatPlusUiMode() === "lvgl" &&
        (!isLocalAppRequest(ctx.req) ||
          ctx.query.appKiosk !== "1")) {
        ctx.status = 404;
        return;
      }
      ctx.set("Cache-Control", "no-store");
      ctx.type = "text/html";
      ctx.body = fs.createReadStream(path.join(staticRoot, "index.html"));
    });

    this.router.get("/image", (ctx) => {
      ctx.set("Cache-Control", "no-store");
      if (!this.currentStatus?.image) {
        ctx.status = 404;
        ctx.body = "No image";
        return;
      }
      const safePath = this.resolveSafeImagePath(this.currentStatus.image);
      if (!safePath || !fs.existsSync(safePath)) {
        ctx.status = 404;
        ctx.body = "Image not found";
        return;
      }
      ctx.type = getImageMimeType(safePath);
      ctx.body = fs.createReadStream(safePath);
    });

    this.router.get("/camera", (ctx) => {
      ctx.set("Cache-Control", "no-store");
      const framePath = ctx.query.still === "1"
        ? (this.currentStatus?.camera_shot === "saved"
          ? this.resolveSafeImagePath(this.currentStatus.capture_image_path) : null)
        : this.cameraFramePath;
      if (!framePath) {
        ctx.status = 404;
        ctx.body = "Camera frame not configured";
        return;
      }
      if (!fs.existsSync(framePath)) {
        ctx.status = 404;
        ctx.body = "Camera frame not found";
        return;
      }
      ctx.type = getImageMimeType(framePath);
      ctx.body = fs.createReadStream(framePath);
    });

    this.router.get("/emoji-svg/:filename", (ctx) => {
      const filename = ctx.params.filename;
      if (!/^[\da-f][\da-f\-]+\.svg$/i.test(filename)) {
        ctx.status = 400;
        return;
      }
      const svgPath = path.resolve(__dirname, "../..", "python", "emoji_svg", filename);
      if (!svgPath.startsWith(path.resolve(__dirname, "../..", "python", "emoji_svg"))) {
        ctx.status = 400;
        return;
      }
      if (!fs.existsSync(svgPath)) {
        ctx.status = 404;
        return;
      }
      ctx.type = "image/svg+xml";
      ctx.set("Cache-Control", "public, max-age=86400");
      ctx.body = fs.createReadStream(svgPath);
    });
  }

  private buildStatePayload(): any {
    if (!this.currentStatus) {
      return { ready: false };
    }
    return {
      ready: true,
      status: this.currentStatus.status,
      emoji: this.currentStatus.emoji,
      text: this.currentStatus.text,
      terminal_text: this.currentStatus.terminal_text,
      tool_placeholders: this.currentStatus.tool_placeholders,
      camera_available: this.cameraAvailable,
      camera_preview_error: this.currentStatus.camera_mode ? this.cameraPreviewError : "",
      scroll_speed: this.currentStatus.scroll_speed,
      scroll_sync: this.currentStatus.scroll_sync,
      brightness: this.currentStatus.brightness,
      RGB: this.currentStatus.RGB,
      battery_color: this.currentStatus.battery_color,
      battery_level: this.currentStatus.battery_level,
      battery_charging: this.currentStatus.battery_charging,
      pisugar_battery: getPiSugarBattery(),
      image: this.currentStatus.image,
      camera_mode: this.currentStatus.camera_mode,
      capture_image_path: this.currentStatus.capture_image_path,
      camera_shot: this.currentStatus.camera_shot,
      camera_rotation: this.setUsbCameraRotation ? this.cameraRotation : null,
      network_connected: this.currentStatus.wifi_signal_level > 0,
      vpn_connected: this.currentStatus.vpn_connected,
      rag_icon_visible: this.currentStatus.rag_icon_visible,
      image_icon_visible: this.currentStatus.image_icon_visible,
      music_progress: this.currentStatus.music_progress,
      music_duration_ms: this.currentStatus.music_duration_ms,
      image_revision: this.imageRevision,
    };
  }

  private broadcastState(): void {
    if (!this.currentStatus || this.wsClients.size === 0) return;
    const payload = JSON.stringify({ type: "state", payload: this.buildStatePayload() });
    for (const client of this.wsClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  private handleWsMessage(
    socket: WebSocket,
    message: RawData,
    isBinary: boolean,
  ): void {
    // Binary frames: audio / camera data from browser
    if (isBinary) {
      const buf = Buffer.isBuffer(message)
        ? message
        : Buffer.from(message as ArrayBuffer);
      if (buf.length < 2) return;
      const frameType = buf[0];
      const payload = buf.slice(1);
      if (frameType === FRAME_AUDIO_CHUNK) {
        webAudioBridge.handleAudioChunk(payload, socket);
      } else if (frameType === FRAME_LIVE_CAMERA) {
        webAudioBridge.handleLiveCameraFrame(payload);
      } else if (frameType === FRAME_CAMERA_CAPTURE) {
        webAudioBridge.handleCameraCaptureResult(payload);
      }
      return;
    }

    // Text / JSON
    let data: any;
    try {
      data = JSON.parse(message.toString());
    } catch {
      return;
    }

    if (this.appStudio.handle(socket, data)) return;

    if (data?.type === "button") {
      const action = String(data.action || "");
      if (action === "press") {
        this.onButtonPress();
      } else if (action === "release") {
        this.onButtonRelease();
      }
      return;
    }
    if (data?.type === "record_complete") {
      webAudioBridge.handleRecordComplete(socket);
      return;
    }
    if (data?.type === "play_complete") {
      webAudioBridge.handlePlayComplete(data.playId);
      return;
    }
    if (data?.type === "get_conversations") {
      socket.send(JSON.stringify({ type: "conversations", ...this.onConversationRequest() }));
      return;
    }
    if (data?.type === "change_conversation" &&
        (data.action === "create" || (data.action === "select" && typeof data.id === "string"))) {
      const result = this.onConversationRequest({ action: data.action, id: data.id });
      const payload = JSON.stringify({ type: "conversations", ...result });
      if (result.error) socket.send(payload);
      else this.broadcastToWebClients(payload);
      return;
    }
    if (data?.type === "get_volume") {
      this.sendVolumeToClient(socket);
      return;
    }
    if (data?.type === "get_auto_listening") {
      socket.send(JSON.stringify({ type: "auto_listening", enabled: isAutoListeningEnabled() }));
      return;
    }
    if (data?.type === "set_auto_listening" && typeof data.enabled === "boolean") {
      try {
        saveAutoListening(data.enabled);
        this.onAutoListeningChange(data.enabled);
        this.broadcastToWebClients(JSON.stringify({ type: "auto_listening", enabled: data.enabled }));
      } catch (error) {
        console.error("[HatPlusDisplay] Failed to set Auto Listening:", error);
        socket.send(JSON.stringify({
          type: "auto_listening", enabled: isAutoListeningEnabled(), error: "Unable to save Auto Listening.",
        }));
      }
      return;
    }
    if (data?.type === "get_ui_mode") {
      socket.send(JSON.stringify({ type: "ui_mode", mode: hatPlusUiMode() }));
      return;
    }
    if (data?.type === "set_volume") {
      const percent = Math.max(0, Math.min(100, parseInt(data.percent, 10) || 0));
      try {
        setVolumeByAmixer(percent);
      } catch (e) {
        console.error("[HatPlusDisplay] Failed to set volume:", e);
      }
      // Echo back updated volume
      this.sendVolumeToClient(socket);
      return;
    }
    if (data?.type === "camera_open" && this.cameraAvailable) {
      this.onCameraModeRequest();
      return;
    }
    const setRotation = this.setUsbCameraRotation;
    if (data?.type === "camera_rotate" && setRotation && this.currentStatus?.camera_mode) {
      const session = this.currentStatus.capture_image_path;
      this.rotationQueue = this.rotationQueue.then(async () => {
        if (!this.cameraAvailable || !this.currentStatus?.camera_mode ||
            this.currentStatus.camera_shot !== "live" || this.currentStatus.capture_image_path !== session) return;
        const angle = (this.cameraRotation + 90) % 360;
        await setRotation(angle);
        try {
          saveEnvSetting("USB_CAMERA_ROTATION", String(angle));
        } catch (error) {
          await setRotation(this.cameraRotation);
          throw error;
        }
        this.cameraRotation = angle;
        this.broadcastState();
      }).catch(error => {
        console.error("[Camera] Could not update USB camera rotation:", error);
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "camera_rotation_error" }));
      });
      return;
    }
    if (data?.type === "camera_shutter" && this.currentStatus?.camera_mode) {
      const session = this.currentStatus.capture_image_path;
      void this.rotationQueue.then(() => {
        if (this.currentStatus?.camera_mode && this.currentStatus.capture_image_path === session) {
          this.onCameraShutterRequest();
        }
      });
      return;
    }
    if (data?.type === "camera_back" && this.currentStatus?.camera_mode) {
      this.onCameraBackRequest();
      return;
    }
    if (data?.type === "camera_focus" && this.currentStatus?.camera_mode) {
      const x = Number(data.x);
      const y = Number(data.y);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        this.sendCameraDaemonCommand("focus", {
          x: Math.max(0, Math.min(1, x)),
          y: Math.max(0, Math.min(1, y)),
        });
      }
      return;
    }
    if (data?.type === "exit_app") {
      socket.send(JSON.stringify({ type: "exit_app_ack" }));
      if (!this.exitRequested) {
        this.exitRequested = true;
        setTimeout(() => this.onExitApp(), 100);
      }
      return;
    }
    if (data?.type === "ping") {
      socket.send(JSON.stringify({ type: "pong" }));
    }
  }

  private sendVolumeToClient(socket: WebSocket): void {
    try {
      const percent = Math.round(getCurrentLogPercent());
      socket.send(JSON.stringify({ type: "volume", percent }));
    } catch (e) {
      console.error("[HatPlusDisplay] Failed to get volume:", e);
      socket.send(JSON.stringify({ type: "volume", percent: 0 }));
    }
  }

  private resolveCameraFramePath(): string | null {
    const candidate = path.resolve(cameraFeedDir, "web_live.jpg");
    const safe = this.resolveSafeImagePath(candidate);
    return safe || null;
  }

  private sendCameraDaemonCommand(
    cmd: string,
    payload: Record<string, unknown> = {},
  ): void {
    const port = parseInt(process.env.WHISPLAY_CAMERA_DAEMON_PORT || "18765", 10);
    const socket = new Socket();
    socket.setTimeout(600);
    socket.connect(port, "127.0.0.1", () => {
      socket.write(`${JSON.stringify({ cmd, ...payload })}\n`);
      socket.end();
    });
    socket.on("error", () => {
      socket.destroy();
    });
    socket.on("timeout", () => {
      socket.destroy();
    });
  }

  private resolveSafeImagePath(imagePath: string): string | null {
    const resolved = path.resolve(imagePath);
    const base = path.resolve(dataDir);
    if (!resolved.startsWith(base + path.sep) && resolved !== base) {
      return null;
    }
    return resolved;
  }
}
