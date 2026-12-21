import { exec, spawn, type ChildProcess } from "child_process";
import { existsSync, statSync } from "fs";
import { resolve } from "path";
import { Socket } from "net";
import { getCurrentTimeTag } from "../utils";
import { WebDisplayServer } from "./web-display";
import { HatPlusDisplayServer, type HatPlusDisplayOptions } from "./hat-plus-display";
import { AppStudioError } from "../core/app-studio/studio";
import type { ConversationRequest, ConversationResponse, ConversationMessage } from "../type/conversation";
import { webAudioBridge } from "./web-audio-bridge";
import { detectHatPlusSensors, hasHatPlusSpeaker, HatPlusMotion, noAppHardware, playHatPlusTone } from "./hat-plus-app-hardware";
import { wakeScreen } from "./screen-wake";
import { detectHatModel, isHatPlusUiEnabled } from "../utils/hat-detect";
import { getBrightnessForStatus, idleLedOff } from "./brightness-settings";
import dotEnv from "dotenv";

dotEnv.config();

const USB_CAMERA_CHECK_INTERVAL_MS = 500;
const DOUBLE_CLICK_WINDOW_MS = 1500;
const DOUBLE_CLICK_MAX_PRESS_MS = process.env.WHISPLAY_EXTENDED_BUTTON_TIMING === "true" ? 650 : 450;

type ShutdownHandler = () => void | Promise<void>;
const shutdownHandlers = new Set<ShutdownHandler>();
let shutdownPromise: Promise<void> | null = null;

export interface Status {
  status: string;
  emoji: string;
  text: string;
  terminal_text: string;
  tool_placeholders: Record<string, string>;
  text_input_enabled?: boolean;
  scroll_speed: number;
  scroll_sync?: {
    char_end: number;
    duration_ms: number;
  };
  brightness: number;
  RGB: string;
  battery_color: string;
  battery_level: number | undefined;
  battery_charging: boolean;
  image: string;
  camera_mode: boolean;
  camera_capture?: boolean;
  camera_shot: "live" | "pending" | "saved";
  capture_image_path: string;
  wifi_signal_level: number;
  vpn_connected: boolean;
  rag_icon_visible: boolean;
  image_icon_visible: boolean;
  music_progress: number | undefined;
  music_duration_ms: number | undefined;
  approval_mode: boolean;
}

export class WhisplayDisplay {
  private currentStatus: Status = {
    status: "starting",
    emoji: "😊",
    text: "",
    terminal_text: "",
    tool_placeholders: {},
    text_input_enabled: false,
    scroll_speed: 3,
    scroll_sync: undefined,
    brightness: getBrightnessForStatus("starting"),
    RGB: "#00FF30",
    battery_color: "#000000",
    battery_level: undefined,
    battery_charging: false,
    image: "",
    camera_mode: false,
    camera_shot: "live",
    capture_image_path: "",
    wifi_signal_level: 0,
    vpn_connected: false,
    rag_icon_visible: false,
    image_icon_visible: false,
    music_progress: undefined,
    music_duration_ms: undefined,
    approval_mode: false,
  };

  private client = null as Socket | null;
  private buttonPressedCallback: () => void = () => {};
  private buttonReleasedCallback: () => void = () => {};
  private conversationRequestCallback: (request?: ConversationRequest) => ConversationResponse =
    () => ({ conversations: null });
  private startAppVoiceCallback: HatPlusDisplayOptions["startAppVoice"] = () => {
    throw new AppStudioError("The microphone is not ready.");
  };
  private autoListeningChangeCallback: (enabled: boolean) => void = () => {};
  private buttonDoubleClickCallback: (() => void) | null = null;
  private buttonDown = false;
  private buttonDownIsPhysical = false;
  private chatActive = true;
  private chatActiveChangeCallback: (active: boolean) => void = () => {};
  private onCameraCaptureCallback: () => void = () => {};
  private onCameraCaptureFailureCallback: () => void = () => {};
  private cameraModeRequestCallback: () => void = () => {};
  private cameraShutterRequestCallback: () => void = () => {};
  private cameraBackRequestCallback: () => void = () => {};
  private textInputCallback: (text: string) => void = () => {};
  private isReady: Promise<void>;
  private pythonProcess: ChildProcess | null = null;
  private buttonPressTimeArray: number[] = [];
  private buttonReleaseTimeArray: number[] = [];
  private webDisplay: WebDisplayServer | null = null;
  private deviceEnabled: boolean;
  private cameraEnabled: boolean;
  private readonly usbCameraDevice: string;
  private usbCameraConnected = false;
  private usbCameraTimer: NodeJS.Timeout | null = null;
  private receiveBuffer = "";
  private textCounterTimer: NodeJS.Timeout | null = null;
  private textCounterTemplate: string | null = null;
  private textCounterStartAt = 0;
  private daemonSocketPath = "/tmp/whisplay-daemon.sock";
  private hatPlusDisplay: HatPlusDisplayServer | null = null;
  private hatPlusButtonProcess: ReturnType<typeof spawn> | null = null;
  private hatPlusButtonBuffer = "";
  private hatPlusReady = false;
  private hatPlusLedReady = false;
  private appButtonDown = false;
  private appLedColor: string | null = null;
  private readonly appMotion = new HatPlusMotion();

