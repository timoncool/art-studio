//! Checks (default) or rewrites (`--write`) the download tables of README.md and its five translations against what
//! the app downloads on Windows: `art_server::windows_downloads`, which reads manifest() of setup.rs. A table sits between `<!-- downloads:start -->` and `<!-- downloads:end -->`.
//!
//!     cargo run -p art-server --example readme-downloads [-- --write]

#[cfg(not(windows))]
fn main() {
    eprintln!("[ERROR] the README tables are of the Windows downloads: run this on Windows");
    std::process::exit(1);
}

#[cfg(windows)]
fn main() {
    use art_server::{windows_downloads, Extract, Requirement};
    use std::collections::BTreeSet;
    use std::path::Path;

    const START: &str = "<!-- downloads:start -->";
    const END: &str = "<!-- downloads:end -->";
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let write = std::env::args().any(|a| a == "--write");
    let downloads = windows_downloads();
    let mut failed = false;

    for (lang, file) in FILES {
        let path = root.join(file);
        let raw = match std::fs::read_to_string(&path) {
            Ok(raw) => raw,
            Err(e) => {
                eprintln!("[ERROR] {file}: cannot read {}: {e}", path.display());
                failed = true;
                continue;
            }
        };
        let crlf = raw.contains("\r\n");
        let text = raw.replace("\r\n", "\n");
        let Some((a, b)) = text.find(START).and_then(|a| text[a..].find(END).map(|b| (a, a + b))) else {
            eprintln!("[ERROR] {file}: no {START} ... {END} block");
            failed = true;
            continue;
        };
        let a = a + START.len();
        let t = text_of(lang);
        let mut rows = vec![format!("| {} |", t.head.join(" | ")), format!("|{}|", vec!["---"; t.head.len()].join("|"))];
        for d in &downloads {
            let Some(name) = name_of(d.id) else {
                eprintln!("[ERROR] component \"{}\" has no name in scripts/readme-downloads.rs", d.id);
                std::process::exit(1);
            };
            let links: Vec<String> = d
                .files
                .iter()
                .map(|f| {
                    let file_name = f.url.rsplit('/').next().unwrap_or(f.url);
                    match f.extract {
                        Extract::None => format!("[{file_name}]({}) → `{}`", f.url, f.dest_rel.replace('/', "\\")),
                        _ => format!("[{file_name}]({})", f.url),
                    }
                })
                .collect();
            let mut places: Vec<String> = Vec::new();
            for f in d.files {
                let folder = f.dest_rel.rfind('/').map_or(String::new(), |i| f.dest_rel[..=i].replace('/', "\\"));
                let place = match f.extract {
                    Extract::None => t.none.to_string(),
                    Extract::Flat => format!("{} `{folder}`", t.flat),
                    Extract::Pick => format!("{} `{folder}`", t.pick),
                    Extract::Tree => format!("{} `{folder}`", t.tree),
                    Extract::Libs => format!("{} `{folder}`", t.libs),
                };
                if !places.contains(&place) {
                    places.push(place);
                }
            }
            let need = match d.requirement {
                Requirement::Required => t.need[0],
                Requirement::Recommended => t.need[1],
                Requirement::Optional => t.need[2],
            };
            let size: u64 = d.files.iter().map(|f| f.size).sum();
            rows.push(format!("| {name} | {need} | {} | {} | {} |", links.join("<br>"), human(size), places.join("<br>")));
        }
        let fresh = format!("\n{}\n", rows.join("\n"));
        if write {
            let out = format!("{}{fresh}{}", &text[..a], &text[b..]);
            match std::fs::write(&path, if crlf { out.replace('\n', "\r\n") } else { out }) {
                Ok(()) => println!("[OK] {file}: table written"),
                Err(e) => {
                    eprintln!("[ERROR] {file}: cannot write {}: {e}", path.display());
                    failed = true;
                }
            }
            continue;
        }
        let have = &text[a..b];
        if have != fresh {
            let urls = |s: &str| -> BTreeSet<String> {
                s.split("](").skip(1).filter_map(|p| p.split(')').next()).filter(|u| u.starts_with("http")).map(String::from).collect()
            };
            let (present, wanted) = (urls(have), urls(&fresh));
            eprintln!("[ERROR] {file}: the table differs from what the app downloads; run with --write");
            for u in wanted.difference(&present) {
                eprintln!("  missing in README: {u}");
            }
            for u in present.difference(&wanted) {
                eprintln!("  not downloaded: {u}");
            }
            failed = true;
        } else {
            println!("[OK] {file}: {} components match", downloads.len());
        }
    }
    std::process::exit(i32::from(failed));
}

