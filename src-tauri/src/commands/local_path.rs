use crate::commands::domain::{
    Command, CATEGORY_FILE, CATEGORY_SCOOT, SCOPE_COMMAND_PREFIX, SOURCE_LOCAL,
};
use crate::settings::domain::LocalPathSettings;
use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::DirEntry;
use std::path::{Path, PathBuf};

/// 全登録フォルダを合わせた件数の上限。設定にはしない。超えたら走査をやめ、設定画面が絞り方を伝える
pub const MAX_ENTRIES: usize = 10000;

#[derive(Default)]
pub struct Scan {
    pub commands: Vec<Command>,
    /// 登録フォルダごとの入口の行。選ぶと `<alias> ` に入る。上限には数えない
    pub scope_entries: Vec<Command>,
    /// 上限に達して走査を途中でやめたか
    pub truncated: bool,
}

/// どのファイルを一覧にするか。空の `extensions` はファイルなし、`*` はすべて
enum Files {
    None,
    All,
    Extensions(HashSet<String>),
}

impl Files {
    fn from_extensions(extensions: &[String]) -> Self {
        if extensions.is_empty() {
            return Files::None;
        }
        if extensions.iter().any(|e| e == "*") {
            return Files::All;
        }
        Files::Extensions(
            extensions
                .iter()
                .map(|e| e.trim_start_matches('.').to_lowercase())
                .collect(),
        )
    }

    fn includes(&self, path: &Path) -> bool {
        match self {
            Files::None => false,
            Files::All => true,
            Files::Extensions(set) => path
                .extension()
                .is_some_and(|e| set.contains(&e.to_string_lossy().to_lowercase())),
        }
    }
}

/// `command` に、それを一覧にした登録フォルダの入口を足す。登録フォルダが重なったときは、
/// 一覧にしたフォルダぶんの入口が集まる
fn tag(command: &mut Command, scope: Option<&str>) {
    if let Some(scope) = scope {
        if !command.scopes.iter().any(|s| s == scope) {
            command.scopes.push(scope.to_string());
        }
    }
}

/// Alias を付けていない登録フォルダの入口の名前。フォルダ名の英数字を小文字にしたもの
fn default_scope(root: &Path) -> Option<String> {
    let name: String = root
        .file_name()
        .unwrap_or(root.as_os_str())
        .to_string_lossy()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect();
    (!name.is_empty()).then_some(name)
}

/// 登録フォルダの下のファイルとフォルダを Command にする
pub async fn load(settings: &LocalPathSettings) -> Result<Scan, crate::error::AppError> {
    let settings = settings.clone();
    tokio::task::spawn_blocking(move || scan(&settings, MAX_ENTRIES))
        .await
        .map_err(|e| crate::error::AppError::System(format!("Failed to scan local paths: {}", e)))
}