  constructor() {
    const hatModel = detectHatModel();
    console.log(`[Display] Detected hat model: ${hatModel}`);
    const deviceDefault = hatModel !== "hat-plus";
    const envDeviceEnabled = parseBoolEnv("WHISPLAY_DEVICE_ENABLED", deviceDefault);
    const daemonDetected = existsSync(this.daemonSocketPath);
    this.deviceEnabled = envDeviceEnabled || daemonDetected;
    if (!envDeviceEnabled && daemonDetected) {
      console.log(
        `[Display] Detected whisplay-daemon at ${this.daemonSocketPath}, enabling hardware path automatically.`,
      );
    }
    this.cameraEnabled = parseBoolEnv("ENABLE_CAMERA", false);
    const webCameraEnabled = parseBoolEnv("WEB_CAMERA_ENABLED", false);
    this.usbCameraDevice = this.cameraEnabled && !webCameraEnabled
      ? process.env.USB_CAMERA_DEVICE?.trim() || ""
      : "";
    if (this.usbCameraDevice) {
      this.usbCameraConnected = this.isCameraAvailable();
      this.usbCameraTimer = setInterval(() => this.checkUsbCamera(), USB_CAMERA_CHECK_INTERVAL_MS);
      this.usbCameraTimer.unref();
    }
    if (this.cameraEnabled && !webCameraEnabled) {
      this.ensureCameraDaemon();
    }
    const webEnabled = parseBoolEnv("WHISPLAY_WEB_ENABLED", false);
    if (webEnabled) {
      const port = parseInt(process.env.WHISPLAY_WEB_PORT || "17880", 10);
      const host = process.env.WHISPLAY_WEB_HOST || "0.0.0.0";
      this.webDisplay = new WebDisplayServer({
        host,
        port,
        onButtonPress: () => this.handleButtonPressedEvent(),
        onButtonRelease: () => this.handleButtonReleasedEvent(),
        onTextInput: (text: string) => this.handleTextInputEvent(text),
      });
      this.webDisplay.updateStatus(this.currentStatus);
    }

    // Hat Plus DSI display server
    if (isHatPlusUiEnabled()) {
      const port = parseInt(process.env.WHISPLAY_HAT_PLUS_PORT || "17881", 10);
      const host = process.env.WHISPLAY_HAT_PLUS_HOST || "0.0.0.0";
      this.hatPlusDisplay = new HatPlusDisplayServer({
        host,
        port,
        cameraAvailable: this.usbCameraDevice ? this.usbCameraConnected : this.cameraEnabled,
        onButtonPress: () => this.handleButtonPressedEvent(),
        onButtonRelease: () => this.handleButtonReleasedEvent(),
        onChatActiveChange: active => this.setChatActive(active),
        startAppVoice: (client, onListening) => this.startAppVoiceCallback(client, onListening),
        appHardware: hatModel === "hat-plus" ? {
          canAcquire: () => !this.buttonDown && !this.appButtonDown && !this.currentStatus.camera_mode,
          capabilities: () => ({
            ...noAppHardware, ...detectHatPlusSensors(),
            led: this.hatPlusLedReady || Boolean(daemonDetected && this.client),
            button: this.hatPlusReady || Boolean(daemonDetected && this.client),
            speaker: hasHatPlusSpeaker(),
          }),
          setLed: color => {
            this.appLedColor = color;
            void this.sendToDisplay({ RGB: color ?? this.currentStatus.RGB });
          },
          startSensors: sample => this.appMotion.start(sample),
          playTone: playHatPlusTone,
        } : undefined,
        onAutoListeningChange: enabled => this.autoListeningChangeCallback(enabled),
        onConversationRequest: request => this.conversationRequestCallback(request),
        setUsbCameraRotation: this.usbCameraDevice
          ? angle => this.sendCameraDaemonCommand("set_usb_rotation", { rotation: String(angle) })
          : undefined,
        onCameraModeRequest: () => this.cameraModeRequestCallback(),
        onCameraShutterRequest: () => this.cameraShutterRequestCallback(),
        onCameraBackRequest: () => this.cameraBackRequestCallback(),
        onExitApp: () => {
          console.log("[HatPlusDisplay] Exit requested from settings.");
          process.kill(process.pid, "SIGTERM");
        },
      });
      this.hatPlusDisplay.updateStatus(this.currentStatus);
    }

    if (hatModel === "hat-plus" && !daemonDetected) {
      this.startHatPlusButtonProcess();
    }

    if (this.deviceEnabled) {
      this.startPythonProcess();
      this.isReady = new Promise<void>((resolve) => {
        this.connectWithRetry(15, resolve);
      });
    } else {
      this.isReady = Promise.resolve();
    }
  }

