import { spawn } from "child_process";

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

// The screen opens generated pictures with Pillow (python/chatbot-ui.py; install_dependencies.sh installs
// python3-pillow), so a picture is saved only after Pillow has checked its structure (verify: chunks and
// checksums) and decoded all of it (load), since load alone accepts a cut PNG whose pixels are all there.
// Exit 3 = no Pillow.
const PILLOW_CHECK = `import io, sys
try:
    from PIL import Image
except ImportError:
    sys.exit(3)
data = sys.stdin.buffer.read()
Image.open(io.BytesIO(data)).verify()
image = Image.open(io.BytesIO(data))
image.load()
print(image.format)`;
const EXTENSIONS: Record<string, string> = { PNG: "png", JPEG: "jpg", MPO: "jpg", WEBP: "webp" };
export const NO_PILLOW = "no-pillow";

// The extension for a PNG, JPEG or WebP that decodes in full; null for anything else (an HTML page, cut or
// garbled data, marker-only files); NO_PILLOW when python3 or Pillow is missing, so nothing can be checked.
export function decodedExtension(bytes: Buffer): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn("python3", ["-c", PILLOW_CHECK], { stdio: ["pipe", "pipe", "ignore"], timeout: 30_000 });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("error", () => resolve(NO_PILLOW));
    child.on("close", (code) => resolve(code === 3 ? NO_PILLOW : code === 0 ? EXTENSIONS[out.trim()] ?? null : null));
    child.stdin.on("error", () => {}); // Python may exit before reading everything
    child.stdin.end(bytes);
  });
}

// Buffer.from(…, "base64") skips characters it can't read, so the text is checked before it is decoded.
export function decodeBase64(text: string): Buffer | null {
  const clean = text.replace(/\s+/g, "");
  return clean.length % 4 === 0 && BASE64.test(clean) ? Buffer.from(clean, "base64") : null;
}
