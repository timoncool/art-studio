import type { Allow } from "./scanHardcoded";

export const ALLOW: Allow = {
  tokens: new Set<string>([
    "JPEG XL", "GGUF", "ComfyUI", "Civitai", "OpenRouter", "GitHub", "Telegram", "X", "Claude Code", "Nerual Dreming",
    "Hugging Face", "HTTP", "HTTPS", "SOCKS5", "SOCKS4", "GPU", "VRAM", "RAM", "VRAM ·",
    "v", "Studio",
    "Content-Type",
    "YuE2 Studio", "MiniMax Music3 Studio", "ACE-Step Studio", "Dub Studio", "Speech Studio", "Art Studio", "Dungeon Ultimate", "Bulka", "VideoSOS",
  ]),
  cyrillicFiles: new Set(["lib/i18n.ts"]),
  // lib/mcpBridge.ts speaks only to the agent over MCP, in English: none of its text reaches the UI.
  skipFiles: new Set(["i18next.d.ts", "lib/mcpBridge.ts"]),
};

/**
 * Values that legitimately equal the English text: brands, units, abbreviations and words that are
 * spelled the same in the language. "*" applies to every language.
 */
export const SAME_AS_EN: Record<"*" | "ru" | "zh" | "es" | "pt" | "fr", string[]> = {
  "*": ["library.quickActions.mature", "create.form.choiceNames.flash", "create.form.choiceNames.sage", "create.form.choiceNames.int8", "create.form.choiceNames.easycache", "help.supportAnyCountryMethods", "app.name", "journal.line", "journal.quoted", "downloads.speed", "create.layer.lora", "models.kinds.lora", "models.kinds.vae", "models.kind.lora", "models.kind.vae", "lora.summary", "create.guide.minimaxH3.ex1", "create.guide.minimaxH3.ex2", "viewer.applied.loras", "shell.engines.backend.cuda13", "shell.engines.backend.cuda12", "shell.engines.backend.vulkan", "shell.engines.backend.metal", "shell.engines.sha", "shell.problem.code", "grid.numbersHint", "grid.sizesHint", "grid.cell.running", "grid.quoted", "upscale.megapixels"],
  ru: [],
  zh: ["units.gb", "units.mb", "units.kb", "units.b"],
  es: ["rail.editor", "runs.unit.s", "runs.unit.ms", "shell.offline.limitUnit", "settings.auto", "setup.error", "units.gb", "units.mb", "units.kb", "units.b", "units.watt", "hwPreset.ram", "journal.kind.proxy", "create.layer.control", "create.launch.seconds", "create.launch.minutes", "create.refs.detail.normal", "create.prompt.group", "create.prompt.viewText", "create.frame.opt.macro", "prompts.eye.prompt"],
  pt: ["rail.editor", "runs.unit.s", "runs.unit.ms", "shell.offline.limitUnit", "settings.auto", "units.gb", "units.mb", "units.kb", "units.b", "units.watt", "hwPreset.ram", "journal.kind.download", "journal.kind.proxy", "create.launch.seconds", "create.launch.minutes", "create.refs.detail.normal", "create.prompt.group", "create.prompt.kindTag", "create.frame.opt.macro", "create.frame.opt.tiltShift", "prompts.eye.prompt"],
  fr: ["rail.animations", "create.form.choiceNames.auto", "runs.unit.s", "runs.unit.ms", "shell.cmd.group", "shell.engines.backend.remote", "settings.auto", "units.watt", "bridge.agent", "journal.kind.proxy", "journal.kind.style", "create.layer.style", "create.operation.extend", "queue.operation.extend", "create.chain.extend", "models.page.description", "models.page.versions", "create.launch.seconds", "create.launch.minutes", "create.reference", "create.refs.meaning.composition", "create.refs.detail.normal", "create.prompt.group", "create.prompt.styles", "create.prompt.suggestions", "create.prompt.kindTag", "create.frame.opt.macro", "create.frame.group.palette", "create.frame.opt.paletteMono", "create.guide.part.licence", "prompts.eye.prompt", "rail.assistant", "grid.place.pages"],
};