/// 全登録フォルダをまとめて幅優先でたどる。`cap` で打ち切ったとき、浅いものから残る
fn scan(settings: &LocalPathSettings, cap: usize) -> Scan {
    let excluded: HashSet<String> = settings
        .exclude_names
        .iter()
        .map(|n| n.to_lowercase())
        .collect();
    let files = Files::from_extensions(&settings.extensions);

    // 登録フォルダごとの入口の名前。Alias の設定がなければフォルダ名から作る
    let mut queue: VecDeque<(PathBuf, usize, Option<String>)> = VecDeque::new();
    let mut scope_entries: Vec<Command> = Vec::new();
    for entry in &settings.entries {
        let root = expand(&entry.path);
        if root.is_dir() {
            let scope = entry.alias.clone().or_else(|| default_scope(&root));
            if let Some(scope) = &scope {
                scope_entries.push(scope_entry(scope, &root));
            }
            queue.push_back((root, 0, scope));
        } else {
            log::warn!("Local path '{}' is not a folder; skipped.", root.display());
        }
    }

    let mut commands: Vec<Command> = Vec::new();
    // パス → commands の位置
    let mut seen: HashMap<String, usize> = HashMap::new();
    while let Some((dir, level, scope)) = queue.pop_front() {
        let entries = match std::fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(e) => {
                log::debug!("Cannot read '{}': {}", dir.display(), e);
                continue;
            }
        };
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            // シンボリックリンクとジャンクションはたどらない(循環や登録外への逸脱を防ぐ)。
            // OneDrive のクラウドファイルも再解析ポイントだが、名前の代理ではないので対象に残る
            let name = entry.file_name().to_string_lossy().to_lowercase();
            // `.git` や `.env` などドット始まりは常に飛ばす(設定にしない)
            if file_type.is_symlink()
                || name.starts_with('.')
                || is_hidden(&entry)
                || excluded.contains(&name)
            {
                continue;
            }
            let path = entry.path();
            let listed = if file_type.is_dir() {
                if level + 1 < settings.depth {
                    queue.push_back((path.clone(), level + 1, scope.clone()));
                }
                settings.include_folders
            } else {
                files.includes(&path)
            };
            if !listed {
                continue;
            }
            // 登録フォルダが重なっても、同じパスは1回だけ出す(上限の数え方もそろう)。
            // どの登録の規則で出ても Command は同じなので、どれか1つが一覧にすれば出る。
            // 検索の入口(Alias)は、一覧にした規則ぶんが集まる
            match seen.entry(key_of(&path)) {
                Entry::Occupied(slot) => tag(&mut commands[*slot.get()], scope.as_deref()),
                Entry::Vacant(slot) => {
                    if commands.len() == cap {
                        return Scan {
                            commands,
                            scope_entries,
                            truncated: true,
                        };
                    }
                    slot.insert(commands.len());
                    let mut command = command_for(&path);
                    tag(&mut command, scope.as_deref());
                    commands.push(command);
                }
            }
        }
    }
    Scan {
        commands,
        scope_entries,
        truncated: false,
    }
}

/// 登録フォルダの入口の行。名前は入口の名前でも探せるよう Alias に持ち、説明にフォルダを出す。
/// 実行はしない(UI が選ばれたら `<alias> ` に入る)ので、`command` は入口の名前を表す印にとどめる
fn scope_entry(alias: &str, root: &Path) -> Command {
    let folder = root
        .file_name()
        .map_or_else(|| root.to_string_lossy(), |n| n.to_string_lossy());
    let mut command = Command::new(
        format!("Search in {}", folder),
        CATEGORY_SCOOT,
        SOURCE_LOCAL,
        format!("{}{}", SCOPE_COMMAND_PREFIX, alias),
        root.to_string_lossy(),
    );
    command.alias = Some(alias.to_string());
    command
}

/// `~` と `%VAR%` を展開し、`/` を Windows の区切りにそろえ、末尾の区切りを落とす
fn expand(path: &str) -> PathBuf {
    Path::new(&crate::os::expand_env_vars(path))
        .components()
        .collect()
}

/// 書き方(`~`・`%VAR%`・区切り・末尾の区切り・大文字小文字)が違っても、同じパスなら同じになるキー
pub fn path_key(path: &str) -> String {
    key_of(&expand(path))
}

/// 重複判定のキー。Windows のパスは大文字小文字を区別しない
fn key_of(path: &Path) -> String {
    let key = path.to_string_lossy();
    if cfg!(windows) {
        key.to_lowercase()
    } else {
        key.into_owned()
    }
}

/// 隠し属性かシステム属性を持つもの
#[cfg(windows)]
fn is_hidden(entry: &DirEntry) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
    const FILE_ATTRIBUTE_SYSTEM: u32 = 0x4;
    // Windows の DirEntry::metadata は列挙時の情報を使うので、追加の I/O はない
    entry
        .metadata()
        .is_ok_and(|m| m.file_attributes() & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM) != 0)
}

// ドット始まりは呼び出し側で飛ばすので、Windows 以外に隠し属性はない
#[cfg(not(windows))]
fn is_hidden(_entry: &DirEntry) -> bool {
    false
}