#[cfg(windows)]
const FILES: [(&str, &str); 6] = [
    ("en", "README.md"),
    ("ru", "README.ru.md"),
    ("zh", "README.zh.md"),
    ("es", "README.es.md"),
    ("fr", "README.fr.md"),
    ("pt", "README.pt.md"),
];

#[cfg(windows)]
struct Text {
    head: [&'static str; 5],
    /// required, recommended, optional
    need: [&'static str; 3],
    none: &'static str,
    flat: &'static str,
    tree: &'static str,
    pick: &'static str,
    libs: &'static str,
}

#[cfg(windows)]
fn text_of(lang: &str) -> Text {
    match lang {
        "ru" => Text {
            head: ["Компонент", "Нужен", "Файлы (прямые ссылки)", "Размер", "Куда положить"],
            need: ["обязателен", "рекомендуется", "по желанию"],
            none: "как есть, по пути после стрелки",
            flat: "распаковать файлы без подпапок в",
            tree: "распаковать с деревом папок в",
            pick: "взять ffmpeg.exe и ffprobe.exe из архива в",
            libs: "взять все .dll из архива в",
        },
        "zh" => Text {
            head: ["组件", "必要性", "文件（直接链接）", "大小", "存放位置"],
            need: ["必需", "推荐", "可选"],
            none: "原样放入，路径见箭头后",
            flat: "解压文件（不含子文件夹）到",
            tree: "保留文件夹结构解压到",
            pick: "从压缩包中取出 ffmpeg.exe 和 ffprobe.exe 放入",
            libs: "取出压缩包中所有 .dll 放入",
        },
        "es" => Text {
            head: ["Componente", "Necesidad", "Archivos (enlaces directos)", "Tamaño", "Dónde ponerlo"],
            need: ["obligatorio", "recomendado", "opcional"],
            none: "tal cual, en la ruta tras la flecha",
            flat: "descomprimir los archivos, sin subcarpetas, en",
            tree: "descomprimir con su árbol de carpetas en",
            pick: "tomar ffmpeg.exe y ffprobe.exe del archivo y ponerlos en",
            libs: "tomar todos los .dll del archivo y ponerlos en",
        },
        "fr" => Text {
            head: ["Composant", "Besoin", "Fichiers (liens directs)", "Taille", "Où le placer"],
            need: ["obligatoire", "recommandé", "facultatif"],
            none: "tel quel, au chemin indiqué après la flèche",
            flat: "décompresser les fichiers, sans sous-dossiers, dans",
            tree: "décompresser avec son arborescence dans",
            pick: "prendre ffmpeg.exe et ffprobe.exe de l'archive et les mettre dans",
            libs: "prendre tous les .dll de l'archive et les mettre dans",
        },
        "pt" => Text {
            head: ["Componente", "Necessidade", "Arquivos (links diretos)", "Tamanho", "Onde colocar"],
            need: ["obrigatório", "recomendado", "opcional"],
            none: "como está, no caminho após a seta",
            flat: "descompactar os arquivos, sem subpastas, em",
            tree: "descompactar com a árvore de pastas em",
            pick: "pegar ffmpeg.exe e ffprobe.exe do arquivo e colocar em",
            libs: "pegar todos os .dll do arquivo e colocar em",
        },
        _ => Text {
            head: ["Component", "Need", "Files (direct links)", "Size", "Put it in"],
            need: ["required", "recommended", "optional"],
            none: "as is, to the path after the arrow",
            flat: "unzip the files, without subfolders, into",
            tree: "unzip with its folder tree into",
            pick: "take ffmpeg.exe and ffprobe.exe from the archive into",
            libs: "take every .dll of the archive into",
        },
    }
}

#[cfg(windows)]
fn name_of(id: &str) -> Option<&'static str> {
    NAMES.iter().find(|(known, _)| *known == id).map(|(_, name)| *name)
}

/// Display names of the Download components of manifest(); the manifest has none yet.
#[cfg(windows)]
const NAMES: [(&str, &str); 0] = [];

#[cfg(windows)]
fn human(bytes: u64) -> String {
    let b = bytes as f64;
    if b >= 1e9 {
        format!("{:.1} GB", b / 1e9)
    } else if b >= 1e6 {
        format!("{} MB", (b / 1e6).round())
    } else {
        format!("{} KB", (b / 1e3).round().max(1.0))
    }
}
