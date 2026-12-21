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
[![État du projet](https://img.shields.io/badge/status-1.0.0-3b82f6?style=flat-square)](#état-du-projet)

**[Site web](https://timoncool.github.io/art-studio/fr.html)** · **[Télécharger](https://github.com/timoncool/art-studio/releases/latest)**

![Art Studio — création d’une image](docs/screenshots/fr-01-create.webp)

</div>

> **[Art Studio 1.0.0](CHANGELOG.md)** Téléchargez les paquets pour Windows, Linux et macOS sur la page [Releases](https://github.com/timoncool/art-studio/releases/latest). Le moteur et le catalogue de modèles se mettent à jour indépendamment de l’application.

**Mac (Apple Silicon, macOS 13+).** Ouvrez le DMG, glissez Art Studio dans Applications et lancez-le depuis ce dossier. Pour créer des images en local, téléchargez les fichiers proposés dans le studio. Aucune installation séparée de Metal n’est nécessaire.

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

> **WIP (Work in Progress) / Beta**
>
> Le projet est encore en chantier. Il reste beaucoup de choses à faire et beaucoup d’autres sont encore à des endroits bizarres ou peu pratiques. Laissez un peu de temps au projet, ça va être super. Il faut du temps pour rendre une application aussi vaste et complexe facile à utiliser.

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

Demandez à l’assistant de chercher des LoRA de pixel art sur Civitai et Hugging Face, de comparer le nombre de téléchargements et de montrer des exemples. Avant le téléchargement, vérifiez le modèle de base de la LoRA.

**API HTTP locale.** Les autres applications peuvent utiliser le studio sans assistant IA. Vérifiez que `GET /health` renvoie `app: "art-studio"` et `status: "ok"`, puis appelez `GET /models`. Le document `http://127.0.0.1:8798/api/openapi.json` décrit les chemins, les méthodes, les paramètres et les schémas des corps de requête. Pour créer ou modifier une image, consultez les schémas des arguments via MCP `tools/list` et vérifiez les paramètres avec `image_plan` avant de lancer la génération.

## État du projet

**Dans Art Studio 1.0.0**

- **Premier démarrage** — détecte la carte graphique, recommande un ensemble de modèles adapté et télécharge les fichiers manquants avec reprise et vérification SHA-256.
- **Création** — prompt, modèle et dimensions, aperçu en direct à chaque étape, variations, préréglages, styles, piles de LoRA et images de référence ; FLUX.3 Image Klein, Qwen-Image 2.1 Turbo, MiniMax H3-Image et Krea 2 Turbo vérifiés sur RTX 4090.
- **Canevas et retouche** — Peignez un masque ou cliquez sur un objet pour le sélectionner. Remplacez-le, affinez les détails ou prolongez le décor. Réglez le nombre de pas, la résolution de travail et la marge. Acceptez le résultat comme calque ou retrouvez le masque sans relancer la génération.
- **Bibliothèque** — Les variantes d’une même consigne forment une pile. Recherchez par mots, couleurs ou marqueurs, comparez deux images au curseur ou rechargez une recette sur le canevas. Exportez une période ou un dossier au format d’origine, en PNG, WebP ou JPEG. Les originaux sont enregistrés sans perte en HTJ2K (`.jph`).
- **Grilles de comparaison** — comparez prompts, modèles, intensités LoRA, graines et dimensions sur jusqu’à trois axes et enregistrez la grille en image.
- **Modèles et catalogues** — Consultez la date de publication, la taille et la mémoire estimée avant de choisir une variante. Explorez la sélection ou recherchez sur Civitai, Hugging Face, CivArchive, ModelScope et OpenModelDB.
- **Moteur et mises à jour indépendantes** — Les moteurs CUDA, Vulkan, Metal et CPU et le catalogue se mettent à jour séparément de l’application. Choisissez le périphérique et la durée de maintien du modèle en mémoire dans les réglages.
- **Génération en ligne facultative** — Utilisez OpenRouter pour la création, la retouche ou les deux. Les paramètres dépendent du modèle. Lors d’une retouche locale, les pixels hors du masque et de son contour progressif restent intacts.
- **Sons de génération** · **Paramètres → Langue et apparence → Sons de notification** — Orbit joue un son différent à l’envoi, à la fin de la génération et en cas d’erreur. Les sons sont activés par défaut. Réglez le volume, choisissez un fichier pour chaque événement ou désactivez les sons.
- **En développement** — Entraînement, Scénarios, Extensions et Animations sont des pages de présentation.
- **Six langues d’interface** — anglais, russe, chinois, espagnol, français et portugais.

## Captures d’écran

Bibliothèque : chaque image avec sa recette, recherche par couleur et prompt:

![Bibliothèque : chaque image avec sa recette, recherche par couleur et prompt](docs/screenshots/fr-04-library.webp)

Canevas : calques, masques, retouche de zone et agrandissement:

![Canevas : calques, masques, retouche de zone et agrandissement](docs/screenshots/fr-05-canvas.webp)

**[Bibliothèque intelligente](https://timoncool.github.io/art-studio/fr.html#library)** — Activez les tags automatiques pour retrouver une image par sujet. Filtrez par couleur, ouvrez une pile de variantes et comparez deux images avec le curseur.

**[Modèles et LoRA de la communauté](https://timoncool.github.io/art-studio/fr.html#community)** — Recherchez sur Civitai et Hugging Face dans le studio. Comparez les exemples, vérifiez le modèle de base et ajoutez une LoRA à votre génération.

![Modèles et LoRA de la communauté](docs/screenshots/fr-community.jpg)

[Toutes les captures d’écran](https://timoncool.github.io/art-studio/fr.html#screenshots) · [Voir l’image prendre forme (GIF)](https://timoncool.github.io/art-studio/screenshots/progress.gif)

## Vitesse et mémoire (RTX 4090, 1024×1024)

Deux images de 1024×1024 à la suite pour chaque modèle, avec la même description sur RTX 4090 (24 Go), Windows 11 et CUDA 13. La première durée inclut le chargement du modèle. Les deux incluent la préparation, la génération et le décodage, hors attente et exportation. La VRAM est mesurée sur toute la carte.

| Modèle | Poids | Étapes | Première image | Seconde image | Pic de VRAM |
|---|---|---:|---:|---:|---:|
| Qwen-Image 2.1 Turbo | Q8_0 | 8 | 12,3 s | 4,6 s | 20,8 GiB |
| FLUX.3 Image Klein | Q8_0 | 16 | 9,9 s | 5,0 s | 12,5 GiB |
| Krea 2 Turbo | Q8_0 | 8 | 13,3 s | 5,9 s | 20,2 GiB |
| Ideogram 4.0 | Q4_0 | 20 | 28,0 s | 22,4 s | 20,4 GiB |
| Ideogram 4.6 dev | Q4_K_M | 12 | 13,2 s | 7,6 s | 13,4 GiB |
| P-H3-Image | Q6_K | 8 | 15,3 s | 4,0 s | 20,7 GiB |
| MiniMax H3-Image | Q6_K | 6 | 20,7 s | 3,1 s | 20,7 GiB |
| Fibo 2.0 Edit Turbo | Q4_K_M | 4 | 6,4 s | 3,4 s | 12,4 GiB |
| Krea 2 Raw | Q8_0 | 52 | 79,1 s | 77,3 s | 18,2 GiB |

Comparaison antérieure avec des poids différents, distincte des mesures ci-dessus. Moteurs sur la même machine (`FLUX.3 Image Klein Q4_K_M`, `1024×1024`, 16 étapes) :

| Moteur | 1024×1024 (warm / cold) | Pic VRAM | Notes |
|---|---:|---:|---|
| CUDA 13 | 6.1 s / 8.3 s | 9.0 Go | Par défaut sur RTX 20/30/40/50 (CUDA MMA + implicit GEMM) |
| CUDA 12 | 7.2 s / 10.2 s | 9.7 Go | Maxwell/Pascal/Volta ou pilotes 525–579 |
| Vulkan | 12.2 s / 22.3 s | 9.2 Go | AMD, Intel et NVIDIA |
| CPU | — / 290.6 s | — | Repli x64 (SSE4.2 à AVX-512) |

## Ensembles de modèles

| Ensemble | Usage | Mémoire graphique |
|---|---|---|
| Qwen-Image 2.1 | Turbo pour les essais rapides, version standard pour davantage d’étapes | 12 / 8 Go |
| FLUX.3 Image Klein | Création légère et retouche avec références | 8 / 4 Go |
| Z-Image Turbo | Photographies en quelques étapes | 8 / 6 Go |
| MOSS Image SFT | Création et retouche sur instruction | 8 / 6 Go |
| Iris 3B | Petit modèle de génération à partir de texte | 4 Go |
| P-H3-Image | Création avec référence et retouche guidée par texte | 16 / 12 Go |
| MiniMax H3-Image | Grand modèle avec encodeur visuel de 32 milliards de paramètres | 24 / 16 Go |
| Ming-Image 0.2 Design | Créations graphiques avec texte ou fond transparent | 16 / 12 Go |
| Ideogram 4.0 | Texte dans l’image | 12 Go |
| Fibo 2.0 | Composition structurée et retouche avec masque dans Edit Turbo | 12 / 8 Go |
| Krea 2 Turbo | Portraits et photographies | 12 Go |
| Nucleus-Image (Sparse MoE) | Génération par mélange parcimonieux d’experts | 16 / 12 Go |
| Ideogram 4.6 dev | Lettrage et mise en page dans la nouvelle version expérimentale | 16 / 12 Go |

La mémoire indiquée est une estimation pour le jeu par défaut. Le second chiffre suppose un transfert partiel des poids vers la RAM. Consultez la version, la taille et la licence dans **Modèles → Modèles de base**. Les poids d’entraînement figurent à part des versions de génération.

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

Tous les modèles, encodeurs et décodeurs que l’application télécharge, avec liens directs, tailles et emplacements : [docs/DOWNLOADS.fr.md](docs/DOWNLOADS.fr.md).

## Fonctionnement

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — le service, le contrat des moteurs et leurs adaptateurs, l’interface.
- [docs/DECISIONS.md](docs/DECISIONS.md) — les choix techniques et leurs raisons.
- [docs/SOURCES.md](docs/SOURCES.md) — la provenance de chaque fragment de code repris.
- [AGENTS.md](AGENTS.md) — les règles de développement.

Avant qu’une mise à jour ne modifie l’index de la bibliothèque, Art Studio en garde une copie dans le même
dossier sous le nom `library.db.schema-N.bak` et ne la supprime jamais. Pour revenir en arrière, fermez
Art Studio, installez la version précédente, supprimez `library.db`, `library.db-wal` et `library.db-shm`,
puis renommez la copie en `library.db`. La mise à jour ne touche ni aux images ni à leurs fiches.

### Originaux et exportation

La bibliothèque conserve un seul original **HTJ2K (.jph) sans perte** par image et peut lire une résolution réduite pour la galerie.
Vous pouvez choisir JPEG XL ou WebP sans perte. WebP facilite l’ouverture dans d’autres applications.
La recette est intégrée à l’image. Exportez en PNG pour la retouche ou en JPEG pour partager sans transparence.
Le réglage ne modifie pas les images existantes. Sélectionnez des images pour télécharger un ZIP ou convertir les originaux.

[Comment nous avons choisi le format](docs/DECISIONS.md#library-originals).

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
<a href="https://app.lava.top/products/b2b5622d-76aa-4f3f-a551-863974877dc5/46fa7e6f-7a34-4c7c-b171-fab47d03eae0?currency=USD"><img src=".github/donate/fr-lava-button-870df423.svg" alt="Depuis tout pays, y compris la Chine. Don ponctuel · Soutien mensuel. Visa · Mastercard · Apple Pay · PayPal · JCB · Diners Club · Discover · PIX · SEPA · iDEAL / Wero · Bancontact · MB WAY · Mir · SBP" width="450"></a>&nbsp;&nbsp;<a href="https://boosty.to/neuro_art"><img src=".github/donate/fr-boosty-button-5053de79.svg" alt="Depuis la Russie, la Biélorussie ou la CEI. Abonnement mensuel. Visa / Mastercard depuis n'importe quel pays (USD, EUR) · cartes russes (Mir) · SBP · SberPay" width="370"></a>
</p>
<p>
<a href="DONATE.fr.md"><b>Toutes les façons de soutenir, avec les instructions</b></a> · <a href="https://timoncool.github.io/art-studio/donate.html">sur le site</a>
</p>
<!-- donate:end -->

## Licence

[MIT](LICENSE). Les modèles sont soumis à leurs propres licences, affichées dans l’application avant chaque téléchargement.

## Exemples pratiques

- Portrait : sélectionnez les yeux au pinceau, choisissez la retouche locale et décrivez la nouvelle couleur des yeux. Ajoutez le résultat sur un calque distinct.

- Affiche : choisissez Ideogram, ouvrez les zones et placez les cadres du titre et de l’illustration.

- Tri : filtrez par score et deux couleurs, ouvrez un résultat et comparez-le. Choisissez les dossiers dans Auto ou Ctrl+P.

### Sans compte

La case des statistiques est cochée au premier démarrage. L’envoi ne commence qu’après confirmation de l’assistant. Un refus enregistré ou une interdiction d’environnement est respecté.

**Exemple de retouche locale.** Sélectionnez une zone avec le pinceau de masque, réglez sa taille et la zone à redessiner, puis choisissez un modèle compatible installé. La gomme MI-GAN est distincte et nécessite son modèle.