  private maybeEmitDoubleClick(): void {
    if (!this.buttonDoubleClickCallback) return;

    const now = Date.now();
    this.buttonPressTimeArray = this.buttonPressTimeArray.filter(
      (time) => now - time <= DOUBLE_CLICK_WINDOW_MS,
    );
    this.buttonReleaseTimeArray = this.buttonReleaseTimeArray.filter(
      (time) => now - time <= DOUBLE_CLICK_WINDOW_MS,
    );
    if (
      this.buttonPressTimeArray.length < 2 ||
      this.buttonReleaseTimeArray.length < 2
    ) {
      return;
    }

    const firstPress =
      this.buttonPressTimeArray[this.buttonPressTimeArray.length - 2];
    const secondPress =
      this.buttonPressTimeArray[this.buttonPressTimeArray.length - 1];
    const firstRelease =
      this.buttonReleaseTimeArray[this.buttonReleaseTimeArray.length - 2];
    const secondRelease =
      this.buttonReleaseTimeArray[this.buttonReleaseTimeArray.length - 1];
    const firstPressDuration = firstRelease - firstPress;
    const secondPressDuration = secondRelease - secondPress;
    const doubleClickDetected =
      firstPress <= firstRelease &&
      firstRelease <= secondPress &&
      secondPress <= secondRelease &&
      secondRelease - firstPress <= DOUBLE_CLICK_WINDOW_MS &&
      firstPressDuration <= DOUBLE_CLICK_MAX_PRESS_MS &&
      secondPressDuration <= DOUBLE_CLICK_MAX_PRESS_MS;

    if (doubleClickDetected) {
      this.buttonPressTimeArray = [];
      this.buttonReleaseTimeArray = [];
      this.buttonDoubleClickCallback();
    }
  }

