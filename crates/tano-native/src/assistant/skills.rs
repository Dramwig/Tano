use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    path::{Component, Path, PathBuf},
};
use tauri::State;

use crate::{with_workspace_session, AppState};

const MAX_SKILLS_TOTAL: usize = 120;
const MAX_SKILL_FILE_BYTES: usize = 32 * 1024;
const MAX_RESOURCES_PER_SKILL: usize = 32;
const RESOURCE_SUBDIRS: &[&str] = &["references", "assets", "scripts"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeSkillSummary {
    pub name: String,
    pub description: String,
    pub source: String,
    pub source_label: String,
    pub base_dir: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub requires_tools: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resources: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeSkillReadResult {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resource: Option<String>,
    pub source: String,
    pub base_dir: String,
    pub content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub requires_tools: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resources: Vec<String>,
}

struct SkillRootSpec {
    dir: PathBuf,
    source: &'static str,
    source_label: &'static str,
    relative_to_workspace: Option<PathBuf>,
}

struct DiscoveredSkill {
    summary: NativeSkillSummary,
    skill_dir: PathBuf,
}

fn valid_skill_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.is_empty() || bytes.len() > 64 {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    bytes
        .iter()
        .all(|&b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn unquote_yaml(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        return trimmed[1..trimmed.len() - 1].trim().to_owned();
    }
    trimmed.to_owned()
}

fn parse_frontmatter(
    raw: &str,
    fallback_name: &str,
) -> Option<(String, String, Vec<String>, String)> {
    let normalized = raw.replace("\r\n", "\n");
    let mut frontmatter = "";
    let mut body = normalized.as_str();

    if let Some(rest) = normalized.strip_prefix("---\n") {
        if let Some(end) = rest.find("\n---") {
            frontmatter = &rest[..end];
            let after = &rest[end + 4..];
            body = after.strip_prefix('\n').unwrap_or(after);
        }
    }

    let mut name = String::new();
    let mut description = String::new();
    let mut requires_tools = Vec::new();
    let mut in_requires = false;

    for raw_line in frontmatter.lines() {
        let line = raw_line.trim_end();
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if in_requires {
            if let Some(item) = trimmed.strip_prefix("- ") {
                let val = unquote_yaml(item);
                if !val.is_empty() && requires_tools.len() < 8 && !requires_tools.contains(&val) {
                    requires_tools.push(val);
                }
                continue;
            }
            if !line.starts_with(' ') && !line.starts_with('\t') {
                in_requires = false;
            } else {
                continue;
            }
        }

        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            match key.as_str() {
                "name" => name = unquote_yaml(val).to_ascii_lowercase(),
                "description" => description = unquote_yaml(val),
                "requirestools" | "requires_tools" | "requires-tools" => {
                    if val.starts_with('[') && val.ends_with(']') {
                        for part in val[1..val.len() - 1].split(',') {
                            let item = unquote_yaml(part);
                            if !item.is_empty()
                                && requires_tools.len() < 8
                                && !requires_tools.contains(&item)
                            {
                                requires_tools.push(item);
                            }
                        }
                    } else if val.is_empty() {
                        in_requires = true;
                    } else {
                        let item = unquote_yaml(val);
                        if !item.is_empty() && !requires_tools.contains(&item) {
                            requires_tools.push(item);
                        }
                    }
                }
                _ => {}
            }
        }
    }

    if name.is_empty() {
        name = fallback_name.trim().to_ascii_lowercase();
    }
    if !valid_skill_name(&name) {
        return None;
    }

    let clean_body = body.trim().to_owned();
    if description.is_empty() {
        description = clean_body
            .lines()
            .map(|l| l.trim_start_matches('#').trim())
            .find(|l| !l.is_empty())
            .map(|l| l.chars().take(200).collect())
            .unwrap_or_else(|| name.clone());
    } else {
        description = description.chars().take(300).collect();
    }

    Some((name, description, requires_tools, clean_body))
}

fn path_to_slash(path: &Path) -> String {
    path.components()
        .filter_map(|c| match c {
            Component::Normal(os) => Some(os.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    stripped.replace('\\', "/")
}

fn collect_skill_resources(canon_skill_dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    for sub in RESOURCE_SUBDIRS {
        let dir = canon_skill_dir.join(sub);
        if !dir.is_dir() {
            continue;
        }
        let Ok(canon_sub) = std::fs::canonicalize(&dir) else {
            continue;
        };
        if !canon_sub.starts_with(canon_skill_dir) {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&canon_sub) else {
            continue;
        };
        let mut children: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        children.sort();
        for child in children {
            if out.len() >= MAX_RESOURCES_PER_SKILL {
                return out;
            }
            let Ok(canon_child) = std::fs::canonicalize(&child) else {
                continue;
            };
            if !canon_child.starts_with(canon_skill_dir) || !canon_child.is_file() {
                continue;
            }
            if let Ok(rel) = canon_child.strip_prefix(canon_skill_dir) {
                out.push(path_to_slash(rel));
            }
        }
    }
    out
}

fn discover_skills_from_roots(roots: &[SkillRootSpec]) -> Vec<DiscoveredSkill> {
    let mut discovered = Vec::new();
    let mut seen_names = HashSet::new();

    for root in roots {
        if discovered.len() >= MAX_SKILLS_TOTAL {
            break;
        }
        if !crate::storage::plain_directory(&root.dir)
            || root
                .dir
                .parent()
                .is_some_and(|parent| !crate::storage::plain_directory(parent))
        {
            continue;
        }
        let Ok(canon_root) = std::fs::canonicalize(&root.dir) else {
            continue;
        };
        let Ok(entries) = std::fs::read_dir(&canon_root) else {
            continue;
        };
        let mut subdirs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        subdirs.sort();

        for subdir in subdirs {
            if discovered.len() >= MAX_SKILLS_TOTAL {
                break;
            }
            let Ok(canon_dir) = std::fs::canonicalize(&subdir) else {
                continue;
            };
            if !canon_dir.starts_with(&canon_root) || !canon_dir.is_dir() {
                continue;
            }
            let skill_md = canon_dir.join("SKILL.md");
            let Ok(canon_md) = std::fs::canonicalize(&skill_md) else {
                continue;
            };
            if !canon_md.starts_with(&canon_dir) || !canon_md.is_file() {
                continue;
            }
            let Ok(meta) = std::fs::metadata(&canon_md) else {
                continue;
            };
            if meta.len() as usize > MAX_SKILL_FILE_BYTES * 2 {
                continue;
            }
            let Ok(bytes) = std::fs::read(&canon_md) else {
                continue;
            };
            if bytes.iter().take(4096).any(|&b| b == 0) {
                continue;
            }
            let Ok(text) = String::from_utf8(bytes) else {
                continue;
            };
            let fallback_name = canon_dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
            let Some((name, description, requires_tools, _body)) =
                parse_frontmatter(&text, fallback_name)
            else {
                continue;
            };
            if !seen_names.insert(name.clone()) {
                continue;
            }
            let base_dir = if let Some(ref ws_root) = root.relative_to_workspace {
                if let Ok(canon_ws) = std::fs::canonicalize(ws_root) {
                    if let Ok(rel) = canon_dir.strip_prefix(&canon_ws) {
                        path_to_slash(rel)
                    } else {
                        display_path(&canon_dir)
                    }
                } else {
                    display_path(&canon_dir)
                }
            } else {
                display_path(&canon_dir)
            };
            let resources = collect_skill_resources(&canon_dir);
            discovered.push(DiscoveredSkill {
                summary: NativeSkillSummary {
                    name,
                    description,
                    source: root.source.to_owned(),
                    source_label: root.source_label.to_owned(),
                    base_dir,
                    requires_tools,
                    resources,
                },
                skill_dir: canon_dir,
            });
        }
    }

    discovered
}

fn build_skill_roots(
    workspace_root: &Path,
    app_data_dir: Option<&Path>,
    home_dir: Option<&Path>,
) -> Vec<SkillRootSpec> {
    let mut roots = vec![
        SkillRootSpec {
            dir: workspace_root.join(".tano").join("skills"),
            source: "workspace",
            source_label: "工作区",
            relative_to_workspace: Some(workspace_root.to_path_buf()),
        },
        SkillRootSpec {
            dir: workspace_root.join(".agents").join("skills"),
            source: "workspace",
            source_label: ".agents",
            relative_to_workspace: Some(workspace_root.to_path_buf()),
        },
    ];
    if let Some(app_dir) = app_data_dir {
        if let Ok(space) = crate::workspace::space_store::root(app_dir) {
            if space != workspace_root && crate::storage::plain_directory(&space.join(".tano")) {
                roots.push(SkillRootSpec {
                    dir: space.join(".tano/skills"),
                    source: "workspace",
                    source_label: "个人空间",
                    relative_to_workspace: None,
                });
            }
        }
        roots.push(SkillRootSpec {
            dir: app_dir.join("skills"),
            source: "global",
            source_label: "全局",
            relative_to_workspace: None,
        });
    }
    if let Some(home) = home_dir {
        roots.push(SkillRootSpec {
            dir: home.join(".agents").join("skills"),
            source: "global",
            source_label: "~/.agents",
            relative_to_workspace: None,
        });
        roots.push(SkillRootSpec {
            dir: home.join(".codex").join("skills"),
            source: "global",
            source_label: "Codex",
            relative_to_workspace: None,
        });
        roots.push(SkillRootSpec {
            dir: home.join(".claude").join("skills"),
            source: "global",
            source_label: "Claude",
            relative_to_workspace: None,
        });
    }
    roots
}

fn resolve_home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

pub(crate) fn skills_list_impl(
    workspace_root: &Path,
    app_data_dir: Option<&Path>,
    home_dir: Option<&Path>,
) -> Vec<NativeSkillSummary> {
    let roots = build_skill_roots(workspace_root, app_data_dir, home_dir);
    discover_skills_from_roots(&roots)
        .into_iter()
        .map(|d| d.summary)
        .collect()
}

pub(crate) fn skill_read_impl(
    workspace_root: &Path,
    app_data_dir: Option<&Path>,
    home_dir: Option<&Path>,
    name: &str,
    resource: Option<&str>,
) -> Result<NativeSkillReadResult, String> {
    let target_name = name.trim().to_ascii_lowercase();
    if !valid_skill_name(&target_name) {
        return Err("技能名称格式无效".into());
    }
    let roots = build_skill_roots(workspace_root, app_data_dir, home_dir);
    let found = discover_skills_from_roots(&roots)
        .into_iter()
        .find(|item| item.summary.name == target_name)
        .ok_or_else(|| format!("未找到名为 {target_name} 的技能"))?;

    let (target_path, rel_resource) =
        if let Some(res_raw) = resource.map(str::trim).filter(|s| !s.is_empty()) {
            let cleaned = res_raw.replace('\\', "/");
            if cleaned.starts_with('/') || cleaned.contains('\0') {
                return Err("资源路径必须是技能目录内的相对路径".into());
            }
            let mut rel = PathBuf::new();
            for comp in Path::new(&cleaned).components() {
                match comp {
                    Component::Normal(p) => rel.push(p),
                    Component::CurDir => {}
                    Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                        return Err("资源路径不能超出技能目录".into());
                    }
                }
            }
            if rel.as_os_str().is_empty() {
                return Err("请提供有效的资源路径".into());
            }
            let joined = found.skill_dir.join(&rel);
            let canon = std::fs::canonicalize(&joined).map_err(|_| "技能资源文件不存在")?;
            if !canon.starts_with(&found.skill_dir) || !canon.is_file() {
                return Err("不允许读取技能目录之外的资源或非文件目标".into());
            }
            (canon, Some(path_to_slash(&rel)))
        } else {
            let md = found.skill_dir.join("SKILL.md");
            let canon = std::fs::canonicalize(&md).map_err(|_| "技能 SKILL.md 不存在")?;
            if !canon.starts_with(&found.skill_dir) || !canon.is_file() {
                return Err("技能 SKILL.md 路径无效".into());
            }
            (canon, None)
        };

    let bytes = std::fs::read(&target_path).map_err(|_| "读取技能文件失败")?;
    if bytes.iter().take(4096).any(|&b| b == 0) {
        return Err("技能资源为二进制文件，不支持文本读取".into());
    }
    let text = String::from_utf8(bytes).map_err(|_| "技能文件不是有效的 UTF-8 文本")?;

    let final_content = if rel_resource.is_none() {
        let (_, _, _, body) = parse_frontmatter(&text, &target_name)
            .ok_or_else(|| "SKILL.md 格式无效".to_string())?;
        if body.len() > MAX_SKILL_FILE_BYTES {
            let mut end = MAX_SKILL_FILE_BYTES;
            while end > 0 && !body.is_char_boundary(end) {
                end -= 1;
            }
            format!("{}\n\n[技能内容超过 32 KB，已截断]", &body[..end])
        } else {
            body
        }
    } else if text.len() > MAX_SKILL_FILE_BYTES {
        let mut end = MAX_SKILL_FILE_BYTES;
        while end > 0 && !text.is_char_boundary(end) {
            end -= 1;
        }
        format!("{}\n\n[资源内容超过 32 KB，已截断]", &text[..end])
    } else {
        text
    };

    Ok(NativeSkillReadResult {
        name: found.summary.name,
        resource: rel_resource,
        source: found.summary.source,
        base_dir: found.summary.base_dir,
        content: final_content,
        requires_tools: found.summary.requires_tools,
        resources: found.summary.resources,
    })
}

#[tauri::command]
pub async fn assistant_skills_list(
    app: tauri::AppHandle,
    workspace_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<NativeSkillSummary>, String> {
    let root = with_workspace_session(&workspace_id, state, |s| Ok(s.root.clone()))?;
    let app_dir = crate::app_data(&app).ok();
    let home = resolve_home_dir();
    tokio::task::spawn_blocking(move || {
        skills_list_impl(&root, app_dir.as_deref(), home.as_deref())
    })
    .await
    .map_err(|_| "技能列表扫描任务异常中止".to_string())
}

#[tauri::command]
pub async fn assistant_skill_read(
    app: tauri::AppHandle,
    workspace_id: String,
    name: String,
    resource: Option<String>,
    state: State<'_, AppState>,
) -> Result<NativeSkillReadResult, String> {
    let root = with_workspace_session(&workspace_id, state, |s| Ok(s.root.clone()))?;
    let app_dir = crate::app_data(&app).ok();
    let home = resolve_home_dir();
    tokio::task::spawn_blocking(move || {
        skill_read_impl(
            &root,
            app_dir.as_deref(),
            home.as_deref(),
            &name,
            resource.as_deref(),
        )
    })
    .await
    .map_err(|_| "技能读取任务异常中止".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_skills_with_6_tier_precedence_and_reads_resources() {
        let ws = tempfile::tempdir().unwrap();
        let app_data = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();

        // Lower priority: ~/.codex/skills/deploy
        let codex_deploy = home.path().join(".codex/skills/deploy");
        std::fs::create_dir_all(codex_deploy.join("scripts")).unwrap();
        std::fs::write(
            codex_deploy.join("SKILL.md"),
            "---\nname: deploy\ndescription: Codex deploy\n---\nCodex body",
        )
        .unwrap();
        std::fs::write(codex_deploy.join("scripts/run.sh"), "echo ok").unwrap();

        // Higher priority override in workspace: .tano/skills/deploy
        let ws_deploy = ws.path().join(".tano/skills/deploy");
        std::fs::create_dir_all(ws_deploy.join("references")).unwrap();
        std::fs::write(
            ws_deploy.join("SKILL.md"),
            "---\nname: deploy\ndescription: Workspace deploy\nrequiresTools:\n  - visual\n---\nWorkspace body",
        )
        .unwrap();
        std::fs::write(ws_deploy.join("references/checklist.md"), "1. Check build").unwrap();

        // Unique skill in ~/.claude/skills/review
        let claude_review = home.path().join(".claude/skills/review");
        std::fs::create_dir_all(&claude_review).unwrap();
        std::fs::write(
            claude_review.join("SKILL.md"),
            "---\nname: review\ndescription: Claude code review\n---\nReview steps",
        )
        .unwrap();

        let personal = app_data.path().join("unified-space/.tano/skills/personal");
        std::fs::create_dir_all(&personal).unwrap();
        std::fs::write(
            personal.join("SKILL.md"),
            "---\nname: personal\ndescription: Personal\n---\nPersonal body",
        )
        .unwrap();
        let list = skills_list_impl(ws.path(), Some(app_data.path()), Some(home.path()));
        assert_eq!(list.len(), 3);
        assert!(list
            .iter()
            .any(|s| s.name == "personal" && s.source_label == "个人空间"));
        let deploy = list.iter().find(|s| s.name == "deploy").unwrap();
        assert_eq!(deploy.description, "Workspace deploy");
        assert_eq!(deploy.source, "workspace");
        assert_eq!(deploy.requires_tools, vec!["visual"]);
        assert_eq!(deploy.resources, vec!["references/checklist.md"]);

        let review = list.iter().find(|s| s.name == "review").unwrap();
        assert_eq!(review.source, "global");
        assert_eq!(review.source_label, "Claude");

        // Read SKILL.md body
        let read_main = skill_read_impl(
            ws.path(),
            Some(app_data.path()),
            Some(home.path()),
            "deploy",
            None,
        )
        .expect("read deploy skill");
        assert_eq!(read_main.content, "Workspace body");
        assert_eq!(read_main.base_dir, ".tano/skills/deploy");

        // Read resource inside skill
        let read_ref = skill_read_impl(
            ws.path(),
            Some(app_data.path()),
            Some(home.path()),
            "deploy",
            Some("references/checklist.md"),
        )
        .expect("read checklist");
        assert_eq!(read_ref.content, "1. Check build");

        // Reject path traversal
        assert!(skill_read_impl(
            ws.path(),
            Some(app_data.path()),
            Some(home.path()),
            "deploy",
            Some("../secret.txt"),
        )
        .is_err());
    }
}
