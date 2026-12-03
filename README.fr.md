<div align="center">

<img src="frontend/public/favicon.png" alt="" width="96" height="96" />

# Art Studio

[English](README.md) · [Русский](README.ru.md) · [简体中文](README.zh.md) · [Español](README.es.md) · **Français** · [Português](README.pt.md)

**Créez et retouchez des images avec des modèles d’IA ouverts, sur votre propre ordinateur : FLUX.3 Image Klein, Qwen-Image 2.1, Krea 2 Turbo, Ideogram 4.0, Fibo 2.0 et MiniMax H3-Image réunis dans une application native. Sans Python, sans cloud, sans abonnement.**

[![Licence](https://img.shields.io/github/license/timoncool/art-studio?style=flat-square)](LICENSE)
[![Étoiles](https://img.shields.io/github/stars/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/stargazers)
[![Dernier commit](https://img.shields.io/github/last-commit/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/commits/main)
[![CI](https://img.shields.io/github/actions/workflow/status/timoncool/art-studio/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/timoncool/art-studio/actions/workflows/ci.yml)
[![État du projet](https://img.shields.io/badge/status-work_in_progress-f59e0b?style=flat-square)](#état-du-projet)

![Art Studio — création d’une image](docs/screenshots/wip-create.jpg)

</div>

> **En cours de développement.** Art Studio n’est pas terminé : le développement se fait au grand jour,
> aucune version n’est encore sortie et le code change tous les jours. Ne l’utilisez pas pour vos projets
> avant la première version. Les captures montrent la version de développement, dont l’interface est en russe.
> Les captures de la première version publique seront disponibles à sa sortie.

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

**Fonctionne aujourd’hui dans la version de développement** (vérifié dans l’interface) :

- **Premier démarrage** — l’application détecte la carte graphique, recommande un ensemble de modèles adapté et
  télécharge les fichiers manquants, avec reprise et vérification des sommes de contrôle, jusqu’à la première image.
- **Création** — saisissez une description, choisissez un modèle et des dimensions, puis retrouvez les résultats
  dans un fil. FLUX.3 Image Klein et Krea 2 Turbo ont été vérifiés sur une RTX 4090.
- **Grilles de comparaison** — comparez les descriptions, les modèles, les intensités des LoRA, les graines
  aléatoires et les dimensions sur trois axes au maximum, puis enregistrez la grille sous forme d’image.
- **Modèles** — six ensembles de modèles avec leurs besoins en mémoire graphique, installation en un clic,
  catalogue Civitai et Hugging Face avec fiches et exemples, et prise en charge des LoRA.
- **Moteur** — versions de stable-diffusion.cpp pour CUDA 12 et Vulkan, mises à jour à partir d’un catalogue
  signé, sans nouvelle version de l’application.
- **MCP** — chaque route du service est accessible à l’agent sous forme d’outil.
- **Six langues d’interface** — anglais, russe, chinois, espagnol, français et portugais.

**En préparation**, par étapes : retouche directe de l’image ouverte (calques, sélection par clic ou par mot,
remplissage et suppression, extension du cadre, texte, couleurs), agrandissement et amélioration des détails,
contrôle par la pose, la profondeur et les lignes, bibliothèque avec recherche sémantique, modèles cloud en
option, chaînes de traitement et lots, entraînement de LoRA sur votre propre carte, extensions et API ouverte,
versions pour Linux et macOS.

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