  startPythonProcess(): void {
    if (!this.deviceEnabled) {
      return;
    }
    console.log("Starting Python process...");
    // Spawn Python directly (no shell wrapper) so kill() reaches the process
    // that holds the GPIO lines instead of leaving it orphaned.
    const child = spawn("python3", ["chatbot-ui.py"], {
      cwd: resolve(__dirname, "../../python"),
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.pythonProcess = child;
    child.on("error", (error) => {
      if (child.pid === undefined && this.pythonProcess === child) {
        this.pythonProcess = null;
      }
      console.error("Python process error:", error);
    });
    child.on("exit", (code, signal) => {
      if (code !== 0 && code !== null) {
        console.error(`Python process exited with code ${code}`);
      } else if (signal && this.pythonProcess === child) {
        console.error(`Python process terminated by ${signal}`);
      }
      if (this.pythonProcess === child) this.pythonProcess = null;
    });
    child.stdout.on("data", (data: Buffer) => console.log(data.toString()));
    child.stderr.on("data", (data: Buffer) => console.error(data.toString()));
  }

  killPythonProcess(): void {
    if (!this.deviceEnabled) {
      return;
    }
    if (this.pythonProcess) {
      console.log("Killing Python process...", this.pythonProcess.pid);
      try {
        this.pythonProcess.kill();
      } catch (error) {
        console.warn("Failed to terminate Python process:", error);
      }
      try {
        this.pythonProcess.kill("SIGKILL");
      } catch (error: any) {
        if (error?.code !== "ESRCH") {
          console.warn("Failed to force-kill Python process:", error);
        }
      }
      this.pythonProcess = null;
    }
  }

  private startHatPlusButtonProcess(): void {
    const scriptPath = resolve(__dirname, "../../python/hat-plus-button.py");
    console.log("[HatPlusButton] Starting GPIO button and RGB LED controller.");
    const child = spawn("python3", [scriptPath], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.hatPlusButtonProcess = child;
    this.hatPlusButtonBuffer = "";

    child.on("error", (error) => {
      console.error("[HatPlusButton] Failed to start controller:", error);
    });
    child.stdin.on("error", (error) => {
      console.error("[HatPlusButton] Failed to send RGB update:", error);
    });
    child.stdin.write(`${JSON.stringify({ RGB: this.appLedColor ?? this.currentStatus.RGB })}\n`);

    child.stdout.on("data", (chunk: Buffer) => {
      this.hatPlusButtonBuffer += chunk.toString();
      const lines = this.hatPlusButtonBuffer.split("\n");
      this.hatPlusButtonBuffer = lines.pop() || "";
      for (const line of lines) {
        try {
          const message = JSON.parse(line);
          if (message.event === "hardware_ready") {
            this.hatPlusReady = true;
            this.hatPlusLedReady = message.led === true;
          } else if (message.event === "button_pressed") {
            this.handleButtonPressedEvent(true);
          } else if (message.event === "button_released") {
            this.handleButtonReleasedEvent(true);
          }
        } catch {
          // Ignore non-JSON diagnostic output.
        }
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      console.error(chunk.toString().trim());
    });
    child.on("exit", (code, signal) => {
      if (this.hatPlusButtonProcess === child) {
        this.hatPlusButtonProcess = null;
        this.hatPlusReady = false;
        this.hatPlusLedReady = false;
        this.appButtonDown = false;
      }
      if (code !== 0 && signal !== "SIGTERM") {
        console.error(
          `[HatPlusButton] Monitor exited with code=${code} signal=${signal || "none"}`,
        );
      }
    });
  }

  stopHatPlusButtonProcess(): void {
    if (!this.hatPlusButtonProcess) return;
    this.hatPlusButtonProcess.kill("SIGTERM");
    this.hatPlusButtonProcess = null;
  }

  async connectWithRetry(
    retries: number = 10,
    outerResolve: () => void,
  ): Promise<void> {
    if (!this.deviceEnabled) {
      outerResolve();
      return;
    }
    await new Promise((resolve, reject) => {
      const attemptConnection = (attempt: number) => {
        this.connect()
          .then(() => {
            resolve(true);
          })
          .catch((err) => {
            if (attempt < retries) {
              console.log(`Connection attempt ${attempt} failed, retrying...`);
              setTimeout(() => attemptConnection(attempt + 1), 5000);
            } else {
              console.error("Failed to connect after multiple attempts:", err);
              reject(err);
            }
          });
      };
      attemptConnection(1);
    });
    outerResolve();
  }

  async connect(): Promise<void> {
    console.log("Connecting to local display socket...");
    return new Promise<void>((resolve, reject) => {
      // 销毁原来的this.client
      if (this.client) {
        this.client.destroy();
      }
      this.client = new Socket();
      this.client.connect(12345, "0.0.0.0", () => {
        console.log("Connected to local display socket");
        this.receiveBuffer = "";
        this.sendToDisplay(this.currentStatus);
        resolve();
      });
      this.client.on("data", (data: Buffer) => {
        this.receiveBuffer += data.toString();
        while (this.receiveBuffer.includes("\n")) {
          const newlineIndex = this.receiveBuffer.indexOf("\n");
          const line = this.receiveBuffer.slice(0, newlineIndex).trim();
          this.receiveBuffer = this.receiveBuffer.slice(newlineIndex + 1);
          if (!line || line === "OK") {
            continue;
          }
          console.log(
            `[${getCurrentTimeTag()}] Received data from Whisplay hat:`,
            line,
          );
          try {
            const json = JSON.parse(line);
            if (json.event === "button_pressed") {
              this.handleButtonPressedEvent(true);
            }
            if (json.event === "button_released") {
              this.handleButtonReleasedEvent(true);
            }
            if (json.event === "camera_capture") {
              this.handleCameraCaptureEvent(json.path || this.currentStatus.capture_image_path);
            }
            if (json.event === "camera_capture_failed") {
              this.handleCameraCaptureFailure(json.path || this.currentStatus.capture_image_path, "Camera hardware returned an error");
            }
            if (json.event === "exit_camera_mode") {
              this.display({ camera_mode: false });
            }
            if (json.event === "app_exit_requested") {
              void requestShutdown("Whisplay daemon requested app exit", 0);
            }
          } catch {
            // ignore invalid non-json lines
          }
        }
      });
      this.client.on("error", (err: any) => {
        // 如果是ECONNREFUSED
        if (err.code === "ECONNREFUSED") {
          reject(err);
        }
      });
    });
  }

  onButtonPressed(callback: () => void): void {
    this.buttonPressedCallback = callback;
  }

  onButtonReleased(callback: () => void): void {
    this.buttonReleasedCallback = callback;
  }

  publishConversation(update: ConversationResponse | { id: string; message: ConversationMessage }): void {
    const type = "message" in update ? "conversation_message" : "conversation_metadata";
    this.hatPlusDisplay?.broadcastToWebClients(JSON.stringify({ type, ...update }));
  }

  onConversationRequest(callback: (request?: ConversationRequest) => ConversationResponse): void {
    this.conversationRequestCallback = callback;
  }

  onAppVoiceCapture(callback: HatPlusDisplayOptions["startAppVoice"]): void {
    this.startAppVoiceCallback = callback;
  }

  onChatActiveChange(callback: (active: boolean) => void): void {
    this.chatActiveChangeCallback = callback;
    callback(this.chatActive);
  }

  private setChatActive(active: boolean): void {
    if (active === this.chatActive) return;
    this.chatActive = active;
    if (!active && !this.currentStatus.camera_mode) this.buttonDown = false;
    this.chatActiveChangeCallback(active);
  }

  onAutoListeningChange(callback: (enabled: boolean) => void): void {
    this.autoListeningChangeCallback = callback;
  }

  onButtonDoubleClick(callback: (() => void) | null): void {
    this.buttonDoubleClickCallback = callback || null;
  }

  onCameraCapture(callback: () => void): void {
    this.onCameraCaptureCallback = callback;
  }

  onCameraCaptureFailure(callback: () => void): void {
    this.onCameraCaptureFailureCallback = callback;
  }

  onCameraModeRequest(callback: (() => void) | null): void {
    this.cameraModeRequestCallback = callback || (() => {});
  }

  onCameraShutterRequest(callback: (() => void) | null): void {
    this.cameraShutterRequestCallback = callback || (() => {});
  }

  onCameraBackRequest(callback: (() => void) | null): void {
    this.cameraBackRequestCallback = callback || (() => {});
  }

  onTextInput(callback: (text: string) => void): void {
    this.textInputCallback = callback;
  }

  private async sendToDisplay(payload: Partial<Status> & { text_delta?: string }): Promise<void> {
    const encode = () => JSON.stringify(
      this.appLedColor !== null && "RGB" in payload ? { ...payload, RGB: this.appLedColor } : payload,
    );
    const controller = this.hatPlusButtonProcess;
    if (controller?.stdin?.writable && !controller.killed) {
      controller.stdin.write(`${encode()}\n`);
    }
    if (!this.deviceEnabled) {
      return;
    }
    await this.isReady;
    try {
      this.client?.write(`${encode()}\n`, "utf8", () => {
        // console.log("send", data);
      });
    } catch (error) {
      console.error("Failed to update display.");
    }
  }

  getCurrentStatus(): Status {
    return this.currentStatus;
  }

  private stopTextCounter(): void {
    if (this.textCounterTimer) {
      clearInterval(this.textCounterTimer);
      this.textCounterTimer = null;
    }
    this.textCounterTemplate = null;
    this.textCounterStartAt = 0;
  }

  private startTextCounter(template: string): void {
    this.stopTextCounter();
    this.textCounterTemplate = template;
    this.textCounterStartAt = Date.now();
    this.textCounterTimer = setInterval(() => {
      if (!this.textCounterTemplate) {
        this.stopTextCounter();
        return;
      }
      const elapsedSec = Math.floor((Date.now() - this.textCounterStartAt) / 1000);
      const renderedText = this.textCounterTemplate.replace(
        /\{count\}/g,
        `${elapsedSec}`,
      );
      if (this.currentStatus.text === renderedText) {
        return;
      }
      this.currentStatus.text = renderedText;
      this.sendToDisplay({ text: renderedText });
      this.webDisplay?.updateStatus(this.currentStatus);
      this.hatPlusDisplay?.updateStatus(this.currentStatus);
    }, 1000);
  }

  async display(newStatus: Partial<Status> = {}): Promise<void> {
    const previousText = this.currentStatus.text || "";
    const hasTextOverride = Object.prototype.hasOwnProperty.call(
      newStatus,
      "text",
    );
    const normalizedStatus: Partial<Status> = { ...newStatus };
    const effectiveStatus = normalizedStatus.status ?? this.currentStatus.status;
    const cameraMode = normalizedStatus.camera_mode ?? this.currentStatus.camera_mode;
    normalizedStatus.brightness = getBrightnessForStatus(effectiveStatus, cameraMode);
    if (effectiveStatus === "idle" && !cameraMode && idleLedOff) {
      normalizedStatus.RGB = "#000000";
    }
    if (hasTextOverride) {
      const incomingText = `${newStatus.text ?? ""}`;
      if (incomingText.includes("{count}")) {
        this.startTextCounter(incomingText);
        const initialText = incomingText.replace(/\{count\}/g, "0");
        normalizedStatus.text = initialText;
      } else {
        this.stopTextCounter();
      }
    }

    const {
      status,
      emoji,
      text,
      terminal_text,
      tool_placeholders,
      text_input_enabled,
      RGB,
      brightness,
      scroll_sync,
      battery_level,
      battery_charging,
      battery_color,
      image,
      camera_mode,
      camera_capture,
      capture_image_path,
      wifi_signal_level,
      vpn_connected,
      rag_icon_visible,
      image_icon_visible,
      music_progress,
      music_duration_ms,
      approval_mode,
    } = {
      ...this.currentStatus,
      ...normalizedStatus,
    };

    const changedValues = Object.entries(normalizedStatus).filter(
      ([key, value]) => (this.currentStatus as any)[key] !== value,
    );

    const isTextChanged = changedValues.some(([key]) => key === "text");

    this.currentStatus.status = status;
    this.currentStatus.emoji = emoji;
    this.currentStatus.text = text;
    this.currentStatus.terminal_text = terminal_text;
    this.currentStatus.tool_placeholders = tool_placeholders;
    this.currentStatus.text_input_enabled = text_input_enabled;
    this.currentStatus.RGB = RGB;
    this.currentStatus.brightness = brightness;
    this.currentStatus.scroll_sync = scroll_sync;
    this.currentStatus.battery_level = battery_level;
    this.currentStatus.battery_charging = battery_charging;
    this.currentStatus.battery_color = battery_color;
    this.currentStatus.image = image;
    this.currentStatus.camera_mode = camera_mode;
    if (normalizedStatus.camera_shot) this.currentStatus.camera_shot = normalizedStatus.camera_shot;
    this.currentStatus.capture_image_path = capture_image_path;
    this.currentStatus.wifi_signal_level = wifi_signal_level;
    this.currentStatus.vpn_connected = vpn_connected;
    this.currentStatus.rag_icon_visible = rag_icon_visible;
    this.currentStatus.image_icon_visible = image_icon_visible;
    this.currentStatus.music_progress = music_progress;
    this.currentStatus.music_duration_ms = music_duration_ms;
    this.currentStatus.approval_mode = approval_mode;
    
    const changedValuesObj = Object.fromEntries(changedValues);
    if (changedValues.some(([key]) => key === "brightness")) {
      console.log(`[Display] Backlight ${brightness}% (${status})`);
    }
    if (
      isTextChanged &&
      typeof changedValuesObj.text === "string" &&
      changedValuesObj.text.startsWith(previousText)
    ) {
      changedValuesObj.text_delta = changedValuesObj.text.slice(previousText.length);
      delete changedValuesObj.text;
    }
    if (isTextChanged) {
      console.log("send data:", formatDisplayPayloadForLog(changedValuesObj));
    }

    if (normalizedStatus.camera_capture) {
      const capturePath = normalizedStatus.capture_image_path || this.currentStatus.capture_image_path;
      if (capturePath) {
        const webCamEnabled = parseBoolEnv("WEB_CAMERA_ENABLED", false);
        if (webCamEnabled && webAudioBridge.isCameraAvailable()) {
          // Request capture from browser camera regardless of physical device state.
          webAudioBridge
            .requestCameraCapture(capturePath)
            .then(() => this.handleCameraCaptureEvent(capturePath))
            .catch((error) => this.handleCameraCaptureFailure(capturePath, error));
        } else if (!this.deviceEnabled) {
          // No physical hardware and no web camera: use the Pi camera daemon.
          this.sendCameraDaemonCommand("capture", { path: capturePath })
            .then(() => this.handleCameraCaptureEvent(capturePath))
            .catch((error) => this.handleCameraCaptureFailure(capturePath, error));
        }
        // When deviceEnabled=true and no web camera: chatbot-ui.py handles the capture.
      }
    }

    this.sendToDisplay(changedValuesObj);
    this.webDisplay?.updateStatus(this.currentStatus);
    this.hatPlusDisplay?.updateStatus(this.currentStatus);
  }

  private handleButtonPressedEvent(physical = false): void {
    if (physical) {
      wakeScreen();
      if (this.hatPlusDisplay?.forwardAppButton(true)) {
        this.appButtonDown = true;
        return;
      }
    }
    if (!this.chatActive && !(physical && this.currentStatus.camera_mode)) return;
    if (this.buttonDown) return;
    this.buttonDown = true;
    this.buttonDownIsPhysical = physical;
    this.buttonPressTimeArray.push(Date.now());
    console.log("emit pressed");
    this.buttonPressedCallback();
  }

  private handleButtonReleasedEvent(physical = false): void {
    if (physical && this.appButtonDown) {
      this.appButtonDown = false;
      this.hatPlusDisplay?.forwardAppButton(false);
      return;
    }
    if (!this.buttonDown || physical !== this.buttonDownIsPhysical) return;
    this.buttonDown = false;
    this.buttonReleaseTimeArray.push(Date.now());
    console.log("emit released");
    this.buttonReleasedCallback();
    this.maybeEmitDoubleClick();
  }

  resetButtonState(): void {
    this.buttonDown = false;
    this.buttonDownIsPhysical = false;
    this.buttonPressTimeArray = [];
    this.buttonReleaseTimeArray = [];
  }

  isButtonDown(): boolean {
    return this.buttonDown;
  }

  private handleCameraCaptureFailure(path: string, error: unknown): void {
    console.error("[Camera] Capture failed:", error);
    if (this.currentStatus.capture_image_path === path && this.currentStatus.camera_shot === "pending") {
      this.onCameraCaptureFailureCallback();
    }
  }

  private handleCameraCaptureEvent(path = this.currentStatus.capture_image_path): void {
    if (path === this.currentStatus.capture_image_path) this.onCameraCaptureCallback();
  }

  private handleTextInputEvent(text: string): void {
    this.textInputCallback(text);
  }

  stopWebDisplay(): void {
    if (this.usbCameraTimer) {
      clearInterval(this.usbCameraTimer);
      this.usbCameraTimer = null;
    }
    this.webDisplay?.close();
    this.webDisplay = null;
    this.hatPlusDisplay?.close();
    this.hatPlusDisplay = null;
  }

  isCameraAvailable(): boolean {
    if (!this.usbCameraDevice) return this.cameraEnabled;
    try {
      return statSync(this.usbCameraDevice, { throwIfNoEntry: false })?.isCharacterDevice() ?? false;
    } catch {
      return false;
    }
  }

  private checkUsbCamera(): void {
    const connected = this.isCameraAvailable();
    if (connected !== this.usbCameraConnected) {
      this.usbCameraConnected = connected;
      console.log(`[Camera] USB camera ${connected ? "connected" : "disconnected"}`);
      this.hatPlusDisplay?.setCameraAvailable(connected);
    }
    if (!connected && this.currentStatus.camera_mode) {
      this.cameraBackRequestCallback();
    }
  }

  private ensureCameraDaemon(): void {
    const command = `cd ${resolve(
      __dirname,
      "../../python",
    )} && python3 camera.py --ensure-daemon`;
    exec(command, (error, stdout, stderr) => {
      if (error) {
        console.warn("[CameraDaemon] ensure failed:", error.message);
        return;
      }
      if (stdout?.trim()) {
        console.log(stdout.trim());
      }
      if (stderr?.trim()) {
        console.warn(stderr.trim());
      }
    });
  }

  private sendCameraDaemonCommand(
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
}

// Create a singleton instance to maintain backward compatibility
const displayInstance = new WhisplayDisplay();

export const display = displayInstance.display.bind(displayInstance);
export const getCurrentStatus =
  displayInstance.getCurrentStatus.bind(displayInstance);
export const onButtonPressed =
  displayInstance.onButtonPressed.bind(displayInstance);
export const onButtonReleased =
  displayInstance.onButtonReleased.bind(displayInstance);
export const publishConversation = displayInstance.publishConversation.bind(displayInstance);
export const onConversationRequest =
  displayInstance.onConversationRequest.bind(displayInstance);
export const onAppVoiceCapture = displayInstance.onAppVoiceCapture.bind(displayInstance);
export const onChatActiveChange = displayInstance.onChatActiveChange.bind(displayInstance);
export const onAutoListeningChange =
  displayInstance.onAutoListeningChange.bind(displayInstance);
export const onButtonDoubleClick =
  displayInstance.onButtonDoubleClick.bind(displayInstance);
export const onCameraCaptureFailure =
  displayInstance.onCameraCaptureFailure.bind(displayInstance);
export const resetButtonState =
  displayInstance.resetButtonState.bind(displayInstance);
export const onCameraCapture =
  displayInstance.onCameraCapture.bind(displayInstance);
export const onCameraModeRequest =
  displayInstance.onCameraModeRequest.bind(displayInstance);
export const onCameraShutterRequest =
  displayInstance.onCameraShutterRequest.bind(displayInstance);
export const onCameraBackRequest =
  displayInstance.onCameraBackRequest.bind(displayInstance);
export const onTextInput =
  displayInstance.onTextInput.bind(displayInstance);
export const isButtonDown =
  displayInstance.isButtonDown.bind(displayInstance);
export const isCameraAvailable =
  displayInstance.isCameraAvailable.bind(displayInstance);

export function registerShutdownHandler(handler: ShutdownHandler): () => void {
  shutdownHandlers.add(handler);
  return () => shutdownHandlers.delete(handler);
}

async function requestShutdown(reason: string, exitCode: number): Promise<void> {
  if (shutdownPromise) return shutdownPromise;

  shutdownPromise = (async () => {
    console.log(`${reason}; shutting down...`);
    for (const handler of shutdownHandlers) {
      try {
        await handler();
      } catch (error) {
        console.error("Shutdown handler failed:", error);
      }
    }
    cleanup();
    process.exit(exitCode);
  })();

  return shutdownPromise;
}

function cleanup() {
  console.log("Cleaning up display process before exit...");
  displayInstance.killPythonProcess();
  displayInstance.stopHatPlusButtonProcess();
  displayInstance.stopWebDisplay();
}

// kill the Python process on exit signals
process.on("exit", cleanup);
["SIGINT", "SIGTERM"].forEach((signal) => {
  process.on(signal, () => {
    void requestShutdown(`Received ${signal}`, 0);
  });
});
process.on("uncaughtException", (err) => {
  console.error("Uncaught Exception:", err);
  void requestShutdown("Uncaught exception", 1);
});
process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled Rejection at:", promise, "reason:", reason);
  void requestShutdown("Unhandled rejection", 1);
});
process.on("keyboardInterrupt", () => {
  void requestShutdown("Keyboard interrupt received", 0);
});

function parseBoolEnv(key: string, defaultValue: boolean): boolean {
  const raw = process.env[key];
  if (!raw) {
    return defaultValue;
  }
  return raw.toLowerCase() === "true" || raw === "1";
}

function formatDisplayPayloadForLog(payload: Record<string, any>): string {
  const logPayload = { ...payload };

  if (typeof logPayload.text_delta === "string") {
    logPayload.deltaText = summarizeLogText(logPayload.text_delta);
    delete logPayload.text_delta;
  }

  if (typeof logPayload.text === "string") {
    logPayload.textPreview = summarizeLogText(logPayload.text);
    logPayload.textLength = logPayload.text.length;
    delete logPayload.text;
  }

  return JSON.stringify(logPayload);
}

function summarizeLogText(text: string, maxChars = 80): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, maxChars)}... (${text.length} chars)`;
}