/// 名前はファイル名(拡張子つき)、説明は親フォルダのパス
fn command_for(path: &Path) -> Command {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let parent = path
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    Command::new(
        name,
        CATEGORY_FILE,
        SOURCE_LOCAL,
        path.to_string_lossy(),
        parent,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::domain::LocalPathEntry;

    /// `entries` を作った一時フォルダ。`/` で終わるものはフォルダ
    fn tree(entries: &[&str]) -> PathBuf {
        let root = std::env::temp_dir().join(format!("scoot-local-{}", nanoid::nanoid!()));
        std::fs::create_dir_all(&root).unwrap();
        for entry in entries {
            let path = root.join(entry);
            if entry.ends_with('/') {
                std::fs::create_dir_all(&path).unwrap();
            } else {
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(&path, "").unwrap();
            }
        }
        root
    }

    fn entry(path: &Path) -> LocalPathEntry {
        LocalPathEntry {
            path: path.to_string_lossy().into_owned(),
            alias: None,
        }
    }

    fn settings(root: &Path) -> LocalPathSettings {
        LocalPathSettings {
            enabled: true,
            entries: vec![entry(root)],
            ..LocalPathSettings::default()
        }
    }

    /// 見つかったものを、登録フォルダからの `/` 区切りの相対パスで(順不同なので並べて)
    fn found(scan: &Scan, root: &Path) -> Vec<String> {
        let mut found: Vec<String> = scan
            .commands
            .iter()
            .map(|c| {
                Path::new(&c.command)
                    .strip_prefix(root)
                    .unwrap()
                    .components()
                    .map(|p| p.as_os_str().to_string_lossy().into_owned())
                    .collect::<Vec<_>>()
                    .join("/")
            })
            .collect();
        found.sort();
        found
    }

    fn found_with(settings: &LocalPathSettings, root: &Path) -> Vec<String> {
        found(&scan(settings, MAX_ENTRIES), root)
    }

    #[test]
    fn an_entry_opens_its_path_and_shows_its_folder() {
        let root = tree(&["docs/Guide.PDF"]);
        let scan = scan(&settings(&root), MAX_ENTRIES);
        let file = scan
            .commands
            .iter()
            .find(|c| c.name == "Guide.PDF")
            .unwrap();
        let folder = root.join("docs");
        assert_eq!(file.command, folder.join("Guide.PDF").to_string_lossy());
        assert_eq!(file.description, folder.to_string_lossy());
        assert_eq!(file.category, CATEGORY_FILE);
        assert_eq!(file.source, SOURCE_LOCAL);
        assert!(scan.commands.iter().any(|c| c.name == "docs"));
    }

    #[test]
    fn depth_counts_levels_below_the_registered_folder() {
        let root = tree(&["a.md", "d1/b.md", "d1/d2/c.md", "d1/d2/d3/e.md"]);
        let mut s = settings(&root);
        s.depth = 1;
        assert_eq!(found_with(&s, &root), ["a.md", "d1"]);
        s.depth = 2;
        assert_eq!(found_with(&s, &root), ["a.md", "d1", "d1/b.md", "d1/d2"]);
        s.depth = 3;
        assert_eq!(
            found_with(&s, &root),
            ["a.md", "d1", "d1/b.md", "d1/d2", "d1/d2/c.md", "d1/d2/d3"]
        );
    }

    #[test]
    fn extensions_pick_files_case_insensitively_and_star_takes_all() {
        let root = tree(&["a.MD", "b.pdf", "c.txt", "README"]);
        let mut s = settings(&root);
        s.include_folders = false;

        s.extensions = vec![];
        assert!(found_with(&s, &root).is_empty());
        s.extensions = vec!["md".to_string(), ".PDF".to_string()];
        assert_eq!(found_with(&s, &root), ["a.MD", "b.pdf"]);
        s.extensions = vec!["*".to_string()];
        assert_eq!(found_with(&s, &root), ["README", "a.MD", "b.pdf", "c.txt"]);
    }

    #[test]
    fn folders_can_be_left_out_while_their_files_stay() {
        let root = tree(&["p/notes.md", "q/"]);
        let mut s = settings(&root);
        assert_eq!(found_with(&s, &root), ["p", "p/notes.md", "q"]);
        s.include_folders = false;
        assert_eq!(found_with(&s, &root), ["p/notes.md"]);
        // ファイルなし・フォルダのみ
        s.include_folders = true;
        s.extensions = vec![];
        assert_eq!(found_with(&s, &root), ["p", "q"]);
    }

    #[test]
    fn excluded_names_skip_the_whole_subtree_whatever_the_case() {
        let root = tree(&[
            "node_modules/pkg/index.js",
            "app/Target/debug/out.exe",
            "app/main.rs",
            "Thumbs.db",
        ]);
        let mut s = settings(&root);
        s.exclude_names.push("thumbs.db".to_string());
        assert_eq!(found_with(&s, &root), ["app", "app/main.rs"]);
    }

    #[test]
    fn dot_prefixed_entries_are_skipped_with_their_subtree() {
        let root = tree(&[
            ".config/app.toml",
            ".env",
            "src/.hidden/x.md",
            "src/main.rs",
        ]);
        assert_eq!(found_with(&settings(&root), &root), ["src", "src/main.rs"]);
    }

    #[test]
    fn overlapping_registered_folders_list_each_path_once() {
        let root = tree(&["x/a.md", "x/b.txt", "x/y/", "c.md"]);
        let mut s = settings(&root);
        s.depth = 2;
        s.extensions = vec!["md".to_string()];
        s.entries.push(entry(&root.join("x")));
        assert_eq!(found_with(&s, &root), ["c.md", "x", "x/a.md", "x/y"]);
        // 両方が出す x/a.md と x/y は上限にも1回だけ数える
        assert!(!scan(&s, 4).truncated);
        assert!(scan(&s, 3).truncated);
    }

    #[test]
    fn the_cap_stops_the_walk_and_says_so() {
        let root = tree(&["a.md", "b.md", "c.md"]);
        let mut s = settings(&root);
        s.include_folders = false;

        let full = scan(&s, 3);
        assert_eq!(full.commands.len(), 3);
        assert!(!full.truncated);

        let cut = scan(&s, 2);
        assert_eq!(cut.commands.len(), 2);
        assert!(cut.truncated);
    }

    #[test]
    fn a_truncated_walk_keeps_the_shallow_entries() {
        // 片方の枝を深く下りて上限を埋めず、どちらの枝も浅いものが先に残ること
        let root = tree(&[
            "a/a1.md",
            "a/d/deep1.md",
            "a/d/deep2.md",
            "b/b1.md",
            "b/d/deep3.md",
            "b/d/deep4.md",
        ]);
        let mut s = settings(&root);
        s.include_folders = false;
        let scan = scan(&s, 2);
        assert!(scan.truncated);
        assert_eq!(found(&scan, &root), ["a/a1.md", "b/b1.md"]);
    }

    #[test]
    fn registered_folders_share_one_cap() {
        let first = tree(&["a.md", "b.md"]);
        let second = tree(&["c.txt", "d/"]);
        let mut s = settings(&second);
        s.entries.insert(0, entry(&first));
        assert_eq!(scan(&s, MAX_ENTRIES).commands.len(), 4);
        assert!(!scan(&s, 4).truncated);
        assert!(scan(&s, 3).truncated);
    }

    #[test]
    fn a_missing_registered_path_is_skipped() {
        let root = tree(&["a.md"]);
        let mut s = settings(&root);
        s.entries.insert(0, entry(&root.join("missing")));
        assert_eq!(found_with(&s, &root), ["a.md"]);
    }

    /// 見つかったものの(登録フォルダからの相対パス, scopes)。順不同なので並べる
    fn tagged(scan: &Scan, root: &Path) -> Vec<(String, Vec<String>)> {
        let mut tagged: Vec<_> = scan
            .commands
            .iter()
            .map(|c| {
                let relative = Path::new(&c.command).strip_prefix(root).unwrap();
                (
                    relative.to_string_lossy().replace('\\', "/"),
                    c.scopes.clone(),
                )
            })
            .collect();
        tagged.sort();
        tagged
    }

    #[test]
    fn an_alias_tags_what_its_folder_lists_and_overlapping_folders_both_tag() {
        let root = tree(&["p/a.md", "q/b.md"]);
        let mut p = entry(&root.join("p"));
        p.alias = Some("pj".to_string());
        let mut q = entry(&root.join("q"));
        q.alias = Some("nt".to_string());
        let mut outer = entry(&root);
        outer.alias = Some("all".to_string());
        let s = LocalPathSettings {
            entries: vec![p, q, outer],
            ..settings(&root)
        };
        let scan = scan(&s, MAX_ENTRIES);
        let tags = tagged(&scan, &root);
        let pick = |name: &str| tags.iter().find(|t| t.0 == name).unwrap().1.clone();
        // 重なった登録の入口は、どちらも付く
        assert_eq!(pick("p/a.md"), ["pj", "all"]);
        assert_eq!(pick("q/b.md"), ["nt", "all"]);
    }

    #[test]
    fn every_folder_gets_an_entry_row_outside_the_cap() {
        let root = tree(&["a.md", "b.md"]);
        let mut with = entry(&root);
        with.alias = Some("pj".to_string());
        let s = LocalPathSettings {
            entries: vec![with, entry(&root.join("missing"))],
            include_folders: false,
            ..settings(&root)
        };
        // 上限ちょうどまで一覧にしても、入口の行は上限を使わない。存在しないフォルダには出ない
        let scan = scan(&s, 2);
        assert!(!scan.truncated);
        assert_eq!(scan.commands.len(), 2);
        assert_eq!(scan.scope_entries.len(), 1);
        let row = &scan.scope_entries[0];
        // UI はこの組で入口の行を見分ける(src/command.ts の isScopeEntry)
        assert_eq!(
            (row.category.as_str(), row.source.as_str()),
            (CATEGORY_SCOOT, SOURCE_LOCAL)
        );
        assert_eq!(row.command, format!("{}pj", SCOPE_COMMAND_PREFIX));
        assert_eq!(row.alias.as_deref(), Some("pj"));
        assert_eq!(row.description, root.to_string_lossy());
        assert!(row.name.starts_with("Search in "));
    }

    #[test]
    fn a_folder_without_an_alias_is_entered_by_its_name() {
        let root = tree(&["My Docs-1/a.md"]);
        let scan = scan(
            &LocalPathSettings {
                entries: vec![entry(&root.join("My Docs-1"))],
                ..settings(&root)
            },
            MAX_ENTRIES,
        );
        assert_eq!(
            tagged(&scan, &root.join("My Docs-1")),
            [("a.md".to_string(), vec!["mydocs1".to_string()])]
        );
        assert_eq!(scan.scope_entries[0].alias.as_deref(), Some("mydocs1"));
        // 名前から英数字が取れない(ドライブのルートなど)なら入口を作らない
        assert_eq!(default_scope(Path::new("--")), None);
    }

    #[cfg(windows)]
    #[test]
    fn hidden_and_system_entries_are_skipped_with_their_contents() {
        let root = tree(&["shown.md", "hidden.md", "secret/inside.md", "sys.md"]);
        let attrib = |flag: &str, name: &str| {
            let ok = std::process::Command::new("attrib")
                .arg(flag)
                .arg(root.join(name))
                .status()
                .unwrap()
                .success();
            assert!(ok, "attrib {flag} {name}");
        };
        attrib("+h", "hidden.md");
        attrib("+h", "secret");
        attrib("+s", "sys.md");
        assert_eq!(found_with(&settings(&root), &root), ["shown.md"]);
    }

    #[cfg(windows)]
    #[test]
    fn junctions_are_not_followed() {
        let outside = tree(&["secret.md"]);
        let root = tree(&["inside.md"]);
        // ジャンクションは管理者権限なしで作れる。外へ出るものと、自分自身へ戻る循環の2つ
        for (link, target) in [("out", &outside), ("loop", &root)] {
            let made = std::process::Command::new("cmd")
                .arg("/C")
                .arg("mklink")
                .arg("/J")
                .arg(root.join(link))
                .arg(target)
                .output()
                .unwrap();
            if !made.status.success() {
                eprintln!(
                    "skipped: mklink /J failed: {}",
                    String::from_utf8_lossy(&made.stderr)
                );
                return;
            }
        }
        assert_eq!(found_with(&settings(&root), &root), ["inside.md"]);
    }
}
