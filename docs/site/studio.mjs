export const STUDIO = {
  id: 'art',
  name: 'Art Studio',
  repo: 'https://github.com/timoncool/art-studio',
  site: 'https://timoncool.github.io/art-studio/',
  updated: '2026-12-21',
  stable: '1.0.0',
  publishedPackages: ['windows', 'portable', 'macos', 'appimage', 'deb'],
  previewLabel: {"ru": "Тестовая версия", "en": "Preview", "es": "Versión de prueba", "pt": "Versão de teste", "zh": "预览版", "fr": "Version de test"},
  hero: '01-create',
  bento: [
    { feature: 0, shot: '02-home' },
    { feature: 1, shot: '03-models' },
    { feature: 2, shot: '04-library' },
    { feature: 3, shot: '05-canvas' },
    { feature: 4, shot: '06-assistant' },
    { feature: 5, shot: '07-settings' },
  ],
  arch:
    "React UI ─┐\n" +
    "          ├─ Art Studio.exe   (Tauri window + Rust/axum art-server)\n" +
    "Rust axum ┘        │\n" +
    "                   ├─ stable-diffusion.cpp   (C++/CUDA 13, CUDA 12, Vulkan, Metal, CPU)\n" +
    "                   ├─ llama.cpp                (Built-in Qwen3.5-4B VLM + Agent MCP)\n" +
    "                   └─ tinyasr                  (Local voice prompt dictation: Parakeet v3)",
};
