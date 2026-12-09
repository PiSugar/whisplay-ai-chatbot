import { z } from "zod";

export const appAssetTypes = new Map([
  ["css", "text/css"], ["js", "text/javascript"], ["mjs", "text/javascript"],
  ["json", "application/json"], ["svg", "image/svg+xml"], ["txt", "text/plain"],
]);

export function appAssetType(file: string): string | undefined {
  if (file.length > 140 || !/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(file)) return;
  return appAssetTypes.get(file.split(".").at(-1) ?? "");
}

export const maxAppLength = 240_000;
export const appFiles = z.record(z.string(), z.string().max(maxAppLength)).refine(files =>
  Object.keys(files).length <= 24 &&
  Object.keys(files).every(file => appAssetType(file)) &&
  Object.values(files).reduce((total, content) => total + content.length, 0) <= maxAppLength,
);

export function appApiOrigins(): string[] {
  const origins = new Set<string>();
  for (const entry of (process.env.WHISPLAY_APP_API_ORIGINS ?? "").split(",")) {
    try {
      const url = new URL(entry.trim());
      if (url.protocol === "https:" && url.pathname === "/" && !url.search && !url.hash &&
        !url.username && !url.password && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname) &&
        /[a-z]/i.test(url.hostname.split(".").at(-1) ?? "")) {
        origins.add(url.origin);
      }
    } catch { /* Ignore invalid or empty entries. */ }
  }
  return [...origins];
}
