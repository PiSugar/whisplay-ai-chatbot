import { readFileSync } from "node:fs";
import path from "node:path";
import { hatPlusUiMode } from "../../config/hat-plus-ui";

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
  const icons = read("references/icons.md");
  return hatPlusUiMode() === "lvgl" ? [icons, read("references/lvgl.md")].join("\n") : icons;
}

export function deviceApiGuide(): string {
  return read("references/device-api.md");
}
