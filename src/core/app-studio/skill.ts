import { readFileSync } from "node:fs";
import path from "node:path";
import { hatPlusUiMode, hostAudioOnly } from "../../config/hat-plus-ui";

const root = path.resolve(__dirname, "../../../skills/whisplay-app-studio");

function read(file: string): string {
  return readFileSync(path.join(root, file), "utf8").trim();
}

export function appSkillInstructions(editing: boolean, recovering: boolean): string {
  const stage = recovering ? "recover" : editing ? "edit" : "create";
  return [read("SKILL.md"), read(`references/${stage}.md`),
    "Submit the result using submit_app_action. Use reply for a necessary clarification."].join("\n");
}

export function appRenderingGuide(): string {
  const guides = [read("references/icons.md"), read("references/sound.md")];
  guides.push(hostAudioOnly()
    ? "Lyra requires host-only audio. Never use Web Audio, AudioContext, OfflineAudioContext, OscillatorNode or HTML audio. Remove browser audio from existing apps on edits. If the speaker is unavailable, stay silent."
    : "Web Audio is a fallback only on a user gesture after the host explicitly reports speaker false.");
  if (hatPlusUiMode() === "lvgl") guides.push(read("references/lvgl.md"));
  return guides.join("\n");
}

export function deviceApiGuide(): string {
  return read("references/device-api.md");
}
