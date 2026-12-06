<div align="center">

<img src="frontend/public/favicon.png" alt="" width="96" height="96" />

# Art Studio

[English](README.md) · [Русский](README.ru.md) · [简体中文](README.zh.md) · [Español](README.es.md) · **Français** · [Português](README.pt.md)

**Créez et retouchez des images avec des modèles d’IA ouverts, sur votre propre ordinateur : FLUX.3 Image Klein, Qwen-Image 2.1, Krea 2 Turbo, Ideogram 4.0, Fibo 2.0 et MiniMax H3-Image réunis dans une application native. Sans Python, sans cloud, sans abonnement.**

[![Version](https://img.shields.io/github/v/release/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/releases/latest)
[![Licence](https://img.shields.io/github/license/timoncool/art-studio?style=flat-square)](LICENSE)
[![Étoiles](https://img.shields.io/github/stars/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/stargazers)
[![Dernier commit](https://img.shields.io/github/last-commit/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/commits/main)
[![CI](https://img.shields.io/github/actions/workflow/status/timoncool/art-studio/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/timoncool/art-studio/actions/workflows/ci.yml)
[![État du projet](https://img.shields.io/badge/status-beta_0.0.1-3b82f6?style=flat-square)](#état-du-projet)

![Art Studio — création d’une image](docs/screenshots/wip-create.jpg)

</div>

> **Bêta publique (0.0.1).** Téléchargez les paquets pour Windows, Linux et macOS sur la page [Releases](https://github.com/timoncool/art-studio/releases/latest). Le moteur et le catalogue de modèles se mettent à jour indépendamment de l’application.

## Présentation

**Art Studio** est un studio de création d’images qui fait tourner les derniers modèles ouverts sur votre
propre carte graphique. Décrivez l’image souhaitée, choisissez un modèle et retrouvez le résultat dans un fil
où vous pouvez comparer, affiner et conserver vos créations. L’application télécharge elle-même les modèles,
les LoRA et le moteur. Avant chaque génération, elle vous indique si le modèle tient dans la mémoire de votre carte.

C’est une **application entièrement native** : un service Rust et une interface React dans Tauri, avec le
moteur [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) qui tourne dans le même processus
avec CUDA ou Vulkan. Art Studio fait partie de la même famille que [YuE2 Studio](https://github.com/timoncool/YuE2-Studio)
et [Speech Studio](https://github.com/timoncool/speech-studio) : mêmes conventions d’interface, même accès MCP
pour les agents et modèles partagés entre les studios pour éviter de les télécharger deux fois.

## Pour les agents IA

Lorsqu’Art Studio est en cours d’exécution, son service MCP est accessible à l’adresse `http://127.0.0.1:8798/mcp`.
Un agent comme Claude Code, Claude Desktop, Cursor ou Codex dispose des mêmes fonctions que l’interface, via le
même code : créer des images, parcourir et installer les modèles, composer des grilles de comparaison et consulter
la bibliothèque et la file d’attente.

```bash
claude mcp add --transport http art-studio http://127.0.0.1:8798/mcp
```

Pour les autres clients : `{ "mcpServers": { "art-studio": { "type": "streamable-http", "url": "http://127.0.0.1:8798/mcp" } } }`.
Le guide fourni par le serveur se trouve dans [docs/mcp-skill.md](docs/mcp-skill.md) ; commencez par l’outil `studio_status`.

## État du projet

**Dans la bêta 0.0.1 :**

- **Premier démarrage** — détecte la carte graphique, recommande un ensemble de modèles adapté et télécharge les fichiers manquants avec reprise et vérification SHA-256.
- **Création** — prompt, modèle et dimensions, aperçu en direct à chaque étape, variations, préréglages, styles, piles de LoRA et images de référence ; FLUX.3 Image Klein et Krea 2 Turbo vérifiés sur RTX 4090.
- **Canevas et retouche** — éditeur par calques avec import/export OpenRaster, extension de canevas, retouche locale vérifiée, calques et masques de texte éditables, corrections de couleur, agrandissement (Fast/Detail/Huge) et poses prédéfinies.
- **Bibliothèque** — recherche par prompt et expressions, filtre par palette de couleurs dominantes, détection des doublons exacts, recherches enregistrées, pagination aléatoire avec graine, actions par lot et annulation de corbeille.
- **Grilles de comparaison** — comparez prompts, modèles, intensités LoRA, graines et dimensions sur jusqu’à trois axes et enregistrez la grille en image.
- **Modèles et catalogues** — six ensembles avec estimation VRAM et installation en un clic, plus navigation en direct sur Civitai, Hugging Face, CivArchive, ModelScope et OpenModelDB.
- **Moteur et mises à jour indépendantes** — les builds signés de `stable-diffusion.cpp` (CUDA 12, Vulkan, CPU) et le catalogue de modèles se mettent à jour indépendamment de l’application, avec maintien et retour arrière.
- **Scénarios, cloud et MCP** — scénarios enregistrés, fournisseurs cloud optionnels et interface MCP complète (`/mcp`).
- **Six langues d’interface** — anglais, russe, chinois, espagnol, français et portugais.

**En préparation :** modèles de vision/profondeur complets (actuellement fixture CPU de débogage), entraînement LoRA sur votre GPU, build Metal macOS du moteur et écosystème d’extensions.

## Ensembles de modèles

| Ensemble | Usage | Mémoire graphique |
|---|---|---|
| FLUX.3 Image Klein | Modèle léger : génération rapide et retouche à partir d’images de référence | Dès 8 Go (4 Go avec mémoire d’échange), fonctionne aussi sur CPU |
| Qwen-Image 2.1 | Modèle principal : Turbo pour la vitesse, modèle complet pour la qualité | Dès 12 Go (8 Go avec mémoire d’échange) |
| Krea 2 Turbo | Photographies | Dès 12 Go |
| Ideogram 4.0 | Texte dans les images | Dès 12 Go |
| Fibo 2.0 | Composition à partir d’une description structurée | Dès 12 Go |
| MiniMax H3-Image | Qualité maximale | Dès 24 Go |

L’application affiche la licence de chaque modèle avant le téléchargement.

## Compiler à partir des sources

Windows 10/11 x64, Rust stable (MSVC), Node.js 24.

```bash
cargo build -p art-server
cargo test --workspace
cd frontend && npm ci && npm run build
```

Lancez le service avec le dossier de données de votre choix, puis ouvrez `http://127.0.0.1:8798/` :

```bash
ART_STUDIO_ROOT=<folder> ART_STUDIO_PORT=8798 STUDIO_TELEMETRY=0 target/debug/art-server
```

Pour compiler l’application de bureau : `cargo build --manifest-path desktop/src-tauri/Cargo.toml`.
Toutes les vérifications figurent dans [AGENTS.md](AGENTS.md) ; l’intégration continue les exécute à chaque push.

### Installation manuelle des composants sous Windows

Les chemins sont relatifs au dossier de données d’Art Studio. Sous Windows, il s’agit du dossier de l’exécutable s’il est accessible en écriture, ou de `%LOCALAPPDATA%\Art Studio` dans le cas contraire. La version portable utilise toujours le dossier de l’exécutable. Si `ART_STUDIO_ROOT` est défini, il indique le dossier de données.

<!-- downloads:start -->
| Composant | Besoin | Fichiers (liens directs) | Taille | Où le placer |
|---|---|---|---|---|
| Qwen-Image 2.1 Turbo Q4_K_S | facultatif | [qwen-image-2.1-turbo-Q4_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q4_K_S.gguf) → `models\image\qwen-image-2.1-turbo-Q4_K_S.gguf` | 3.9 GB | tel quel, au chemin indiqué après la flèche |
| Qwen-Image 2.1 Turbo Q4_K_M | facultatif | [qwen-image-2.1-turbo-Q4_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q4_K_M.gguf) → `models\image\qwen-image-2.1-turbo-Q4_K_M.gguf` | 4.2 GB | tel quel, au chemin indiqué après la flèche |
| Qwen-Image 2.1 Turbo Q5_K_S | facultatif | [qwen-image-2.1-turbo-Q5_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q5_K_S.gguf) → `models\image\qwen-image-2.1-turbo-Q5_K_S.gguf` | 4.5 GB | tel quel, au chemin indiqué après la flèche |
| Qwen-Image 2.1 Turbo Q5_K_M | facultatif | [qwen-image-2.1-turbo-Q5_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q5_K_M.gguf) → `models\image\qwen-image-2.1-turbo-Q5_K_M.gguf` | 5.4 GB | tel quel, au chemin indiqué après la flèche |
| Qwen-Image 2.1 Turbo Q6_K | facultatif | [qwen-image-2.1-turbo-Q6_K.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q6_K.gguf) → `models\image\qwen-image-2.1-turbo-Q6_K.gguf` | 6.3 GB | tel quel, au chemin indiqué après la flèche |
| Qwen-Image 2.1 Turbo Q8_0 | facultatif | [qwen-image-2.1-turbo-Q8_0.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q8_0.gguf) → `models\image\qwen-image-2.1-turbo-Q8_0.gguf` | 7.6 GB | tel quel, au chemin indiqué après la flèche |
| Qwen-Image 2.1 Q4_K_S | facultatif | [qwen-image-2.1-Q4_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q4_K_S.gguf) → `models\image\qwen-image-2.1-Q4_K_S.gguf` | 3.9 GB | tel quel, au chemin indiqué après la flèche |
| Qwen-Image 2.1 Q4_K_M | facultatif | [qwen-image-2.1-Q4_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q4_K_M.gguf) → `models\image\qwen-image-2.1-Q4_K_M.gguf` | 4.2 GB | tel quel, au chemin indiqué après la flèche |
| Qwen-Image 2.1 Q5_K_S | facultatif | [qwen-image-2.1-Q5_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q5_K_S.gguf) → `models\image\qwen-image-2.1-Q5_K_S.gguf` | 4.5 GB | tel quel, au chemin indiqué après la flèche |
| Qwen-Image 2.1 Q5_K_M | facultatif | [qwen-image-2.1-Q5_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q5_K_M.gguf) → `models\image\qwen-image-2.1-Q5_K_M.gguf` | 5.4 GB | tel quel, au chemin indiqué après la flèche |
| Qwen-Image 2.1 Q6_K | facultatif | [qwen-image-2.1-Q6_K.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q6_K.gguf) → `models\image\qwen-image-2.1-Q6_K.gguf` | 6.3 GB | tel quel, au chemin indiqué après la flèche |
| Qwen-Image 2.1 Q8_0 | facultatif | [qwen-image-2.1-Q8_0.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q8_0.gguf) → `models\image\qwen-image-2.1-Q8_0.gguf` | 7.6 GB | tel quel, au chemin indiqué après la flèche |
| FLUX.3 Image Klein Q4_K_M | facultatif | [flux-3-image-klein-Q4_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q4_K_M.gguf) → `models\image\flux-3-image-klein-Q4_K_M.gguf` | 3.7 GB | tel quel, au chemin indiqué après la flèche |
| FLUX.3 Image Klein UD-Q4_K_XL | facultatif | [flux-3-image-klein-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-UD-Q4_K_XL.gguf) → `models\image\flux-3-image-klein-UD-Q4_K_XL.gguf` | 3.9 GB | tel quel, au chemin indiqué après la flèche |
| FLUX.3 Image Klein Q5_K_M | facultatif | [flux-3-image-klein-Q5_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q5_K_M.gguf) → `models\image\flux-3-image-klein-Q5_K_M.gguf` | 4.2 GB | tel quel, au chemin indiqué après la flèche |
| FLUX.3 Image Klein UD-Q5_K_XL | facultatif | [flux-3-image-klein-UD-Q5_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-UD-Q5_K_XL.gguf) → `models\image\flux-3-image-klein-UD-Q5_K_XL.gguf` | 4.5 GB | tel quel, au chemin indiqué après la flèche |
| FLUX.3 Image Klein Q6_K | facultatif | [flux-3-image-klein-Q6_K.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q6_K.gguf) → `models\image\flux-3-image-klein-Q6_K.gguf` | 4.8 GB | tel quel, au chemin indiqué après la flèche |
| FLUX.3 Image Klein Q8_0 | facultatif | [flux-3-image-klein-Q8_0.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q8_0.gguf) → `models\image\flux-3-image-klein-Q8_0.gguf` | 6.1 GB | tel quel, au chemin indiqué après la flèche |
| FLUX.3 Image Klein Base Q4_K_M | facultatif | [flux-3-image-klein-base-Q4_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q4_K_M.gguf) → `models\image\flux-3-image-klein-base-Q4_K_M.gguf` | 3.6 GB | tel quel, au chemin indiqué après la flèche |
| FLUX.3 Image Klein Base UD-Q4_K_XL | facultatif | [flux-3-image-klein-base-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-UD-Q4_K_XL.gguf) → `models\image\flux-3-image-klein-base-UD-Q4_K_XL.gguf` | 3.9 GB | tel quel, au chemin indiqué après la flèche |
| FLUX.3 Image Klein Base Q5_K_M | facultatif | [flux-3-image-klein-base-Q5_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q5_K_M.gguf) → `models\image\flux-3-image-klein-base-Q5_K_M.gguf` | 4.2 GB | tel quel, au chemin indiqué après la flèche |
| FLUX.3 Image Klein Base UD-Q5_K_XL | facultatif | [flux-3-image-klein-base-UD-Q5_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-UD-Q5_K_XL.gguf) → `models\image\flux-3-image-klein-base-UD-Q5_K_XL.gguf` | 4.5 GB | tel quel, au chemin indiqué après la flèche |
| FLUX.3 Image Klein Base Q6_K | facultatif | [flux-3-image-klein-base-Q6_K.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q6_K.gguf) → `models\image\flux-3-image-klein-base-Q6_K.gguf` | 4.8 GB | tel quel, au chemin indiqué après la flèche |
| FLUX.3 Image Klein Base Q8_0 | facultatif | [flux-3-image-klein-base-Q8_0.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q8_0.gguf) → `models\image\flux-3-image-klein-base-Q8_0.gguf` | 6.1 GB | tel quel, au chemin indiqué après la flèche |
| Ideogram 4.0 Q4_0 | facultatif | [ideogram4-Q4_0.gguf](https://huggingface.co/leejet/ideogram-4-GGUF/resolve/c93c0ac616d3abc7910c9af0bf117244ce3a11c4/ideogram4-Q4_0.gguf) → `models\image\ideogram4-Q4_0.gguf` | 5.6 GB | tel quel, au chemin indiqué après la flèche |
| Unconditional model Ideogram 4.0 Q4_0 | facultatif | [ideogram4_uncond-Q4_0.gguf](https://huggingface.co/leejet/ideogram-4-GGUF/resolve/c93c0ac616d3abc7910c9af0bf117244ce3a11c4/ideogram4_uncond-Q4_0.gguf) → `models\image\ideogram4_uncond-Q4_0.gguf` | 5.6 GB | tel quel, au chemin indiqué après la flèche |
| Ideogram 4.0 Q8_0 | facultatif | [ideogram4-Q8_0.gguf](https://huggingface.co/stduhpf/ideogram-4-gguf/resolve/a680529ff62976da5ed76a344e699d0faa6bcd00/ideogram4-Q8_0.gguf) → `models\image\ideogram4-Q8_0.gguf` | 10.1 GB | tel quel, au chemin indiqué après la flèche |
| Unconditional model Ideogram 4.0 Q8_0 | facultatif | [ideogram4_unconditional-Q8_0.gguf](https://huggingface.co/stduhpf/ideogram-4-gguf/resolve/a680529ff62976da5ed76a344e699d0faa6bcd00/ideogram4_unconditional-Q8_0.gguf) → `models\image\ideogram4_unconditional-Q8_0.gguf` | 10.1 GB | tel quel, au chemin indiqué après la flèche |
| Fibo 2.0 Dev Q4_K_M | facultatif | [fibo2-dev-Q4_K_M.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q4_K_M.gguf) → `models\image\fibo2-dev-Q4_K_M.gguf` | 5.5 GB | tel quel, au chemin indiqué après la flèche |
| Fibo 2.0 Dev Q6_K | facultatif | [fibo2-dev-Q6_K.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q6_K.gguf) → `models\image\fibo2-dev-Q6_K.gguf` | 7.0 GB | tel quel, au chemin indiqué après la flèche |
| Fibo 2.0 Dev Q8_0 | facultatif | [fibo2-dev-Q8_0.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q8_0.gguf) → `models\image\fibo2-dev-Q8_0.gguf` | 8.9 GB | tel quel, au chemin indiqué après la flèche |
| MiniMax H3-Image Q4_K_M | facultatif | [MiniMax-H3-Image-Pruned-Q4_K_M.gguf](https://huggingface.co/Abiray/MiniMax-H3-Image-GGUF/resolve/fec7ec774db49d0c785bdc2174a488576b7396dd/MiniMax-H3-Image-Pruned-Q4_K_M.gguf) → `models\image\MiniMax-H3-Image-Pruned-Q4_K_M.gguf` | 11.6 GB | tel quel, au chemin indiqué après la flèche |
| MiniMax H3-Image Q5_K_M | facultatif | [MiniMax-H3-Image-Pruned-Q5_K_M.gguf](https://huggingface.co/Abiray/MiniMax-H3-Image-GGUF/resolve/fec7ec774db49d0c785bdc2174a488576b7396dd/MiniMax-H3-Image-Pruned-Q5_K_M.gguf) → `models\image\MiniMax-H3-Image-Pruned-Q5_K_M.gguf` | 14.1 GB | tel quel, au chemin indiqué après la flèche |
| MiniMax H3-Image Q8_0 | facultatif | [minimax_h3_image_pruned-Q8_0.gguf](https://huggingface.co/Hearthscale/MiniMax-H3-Image-GGUF/resolve/2cd99b1e7307385b61def10c5caf0cbbef3aaaa2/minimax_h3_image_pruned-Q8_0.gguf) → `models\image\minimax_h3_image_pruned-Q8_0.gguf` | 21.4 GB | tel quel, au chemin indiqué après la flèche |
| Krea 2 Turbo Q4_K_M | facultatif | [Krea-2-Turbo-Q4_K_M.gguf](https://huggingface.co/realrebelai/KREA-2_GGUFs/resolve/9721c3ec932c43dff6dbb5793a816d9ad105277f/TURBO/Krea-2-Turbo-Q4_K_M.gguf) → `models\image\krea2-turbo-Q4_K_M.gguf` | 7.2 GB | tel quel, au chemin indiqué après la flèche |
| LoRA Krea 2 identity edit | facultatif | [krea2_identity_edit_v1_2_r128.safetensors](https://huggingface.co/conradlocke/krea2-identity-edit/resolve/89e9e7a09ee2e5c9331e952063d79b1b8a703280/krea2_identity_edit_v1_2_r128.safetensors) → `models\image\krea2-identity-edit-r128.safetensors` | 914 MB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-VL-4B Q4_K_M | facultatif | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q4_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q4_K_M.gguf) → `models\image\qwen3-vl-4b-abliterated-Q4_K_M.gguf` | 2.5 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-VL-4B Q5_K_S | facultatif | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_S.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_S.gguf) → `models\image\qwen3-vl-4b-abliterated-Q5_K_S.gguf` | 2.8 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-VL-4B Q5_K_M | facultatif | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_M.gguf) → `models\image\qwen3-vl-4b-abliterated-Q5_K_M.gguf` | 2.9 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-VL-4B Q6_K | facultatif | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q6_K.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q6_K.gguf) → `models\image\qwen3-vl-4b-abliterated-Q6_K.gguf` | 3.3 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-VL-4B Q8_0 | facultatif | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q8_0.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q8_0.gguf) → `models\image\qwen3-vl-4b-abliterated-Q8_0.gguf` | 4.3 GB | tel quel, au chemin indiqué après la flèche |
| Vision projector Qwen3-VL-4B F16 | facultatif | [mmproj-F16.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/mmproj-F16.gguf) → `models\image\qwen3-vl-4b-abliterated-mmproj-F16.gguf` | 836 MB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-VL-8B Q4_K_M | facultatif | [Qwen3VL-8B-Instruct-Q4_K_M.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/Qwen3VL-8B-Instruct-Q4_K_M.gguf) → `models\image\Qwen3VL-8B-Instruct-Q4_K_M.gguf` | 5.0 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-VL-8B Q8_0 | facultatif | [Qwen3VL-8B-Instruct-Q8_0.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/Qwen3VL-8B-Instruct-Q8_0.gguf) → `models\image\Qwen3VL-8B-Instruct-Q8_0.gguf` | 8.7 GB | tel quel, au chemin indiqué après la flèche |
| Vision projector Qwen3-VL-8B F16 | facultatif | [mmproj-Qwen3VL-8B-Instruct-F16.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/mmproj-Qwen3VL-8B-Instruct-F16.gguf) → `models\image\mmproj-Qwen3VL-8B-Instruct-F16.gguf` | 1.2 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-VL-32B MiniMax-H3 Q4_K_M | facultatif | [qwen3vl_32b_minimax_h3-Q4_K_M.gguf](https://huggingface.co/leejet/MiniMax-H3-GGUF/resolve/eee1dd2f05b755b28bd1b785925cbfeebfcba9d9/qwen3vl_32b_minimax_h3-Q4_K_M.gguf) → `models\image\qwen3vl_32b_minimax_h3-Q4_K_M.gguf` | 18.2 GB | tel quel, au chemin indiqué après la flèche |
| Picture decoder (VAE) Wan 2.1 | facultatif | [wan_2.1_vae.safetensors](https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/123acf1cc74bccbb9bfff8ac1ee72edc08c2341d/split_files/vae/wan_2.1_vae.safetensors) → `models\image\wan_2.1_vae.safetensors` | 254 MB | tel quel, au chemin indiqué après la flèche |
| Picture decoder (VAE) FLUX.2 | facultatif | [flux2-vae.safetensors](https://huggingface.co/Comfy-Org/flux2-klein/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files/vae/flux2-vae.safetensors) → `models\image\flux2-vae.safetensors` | 336 MB | tel quel, au chemin indiqué après la flèche |
| Preview decoder TAEF2 | facultatif | [taef2.safetensors](https://huggingface.co/madebyollin/taef2/resolve/bd244ebfe4398c84fbf312a2f1c868c676b500e3/taef2.safetensors) → `models\image\taef2.safetensors` | 11 MB | tel quel, au chemin indiqué après la flèche |
| Picture decoder (VAE) Qwen-Image 2.1 | facultatif | [qwen_image_2.1_vae_bf16.safetensors](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/aacf31a6d48e707f352ecba714cee0680da3479b/vae/qwen_image_2.1_vae_bf16.safetensors) → `models\image\qwen_image_2.1_vae_bf16.safetensors` | 676 MB | tel quel, au chemin indiqué après la flèche |
| Preview decoder TAEQI2.1 | facultatif | [taeqi2_1.safetensors](https://huggingface.co/madebyollin/taeqi2_1/resolve/5d62f11fee0068b4df7bd699ddab685e32174010/taeqi2_1.safetensors) → `models\image\taeqi2_1.safetensors` | 31 MB | tel quel, au chemin indiqué après la flèche |
| Picture decoder (VAE) MiniMax H3-Image | facultatif | [minimax_h3_image_vae_fp16.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3-Image/resolve/0bb149f51e3156ed4b90dd45d5620346bfe1df8f/vae/minimax_h3_image_vae_fp16.safetensors) → `models\image\minimax_h3_image_vae_fp16.safetensors` | 1.2 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-VL-8B Abliterated IQ4_XS | facultatif | [Huihui-Qwen3-VL-8B-Instruct-abliterated-IQ4_XS.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-IQ4_XS.gguf) → `models\image\qwen3-vl-8b-abliterated-IQ4_XS.gguf` | 4.6 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-VL-8B Abliterated Q4_K_S | facultatif | [Huihui-Qwen3-VL-8B-Instruct-abliterated-Q4_K_S.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-Q4_K_S.gguf) → `models\image\qwen3-vl-8b-abliterated-Q4_K_S.gguf` | 4.8 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-VL-8B Abliterated Q4_K_M | facultatif | [Huihui-Qwen3-VL-8B-Instruct-abliterated-Q4_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-Q4_K_M.gguf) → `models\image\qwen3-vl-8b-abliterated-Q4_K_M.gguf` | 5.0 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-VL-8B Abliterated Q5_K_M | facultatif | [Huihui-Qwen3-VL-8B-Instruct-abliterated-Q5_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-Q5_K_M.gguf) → `models\image\qwen3-vl-8b-abliterated-Q5_K_M.gguf` | 5.9 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-VL-8B Abliterated Q6_K | facultatif | [Huihui-Qwen3-VL-8B-Instruct-abliterated-Q6_K.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-Q6_K.gguf) → `models\image\qwen3-vl-8b-abliterated-Q6_K.gguf` | 6.7 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-VL-8B Abliterated Q8_0 | facultatif | [Huihui-Qwen3-VL-8B-Instruct-abliterated-Q8_0.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/Huihui-Qwen3-VL-8B-Instruct-abliterated-Q8_0.gguf) → `models\image\qwen3-vl-8b-abliterated-Q8_0.gguf` | 8.7 GB | tel quel, au chemin indiqué après la flèche |
| Vision projector Qwen3-VL-8B Abliterated F16 | facultatif | [mmproj-F16.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF/resolve/97426eb428c5c67d117aaba47d924af9209ee824/mmproj-F16.gguf) → `models\image\qwen3-vl-8b-abliterated-mmproj-F16.gguf` | 1.2 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3.5-9B Abliterated IQ4_XS | facultatif | [Huihui-Qwen3.5-9B-abliterated.IQ4_XS.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.IQ4_XS.gguf) → `models\image\qwen3.5-9b-abliterated-IQ4_XS.gguf` | 5.1 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3.5-9B Abliterated Q4_K_S | facultatif | [Huihui-Qwen3.5-9B-abliterated.Q4_K_S.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.Q4_K_S.gguf) → `models\image\qwen3.5-9b-abliterated-Q4_K_S.gguf` | 5.3 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3.5-9B Abliterated Q4_K_M | facultatif | [Huihui-Qwen3.5-9B-abliterated.Q4_K_M.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.Q4_K_M.gguf) → `models\image\qwen3.5-9b-abliterated-Q4_K_M.gguf` | 5.6 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3.5-9B Abliterated Q5_K_M | facultatif | [Huihui-Qwen3.5-9B-abliterated.Q5_K_M.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.Q5_K_M.gguf) → `models\image\qwen3.5-9b-abliterated-Q5_K_M.gguf` | 6.5 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3.5-9B Abliterated Q6_K | facultatif | [Huihui-Qwen3.5-9B-abliterated.Q6_K.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.Q6_K.gguf) → `models\image\qwen3.5-9b-abliterated-Q6_K.gguf` | 7.4 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3.5-9B Abliterated Q8_0 | facultatif | [Huihui-Qwen3.5-9B-abliterated.Q8_0.gguf](https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/419ca34f424adbd9276c09e0271cb6b718e8da1d/Huihui-Qwen3.5-9B-abliterated.Q8_0.gguf) → `models\image\qwen3.5-9b-abliterated-Q8_0.gguf` | 9.5 GB | tel quel, au chemin indiqué après la flèche |
| Tokenizer Qwen3.5 Tokenizer | facultatif | [tokenizer.json](https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/resolve/f972bd4b4b9e3852133cc5da954d87bc32cd8fb9/tokenizer/tokenizer.json) → `models\aux\qwen3.5-tokenizer.json` | 20 MB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-4B Z-Image Abliterated Q4_K_S | facultatif | [Z-Image-AbliteratedV1.Q4_K_S.gguf](https://huggingface.co/BennyDaBall/Qwen3-4b-Z-Image-Turbo-AbliteratedV1/resolve/f3b6fc678771ca5a983c9dd4d5946f666c14c467/Z-Image-AbliteratedV1.Q4_K_S.gguf) → `models\image\qwen3-4b-z-abliterated-Q4_K_S.gguf` | 2.4 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-4B Z-Image Abliterated Q4_K_M | facultatif | [Z-Image-AbliteratedV1.Q4_K_M.gguf](https://huggingface.co/BennyDaBall/Qwen3-4b-Z-Image-Turbo-AbliteratedV1/resolve/f3b6fc678771ca5a983c9dd4d5946f666c14c467/Z-Image-AbliteratedV1.Q4_K_M.gguf) → `models\image\qwen3-4b-z-abliterated-Q4_K_M.gguf` | 2.5 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-4B Z-Image Abliterated Q5_K_M | facultatif | [Z-Image-AbliteratedV1.Q5_K_M.gguf](https://huggingface.co/BennyDaBall/Qwen3-4b-Z-Image-Turbo-AbliteratedV1/resolve/f3b6fc678771ca5a983c9dd4d5946f666c14c467/Z-Image-AbliteratedV1.Q5_K_M.gguf) → `models\image\qwen3-4b-z-abliterated-Q5_K_M.gguf` | 2.9 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-4B Z-Image Abliterated Q6_K | facultatif | [Z-Image-AbliteratedV1.Q6_K.gguf](https://huggingface.co/BennyDaBall/Qwen3-4b-Z-Image-Turbo-AbliteratedV1/resolve/f3b6fc678771ca5a983c9dd4d5946f666c14c467/Z-Image-AbliteratedV1.Q6_K.gguf) → `models\image\qwen3-4b-z-abliterated-Q6_K.gguf` | 3.3 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Qwen3-4B Z-Image Abliterated Q8_0 | facultatif | [Z-Image-AbliteratedV1.Q8_0.gguf](https://huggingface.co/BennyDaBall/Qwen3-4b-Z-Image-Turbo-AbliteratedV1/resolve/f3b6fc678771ca5a983c9dd4d5946f666c14c467/Z-Image-AbliteratedV1.Q8_0.gguf) → `models\image\qwen3-4b-z-abliterated-Q8_0.gguf` | 4.3 GB | tel quel, au chemin indiqué après la flèche |
| Picture decoder (VAE) FLUX.1 AE | facultatif | [ae.safetensors](https://huggingface.co/Comfy-Org/z_image_turbo/resolve/6fc90a3b1b653e935a0d175e260736de25b84df5/split_files/vae/ae.safetensors) → `models\image\flux1_ae.safetensors` | 335 MB | tel quel, au chemin indiqué après la flèche |
| MiniMax H3-Image Q4_K_S | facultatif | [minimax_h3_image_pruned-Q4_K_S.gguf](https://huggingface.co/unsloth/MiniMax-H3-Image-GGUF/resolve/0d25c7349e007529691bbc0f4426b579fce7de01/minimax_h3_image_pruned-Q4_K_S.gguf) → `models\image\minimax_h3_image_pruned-Q4_K_S.gguf` | 11.5 GB | tel quel, au chemin indiqué après la flèche |
| MiniMax H3-Image UD-Q4_K_XL | facultatif | [minimax_h3_image_pruned-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/MiniMax-H3-Image-GGUF/resolve/0d25c7349e007529691bbc0f4426b579fce7de01/minimax_h3_image_pruned-UD-Q4_K_XL.gguf) → `models\image\minimax_h3_image_pruned-UD-Q4_K_XL.gguf` | 13.6 GB | tel quel, au chemin indiqué après la flèche |
| MiniMax H3-Image Q6_K | facultatif | [minimax_h3_image_pruned-Q6_K.gguf](https://huggingface.co/unsloth/MiniMax-H3-Image-GGUF/resolve/0d25c7349e007529691bbc0f4426b579fce7de01/minimax_h3_image_pruned-Q6_K.gguf) → `models\image\minimax_h3_image_pruned-Q6_K.gguf` | 16.6 GB | tel quel, au chemin indiqué après la flèche |
| Krea 2 Turbo Q5_K_M | facultatif | [krea2_turbo-Q5_K_M.gguf](https://huggingface.co/vantagewithai/Krea-2-Turbo-GGUF/resolve/390847e2835c16bdf82303731e3d35b874760d89/krea2_turbo-Q5_K_M.gguf) → `models\image\krea2_turbo-Q5_K_M.gguf` | 8.9 GB | tel quel, au chemin indiqué après la flèche |
| Krea 2 Turbo Q6_K | facultatif | [krea2_turbo-Q6_K.gguf](https://huggingface.co/vantagewithai/Krea-2-Turbo-GGUF/resolve/390847e2835c16bdf82303731e3d35b874760d89/krea2_turbo-Q6_K.gguf) → `models\image\krea2_turbo-Q6_K.gguf` | 10.6 GB | tel quel, au chemin indiqué après la flèche |
| Krea 2 Turbo Q8_0 | facultatif | [krea2_turbo-Q8_0.gguf](https://huggingface.co/vantagewithai/Krea-2-Turbo-GGUF/resolve/390847e2835c16bdf82303731e3d35b874760d89/krea2_turbo-Q8_0.gguf) → `models\image\krea2_turbo-Q8_0.gguf` | 13.7 GB | tel quel, au chemin indiqué après la flèche |
| Qwen-Image 2.1 Uncensored Omni Q4_0 | facultatif | [qwen-image-2.1-step90000-Q4_0.gguf](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/qwen-image-2.1-step90000-Q4_0.gguf) → `models\image\qwen-image-2.1-step90000-Q4_0.gguf` | 4.2 GB | tel quel, au chemin indiqué après la flèche |
| Qwen-Image 2.1 Uncensored Omni Q4_K_M | facultatif | [qwen-image-2.1-step90000-Q4_K_M.gguf](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/qwen-image-2.1-step90000-Q4_K_M.gguf) → `models\image\qwen-image-2.1-step90000-Q4_K_M.gguf` | 4.5 GB | tel quel, au chemin indiqué après la flèche |
| Qwen-Image 2.1 Uncensored Omni Q5_K_M | facultatif | [qwen-image-2.1-step90000-Q5_K_M.gguf](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/qwen-image-2.1-step90000-Q5_K_M.gguf) → `models\image\qwen-image-2.1-step90000-Q5_K_M.gguf` | 5.2 GB | tel quel, au chemin indiqué après la flèche |
| Qwen-Image 2.1 Uncensored Omni Q6_K | facultatif | [qwen-image-2.1-step90000-Q6_K.gguf](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/qwen-image-2.1-step90000-Q6_K.gguf) → `models\image\qwen-image-2.1-step90000-Q6_K.gguf` | 6.0 GB | tel quel, au chemin indiqué après la flèche |
| Qwen-Image 2.1 Uncensored Omni Q8_0 | facultatif | [qwen-image-2.1-step90000-Q8_0.gguf](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/qwen-image-2.1-step90000-Q8_0.gguf) → `models\image\qwen-image-2.1-step90000-Q8_0.gguf` | 7.7 GB | tel quel, au chemin indiqué après la flèche |
| LoRA Qwen-Image 2.1 Omni 4-step Turbo | facultatif | [chatrlabs-omni-turbo-4step-fp32.safetensors](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/resolve/79d823a994650dd1d9ba3222f2950a4cc088570a/chatrlabs-omni-turbo-4step-fp32.safetensors) → `models\lora\chatrlabs-omni-turbo-4step-fp32.safetensors` | 671 MB | tel quel, au chemin indiqué après la flèche |
| MOSS Image SFT Q4_K_M | facultatif | [MOSS-Image-SFT-Q4_K_M.gguf](https://huggingface.co/unsloth/MOSS-Image-SFT-GGUF/resolve/40d3b35cea314e6069cd09bd5ac9a4005760b3b1/MOSS-Image-SFT-Q4_K_M.gguf) → `models\image\MOSS-Image-SFT-Q4_K_M.gguf` | 3.2 GB | tel quel, au chemin indiqué après la flèche |
| MOSS Image SFT UD-Q4_K_XL | facultatif | [MOSS-Image-SFT-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/MOSS-Image-SFT-GGUF/resolve/40d3b35cea314e6069cd09bd5ac9a4005760b3b1/MOSS-Image-SFT-UD-Q4_K_XL.gguf) → `models\image\MOSS-Image-SFT-UD-Q4_K_XL.gguf` | 3.4 GB | tel quel, au chemin indiqué après la flèche |
| MOSS Image SFT UD-Q5_K_XL | facultatif | [MOSS-Image-SFT-UD-Q5_K_XL.gguf](https://huggingface.co/unsloth/MOSS-Image-SFT-GGUF/resolve/40d3b35cea314e6069cd09bd5ac9a4005760b3b1/MOSS-Image-SFT-UD-Q5_K_XL.gguf) → `models\image\MOSS-Image-SFT-UD-Q5_K_XL.gguf` | 3.9 GB | tel quel, au chemin indiqué après la flèche |
| MOSS Image SFT UD-Q6_K_XL | facultatif | [MOSS-Image-SFT-UD-Q6_K_XL.gguf](https://huggingface.co/unsloth/MOSS-Image-SFT-GGUF/resolve/40d3b35cea314e6069cd09bd5ac9a4005760b3b1/MOSS-Image-SFT-UD-Q6_K_XL.gguf) → `models\image\MOSS-Image-SFT-UD-Q6_K_XL.gguf` | 4.5 GB | tel quel, au chemin indiqué après la flèche |
| MOSS Image SFT Q8_0 | facultatif | [MOSS-Image-SFT-Q8_0.gguf](https://huggingface.co/unsloth/MOSS-Image-SFT-GGUF/resolve/40d3b35cea314e6069cd09bd5ac9a4005760b3b1/MOSS-Image-SFT-Q8_0.gguf) → `models\image\MOSS-Image-SFT-Q8_0.gguf` | 5.5 GB | tel quel, au chemin indiqué après la flèche |
| LoRA MOSS Image NSFW Uncensored | facultatif | [MOSS-Image-NSFW-Uncensored-LoRA-ComfyUI.safetensors](https://huggingface.co/axiomofmind/Moss-image-nsfw-uncensored-lora/resolve/5f24e258ebb2a7d8aa77ee4940504dd57b54d5b9/MOSS-Image-NSFW-Uncensored-LoRA-ComfyUI.safetensors) → `models\lora\MOSS-Image-NSFW-Uncensored-LoRA-ComfyUI.safetensors` | 74 MB | tel quel, au chemin indiqué après la flèche |
| LoRA MOSS Image Edit HQ | facultatif | [armV7s1-moss-edit-lora.safetensors](https://huggingface.co/akhaliq/MOSS-Image-Edit-HQ/resolve/ee1493ba577437e70b88bc4499b85cc7aa4594ca/armV7s1-moss-edit-lora.safetensors) → `models\lora\armV7s1-moss-edit-lora.safetensors` | 496 MB | tel quel, au chemin indiqué après la flèche |
| Z-Image Turbo Q4_K_S | facultatif | [z_image_turbo-Q4_K_S.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q4_K_S.gguf) → `models\image\z_image_turbo-Q4_K_S.gguf` | 4.7 GB | tel quel, au chemin indiqué après la flèche |
| Z-Image Turbo Q4_K_M | facultatif | [z_image_turbo-Q4_K_M.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q4_K_M.gguf) → `models\image\z_image_turbo-Q4_K_M.gguf` | 5.0 GB | tel quel, au chemin indiqué après la flèche |
| Z-Image Turbo Q5_K_S | facultatif | [z_image_turbo-Q5_K_S.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q5_K_S.gguf) → `models\image\z_image_turbo-Q5_K_S.gguf` | 5.2 GB | tel quel, au chemin indiqué après la flèche |
| Z-Image Turbo Q5_K_M | facultatif | [z_image_turbo-Q5_K_M.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q5_K_M.gguf) → `models\image\z_image_turbo-Q5_K_M.gguf` | 5.5 GB | tel quel, au chemin indiqué après la flèche |
| Z-Image Turbo Q6_K | facultatif | [z_image_turbo-Q6_K.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q6_K.gguf) → `models\image\z_image_turbo-Q6_K.gguf` | 5.9 GB | tel quel, au chemin indiqué après la flèche |
| Z-Image Turbo Q8_0 | facultatif | [z_image_turbo-Q8_0.gguf](https://huggingface.co/jayn7/Z-Image-Turbo-GGUF/resolve/6e2dff8e3abd78051c1211fb5833a03818a2f3cc/z_image_turbo-Q8_0.gguf) → `models\image\z_image_turbo-Q8_0.gguf` | 7.2 GB | tel quel, au chemin indiqué après la flèche |
| Z-Image Turbo NSFW v2 Q8_0 | facultatif | [z_image_nsfw_v2-Q8_0.gguf](https://huggingface.co/lesliemore/z-image-turbo-nsfw-v2-GGUF/resolve/7567e753c45bdd16ea9c1c052af97c27a8a4a071/z_image_nsfw_v2-Q8_0.gguf) → `models\image\z_image_nsfw_v2-Q8_0.gguf` | 7.2 GB | tel quel, au chemin indiqué après la flèche |
| P-H3-Image Q4_K | facultatif | [P-H3-Image-AD-Q4_K.gguf](https://huggingface.co/AtomicChat/P-H3-Image-GGUF/resolve/371ae0bd4159dc07963a463fda0ae47f537f9b78/P-H3-Image-AD-Q4_K.gguf) → `models\image\P-H3-Image-AD-Q4_K.gguf` | 11.6 GB | tel quel, au chemin indiqué après la flèche |
| P-H3-Image Q5_K | facultatif | [P-H3-Image-AD-Q5_K.gguf](https://huggingface.co/AtomicChat/P-H3-Image-GGUF/resolve/371ae0bd4159dc07963a463fda0ae47f537f9b78/P-H3-Image-AD-Q5_K.gguf) → `models\image\P-H3-Image-AD-Q5_K.gguf` | 13.3 GB | tel quel, au chemin indiqué après la flèche |
| P-H3-Image Q6_K | facultatif | [P-H3-Image-AD-Q6_K.gguf](https://huggingface.co/AtomicChat/P-H3-Image-GGUF/resolve/371ae0bd4159dc07963a463fda0ae47f537f9b78/P-H3-Image-AD-Q6_K.gguf) → `models\image\P-H3-Image-AD-Q6_K.gguf` | 16.8 GB | tel quel, au chemin indiqué après la flèche |
| P-H3-Image Q8_0 | facultatif | [P-H3-Image-Q8_0.gguf](https://huggingface.co/AtomicChat/P-H3-Image-GGUF/resolve/371ae0bd4159dc07963a463fda0ae47f537f9b78/P-H3-Image-Q8_0.gguf) → `models\image\P-H3-Image-Q8_0.gguf` | 21.7 GB | tel quel, au chemin indiqué après la flèche |
| Text connector P-H3 Text Connector | facultatif | [diffusion_pytorch_model.safetensors](https://huggingface.co/PrunaAI/P-H3-Image/resolve/e6030847022639fea1ca0a52cf7f945ba5ae8d07/text_connector/diffusion_pytorch_model.safetensors) → `models\aux\p-h3-text-connector.safetensors` | 262 MB | tel quel, au chemin indiqué après la flèche |
| Picture decoder (VAE) P-H3 Image VAE INT8 | facultatif | [p-h3-image_vae_int8_convrot.safetensors](https://huggingface.co/PrunaAI/P-H3-Image-Comfy/resolve/177745a635feb2f0adf3db3693297cb63fea3dda/vae/p-h3-image_vae_int8_convrot.safetensors) → `models\image\p-h3-image_vae_int8_convrot.safetensors` | 3.1 GB | tel quel, au chemin indiqué après la flèche |
| Ming-Image 0.2 Design Q4_K_S | facultatif | [Ming-Image-0.2-Design-Q4_K_S.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q4_K_S.gguf) → `models\image\Ming-Image-0.2-Design-Q4_K_S.gguf` | 4.7 GB | tel quel, au chemin indiqué après la flèche |
| Ming-Image 0.2 Design Q4_K_M | facultatif | [Ming-Image-0.2-Design-Q4_K_M.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q4_K_M.gguf) → `models\image\Ming-Image-0.2-Design-Q4_K_M.gguf` | 5.0 GB | tel quel, au chemin indiqué après la flèche |
| Ming-Image 0.2 Design Q5_K_S | facultatif | [Ming-Image-0.2-Design-Q5_K_S.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q5_K_S.gguf) → `models\image\Ming-Image-0.2-Design-Q5_K_S.gguf` | 5.2 GB | tel quel, au chemin indiqué après la flèche |
| Ming-Image 0.2 Design Q5_K_M | facultatif | [Ming-Image-0.2-Design-Q5_K_M.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q5_K_M.gguf) → `models\image\Ming-Image-0.2-Design-Q5_K_M.gguf` | 5.5 GB | tel quel, au chemin indiqué après la flèche |
| Ming-Image 0.2 Design Q6_K | facultatif | [Ming-Image-0.2-Design-Q6_K.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q6_K.gguf) → `models\image\Ming-Image-0.2-Design-Q6_K.gguf` | 5.9 GB | tel quel, au chemin indiqué après la flèche |
| Ming-Image 0.2 Design Q8_0 | facultatif | [Ming-Image-0.2-Design-Q8_0.gguf](https://huggingface.co/realrebelai/Ming-Image-Design-0.2_GGUFs/resolve/0bebfbe31aa6683193b41a30cdf0363c93782443/Ming-Image-0.2-Design-Q8_0.gguf) → `models\image\Ming-Image-0.2-Design-Q8_0.gguf` | 7.2 GB | tel quel, au chemin indiqué après la flèche |
| Text encoder Ling Mini 2.0 Q4_K_M | facultatif | [Ming-Image-0.2-Ling-Mini-2.0-Q4_K_M.gguf](https://huggingface.co/Abiray/Ming-Image-0.2-Design-GGUF/resolve/1d11349dc0facfce7682dccd470158448de72afd/text_encoders/Ming-Image-0.2-Ling-Mini-2.0-Q4_K_M.gguf) → `models\image\Ming-Image-0.2-Ling-Mini-2.0-Q4_K_M.gguf` | 12.0 GB | tel quel, au chemin indiqué après la flèche |
| Picture decoder (VAE) Ming-Image VAE | facultatif | [ming_image_vae_bf16.safetensors](https://huggingface.co/Comfy-Org/Ming-Image/resolve/6d403d8d73dcad7de33d60c856ceeb1e6a90e591/vae/ming_image_vae_bf16.safetensors) → `models\image\ming_image_vae_bf16.safetensors` | 254 MB | tel quel, au chemin indiqué après la flèche |
| Tokenizer Ling Mini 2.0 Tokenizer | facultatif | [tokenizer.json](https://huggingface.co/inclusionAI/Ming-Image-0.1-Design/resolve/c57c49689d12ef7d4e24a170014f1dc43d3ce258/mllm/tokenizer.json) → `models\aux\ling-mini-2.0-tokenizer.json` | 12 MB | tel quel, au chemin indiqué après la flèche |
| Fibo 2.0 Edit Turbo Q4_K_S | facultatif | [fibo2_edit_turbo-Q4_K_S.gguf](https://huggingface.co/Abiray/Fibo-2.0-edit-turbo-GGUF/resolve/623b8e5ae4bac9627c216c713c56b38cd0144974/fibo2_edit_turbo-Q4_K_S.gguf) → `models\image\fibo2_edit_turbo-Q4_K_S.gguf` | 4.8 GB | tel quel, au chemin indiqué après la flèche |
| Fibo 2.0 Edit Turbo Q4_K_M | facultatif | [fibo2_edit_turbo-Q4_K_M.gguf](https://huggingface.co/Abiray/Fibo-2.0-edit-turbo-GGUF/resolve/623b8e5ae4bac9627c216c713c56b38cd0144974/fibo2_edit_turbo-Q4_K_M.gguf) → `models\image\fibo2_edit_turbo-Q4_K_M.gguf` | 5.3 GB | tel quel, au chemin indiqué après la flèche |
| Fibo 2.0 Edit Turbo Q5_K_M | facultatif | [fibo2_edit_turbo-Q5_K_M.gguf](https://huggingface.co/Abiray/Fibo-2.0-edit-turbo-GGUF/resolve/623b8e5ae4bac9627c216c713c56b38cd0144974/fibo2_edit_turbo-Q5_K_M.gguf) → `models\image\fibo2_edit_turbo-Q5_K_M.gguf` | 6.1 GB | tel quel, au chemin indiqué après la flèche |
| Fibo 2.0 Edit Turbo Q6_K | facultatif | [fibo2_edit_turbo-Q6_K.gguf](https://huggingface.co/Abiray/Fibo-2.0-edit-turbo-GGUF/resolve/623b8e5ae4bac9627c216c713c56b38cd0144974/fibo2_edit_turbo-Q6_K.gguf) → `models\image\fibo2_edit_turbo-Q6_K.gguf` | 6.8 GB | tel quel, au chemin indiqué après la flèche |
| Fibo 2.0 Edit Turbo Q8_0 | facultatif | [fibo2_edit_turbo-Q8_0.gguf](https://huggingface.co/Abiray/Fibo-2.0-edit-turbo-GGUF/resolve/623b8e5ae4bac9627c216c713c56b38cd0144974/fibo2_edit_turbo-Q8_0.gguf) → `models\image\fibo2_edit_turbo-Q8_0.gguf` | 8.8 GB | tel quel, au chemin indiqué après la flèche |
| Iris 3B Q4_K_S | facultatif | [Iris-3B-Q4_K_S.gguf](https://huggingface.co/realrebelai/iris-3b_GGUFs/resolve/40671ed5cdd77b75da7c284301a632596d0ea701/Iris-3B-Q4_K_S.gguf) → `models\image\Iris-3B-Q4_K_S.gguf` | 1.7 GB | tel quel, au chemin indiqué après la flèche |
| Iris 3B Q5_K_S | facultatif | [Iris-3B-Q5_K_S.gguf](https://huggingface.co/realrebelai/iris-3b_GGUFs/resolve/40671ed5cdd77b75da7c284301a632596d0ea701/Iris-3B-Q5_K_S.gguf) → `models\image\Iris-3B-Q5_K_S.gguf` | 2.1 GB | tel quel, au chemin indiqué après la flèche |
| Iris 3B Q6_K | facultatif | [Iris-3B-Q6_K.gguf](https://huggingface.co/realrebelai/iris-3b_GGUFs/resolve/40671ed5cdd77b75da7c284301a632596d0ea701/Iris-3B-Q6_K.gguf) → `models\image\Iris-3B-Q6_K.gguf` | 2.5 GB | tel quel, au chemin indiqué après la flèche |
| Sakura Iris 3B Uncensored Q4_K_M | facultatif | [Sakura-Iris-3B-Q4_K_M-3.14GiB.gguf](https://huggingface.co/webmp3/Sakura-Iris-3B-Uncensored-GGUF/resolve/eab8cb6f5021ba8948cfe9d18a8578c98f061879/Sakura-Iris-3B-Q4_K_M-3.14GiB.gguf) → `models\image\Sakura-Iris-3B-Q4_K_M-3.14GiB.gguf` | 3.4 GB | tel quel, au chemin indiqué après la flèche |
| Sakura Iris 3B Uncensored Q5_K_M | facultatif | [Sakura-Iris-3B-Q5_K_M-3.40GiB.gguf](https://huggingface.co/webmp3/Sakura-Iris-3B-Uncensored-GGUF/resolve/eab8cb6f5021ba8948cfe9d18a8578c98f061879/Sakura-Iris-3B-Q5_K_M-3.40GiB.gguf) → `models\image\Sakura-Iris-3B-Q5_K_M-3.40GiB.gguf` | 3.6 GB | tel quel, au chemin indiqué après la flèche |
| Sakura Iris 3B Uncensored Q6_K | facultatif | [Sakura-Iris-3B-Q6_K-3.66GiB.gguf](https://huggingface.co/webmp3/Sakura-Iris-3B-Uncensored-GGUF/resolve/eab8cb6f5021ba8948cfe9d18a8578c98f061879/Sakura-Iris-3B-Q6_K-3.66GiB.gguf) → `models\image\Sakura-Iris-3B-Q6_K-3.66GiB.gguf` | 3.9 GB | tel quel, au chemin indiqué après la flèche |
| Sakura Iris 3B Uncensored Q8_0 | facultatif | [Sakura-Iris-3B-Q8_0-4.15GiB.gguf](https://huggingface.co/webmp3/Sakura-Iris-3B-Uncensored-GGUF/resolve/eab8cb6f5021ba8948cfe9d18a8578c98f061879/Sakura-Iris-3B-Q8_0-4.15GiB.gguf) → `models\image\Sakura-Iris-3B-Q8_0-4.15GiB.gguf` | 4.5 GB | tel quel, au chemin indiqué après la flèche |
| Nucleus-Image Q5_1 | facultatif | [Nucleus-Image-Q5_1.gguf](https://huggingface.co/stduhpf/Nucleus-Image-sdcpp/resolve/932ebda8391a1a6829407c34bd9637ea018e12f3/Nucleus-Image-Q5_1.gguf) → `models\image\Nucleus-Image-Q5_1.gguf` | 12.7 GB | tel quel, au chemin indiqué après la flèche |
| Nucleus-Image Q8_0 | facultatif | [Nucleus-Image-Q8_0.gguf](https://huggingface.co/stduhpf/Nucleus-Image-sdcpp/resolve/932ebda8391a1a6829407c34bd9637ea018e12f3/Nucleus-Image-Q8_0.gguf) → `models\image\Nucleus-Image-Q8_0.gguf` | 18.0 GB | tel quel, au chemin indiqué après la flèche |
| Picture decoder (VAE) Qwen-Image VAE | facultatif | [qwen_image_vae.safetensors](https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/1f12b17be14c89b026c51a91d67c32f84bb047bc/split_files/vae/qwen_image_vae.safetensors) → `models\image\qwen_image_vae.safetensors` | 254 MB | tel quel, au chemin indiqué après la flèche |
| Picture engine, CUDA 13 | facultatif | [sd-ffc9d39-win-cuda13-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-ffc9d39/sd-ffc9d39-win-cuda13-x64.zip) | 154 MB | décompresser les fichiers, sans sous-dossiers, dans `models\engine\sd-cuda13\` |
| CUDA 13 runtime | facultatif | [nvidia_cublas-13.8.0.4-py3-none-win_amd64.whl](https://files.pythonhosted.org/packages/a3/df/f1246959833e2c437db8be3e5b477f66b87f8817821ed40de6c7561c9a36/nvidia_cublas-13.8.0.4-py3-none-win_amd64.whl) | 423 MB | prendre tous les .dll de l'archive et les mettre dans `models\cuda13-runtime\` |
| Picture engine, CUDA 12 | facultatif | [sd-ffc9d39-win-cuda12-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-ffc9d39/sd-ffc9d39-win-cuda12-x64.zip) | 213 MB | décompresser les fichiers, sans sous-dossiers, dans `models\engine\sd-cuda12\` |
| CUDA 12 runtime | facultatif | [nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl](https://files.pythonhosted.org/packages/20/e2/fc9a0e985249d873150276d5afb02e39a66817fedbf1a385724393e505ed/nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl) | 553 MB | prendre tous les .dll de l'archive et les mettre dans `models\cuda12-runtime\` |
| Picture engine, Vulkan | facultatif | [sd-ffc9d39-win-vulkan-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-ffc9d39/sd-ffc9d39-win-vulkan-x64.zip) | 33 MB | décompresser les fichiers, sans sous-dossiers, dans `models\engine\sd-vulkan\` |
| Picture engine, CPU | facultatif | [sd-ffc9d39-win-cpu-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-ffc9d39/sd-ffc9d39-win-cpu-x64.zip) | 20 MB | décompresser les fichiers, sans sous-dossiers, dans `models\engine\sd-cpu\` |
<!-- downloads:end -->

## Fonctionnement

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — le service, le contrat des moteurs et leurs adaptateurs, l’interface.
- [docs/DECISIONS.md](docs/DECISIONS.md) — les choix techniques et leurs raisons.
- [docs/SOURCES.md](docs/SOURCES.md) — la provenance de chaque fragment de code repris.
- [AGENTS.md](AGENTS.md) — les règles de développement.

Avant qu’une mise à jour ne modifie l’index de la bibliothèque, Art Studio en garde une copie dans le même
dossier sous le nom `library.db.schema-N.bak` et ne la supprime jamais. Pour revenir en arrière, fermez
Art Studio, installez la version précédente, supprimez `library.db`, `library.db-wal` et `library.db-shm`,
puis renommez la copie en `library.db`. La mise à jour ne touche ni aux images ni à leurs fiches.

## Autres projets de [@timoncool](https://github.com/timoncool)

| Projet | Description |
|---|---|
| [YuE2 Studio](https://github.com/timoncool/YuE2-Studio) | Chansons complètes avec partition modifiable, sur votre propre carte graphique |
| [Speech Studio](https://github.com/timoncool/speech-studio) | Synthèse vocale et transcription hors ligne avec des voix clonées |
| [Dub Studio](https://github.com/timoncool/dub-studio) | Doublage d’une vidéo dans une autre langue avec les voix des personnes qui y parlent |
| [ACE-Step Studio](https://github.com/timoncool/ACE-Step-Studio) | Studio de musique par IA : chansons, voix, reprises et vidéos |
| [MiniMax Music3 Studio](https://github.com/timoncool/MiniMax-Music3-Studio) | Morceaux complets avec MiniMax Music 3 |
| [VideoSOS](https://github.com/timoncool/videosos) | Production vidéo par IA |
| [civitai-mcp-ultimate](https://github.com/timoncool/civitai-mcp-ultimate) | L’API de Civitai sous forme de serveur MCP |

## Auteur

- **Nerual Dreming** — [Telegram](https://t.me/nerual_dreming) | [neuro-cartel.com](https://neuro-cartel.com) | [ArtGeneration.me](https://artgeneration.me)

## Remerciements

- [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) de leejet, le moteur utilisé via notre fork.
- Les auteurs des modèles : Black Forest Labs (FLUX.3 Image Klein), Qwen (Qwen-Image 2.1), Krea (Krea 2),
  Ideogram (Ideogram 4.0), Bria (Fibo 2.0) et MiniMax (H3-Image).
- [ONNX Runtime](https://github.com/microsoft/onnxruntime), [Tauri](https://tauri.app), [React](https://react.dev),
  [cosmic-text](https://github.com/pop-os/cosmic-text) et la police [Onest](https://fonts.google.com/specimen/Onest).
- [Civitai](https://civitai.com) et [Hugging Face](https://huggingface.co) pour leurs catalogues de modèles.
- Chaque fragment de code repris est documenté avec son commit dans [docs/SOURCES.md](docs/SOURCES.md).

## Soutenir mon travail

<!-- donate:start -->
<p>
<a href="https://app.lava.top/timoncool"><img src=".github/donate/fr-lava-button-870df423.svg" alt="Depuis tout pays, y compris la Chine. Don ponctuel · Soutien mensuel. Visa · Mastercard · Apple Pay · PayPal · JCB · Diners Club · Discover · PIX · SEPA · iDEAL / Wero · Bancontact · MB WAY · Mir · SBP" width="450"></a>&nbsp;&nbsp;<a href="https://boosty.to/neuro_art"><img src=".github/donate/fr-boosty-button-5053de79.svg" alt="Depuis la Russie, la Biélorussie ou la CEI. Abonnement mensuel. Visa / Mastercard depuis n'importe quel pays (USD, EUR) · cartes russes (Mir) · SBP · SberPay" width="370"></a>
</p>
<p>
<a href="DONATE.fr.md"><b>Toutes les façons de soutenir, avec le mode d’emploi</b></a> · <a href="https://timoncool.github.io/YuE2-Studio/donate.html">sur le site</a>
</p>
<!-- donate:end -->

## Licence

[MIT](LICENSE). Les modèles sont soumis à leurs propres licences, affichées dans l’application avant chaque téléchargement.
