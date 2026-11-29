use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
};

use serde::Serialize;

/// 共享的 Live2D 模型根目录：皮套窗口与桥接静态路由共同使用。
pub type SharedLive2dRoot = Arc<RwLock<PathBuf>>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Live2dModelInfo {
    /// 相对根目录的模型目录（以 / 分隔），作为皮肤 ID
    pub id: String,
    /// vtube.json 里的 Name，缺省时用目录名
    pub name: String,
    /// model3.json 文件名（相对模型目录）
    pub model_file: String,
    /// 预览图（相对模型目录）
    pub icon: Option<String>,
    /// 动作文件（相对模型目录，/ 分隔）
    pub motions: Vec<String>,
    /// 表情文件（相对模型目录，/ 分隔）
    pub expressions: Vec<String>,
    /// 皮肤自带的视频舞蹈资产清单（读取自 Dances/dances.json）
    pub dances: Vec<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Live2dUiState {
    pub root: String,
    pub bridge_base: String,
    pub current_model_id: String,
    pub linkage: serde_json::Value,
    pub models: Vec<Live2dModelInfo>,
}

/// 默认模型根目录：优先 exe 附近（含开发期 target/release 向上回溯），其次工作目录附近。
pub fn default_root() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        let mut dir = exe.parent().map(Path::to_path_buf);
        for _ in 0..5 {
            match &dir {
                Some(current) => {
                    candidates.push(current.join("live2D"));
                    dir = current.parent().map(Path::to_path_buf);
                }
                None => break,
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("live2D"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("live2D"));
        }
    }
    candidates.into_iter().find(|path| path.is_dir())
}

fn relative_id(root: &Path, dir: &Path) -> String {
    dir.strip_prefix(root)
        .map(|rel| {
            rel.components()
                .map(|part| part.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/")
        })
        .unwrap_or_default()
}

/// 收集 dir 下匹配后缀的文件；max_depth 为向下递归的子目录层数（0 = 只看直接子文件）。
pub(crate) fn collect_files(dir: &Path, suffix: &str, max_depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if max_depth > 0 {
                collect_files(&path, suffix, max_depth - 1, out);
            }
        } else if path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.to_lowercase().ends_with(suffix))
        {
            out.push(path);
        }
    }
}

pub(crate) fn to_slash(path: &Path) -> String {
    path.components()
        .map(|part| part.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("/")
}

fn vtube_name_and_icon(dir: &Path) -> (Option<String>, Option<String>) {
    let mut files = Vec::new();
    collect_files(dir, ".vtube.json", 0, &mut files);
    let Some(path) = files.into_iter().next() else {
        return (None, None);
    };
    let Some(parsed) = std::fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
    else {
        return (None, None);
    };
    let name = parsed
        .get("Name")
        .and_then(|value| value.as_str())
        .map(str::to_owned);
    let icon = parsed
        .pointer("/FileReferences/Icon")
        .and_then(|value| value.as_str())
        .map(str::to_owned);
    (name, icon)
}

pub(crate) fn read_dances_manifest(dir: &Path) -> Vec<serde_json::Value> {
    let manifest = dir.join("Dances").join("dances.json");
    let Ok(text) = std::fs::read_to_string(manifest) else {
        return Vec::new();
    };
    let Ok(serde_json::Value::Array(items)) = serde_json::from_str::<serde_json::Value>(&text)
    else {
        return Vec::new();
    };
    let Ok(canon_dir) = std::fs::canonicalize(dir) else {
        return Vec::new();
    };
    items
        .into_iter()
        .filter(|item| {
            let Some(rel) = item.get("videoRel").and_then(|v| v.as_str()) else {
                return false;
            };
            if rel.is_empty()
                || rel.contains('\\')
                || rel.contains(':')
                || rel.starts_with('/')
                || rel
                    .split('/')
                    .any(|seg| seg.is_empty() || seg == "." || seg == "..")
            {
                return false;
            }
            std::fs::canonicalize(dir.join(rel))
                .is_ok_and(|path| path.starts_with(&canon_dir) && path.is_file())
        })
        .collect()
}

fn inspect_model_dir(root: &Path, dir: &Path) -> Option<Live2dModelInfo> {
    // model3.json 必须在目录顶层，避免把模型的父目录误判成皮肤
    let mut model_files = Vec::new();
    collect_files(dir, ".model3.json", 0, &mut model_files);
    let model_path = model_files.into_iter().next()?;
    let model_file = model_path.file_name()?.to_string_lossy().into_owned();
    let (vtube_name, vtube_icon) = vtube_name_and_icon(dir);
    let icon = vtube_icon.or_else(|| {
        let mut pngs = Vec::new();
        collect_files(dir, ".png", 0, &mut pngs);
        pngs.first()
            .and_then(|path| path.file_name())
            .map(|name| name.to_string_lossy().into_owned())
    });
    // 动作/表情通常在 Animation/ Exp3/ 等一级子目录，最深允许两级
    let mut motion_paths = Vec::new();
    collect_files(dir, ".motion3.json", 2, &mut motion_paths);
    let mut motions: Vec<String> = motion_paths
        .iter()
        .filter_map(|path| path.strip_prefix(dir).ok())
        .map(to_slash)
        .collect();
    motions.sort();
    let mut expression_paths = Vec::new();
    collect_files(dir, ".exp3.json", 2, &mut expression_paths);
    let mut expressions: Vec<String> = expression_paths
        .iter()
        .filter_map(|path| path.strip_prefix(dir).ok())
        .map(to_slash)
        .collect();
    expressions.sort();
    let dances = read_dances_manifest(dir);
    let name = vtube_name.unwrap_or_else(|| {
        dir.file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| "未命名皮肤".to_owned())
    });
    Some(Live2dModelInfo {
        id: relative_id(root, dir),
        name,
        model_file,
        icon,
        motions,
        expressions,
        dances,
    })
}

/// 扫描根目录下所有包含 model3.json 的目录（深度 3 以内）。
pub fn scan_models(root: &Path) -> Vec<Live2dModelInfo> {
    let mut models = Vec::new();
    if let Some(info) = inspect_model_dir(root, root) {
        models.push(info);
    }
    scan_level(root, root, 0, &mut models);
    models
}

fn scan_level(root: &Path, dir: &Path, depth: usize, models: &mut Vec<Live2dModelInfo>) {
    if depth >= 3 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        if let Some(info) = inspect_model_dir(root, &path) {
            models.push(info);
        } else {
            scan_level(root, &path, depth + 1, models);
        }
    }
}

pub fn default_linkage() -> serde_json::Value {
    let mut event_expressions = HashMap::new();
    for key in ["member", "follow", "gift", "like", "chat"] {
        event_expressions.insert(key.to_owned(), String::new());
    }
    serde_json::json!({
        "mouthSync": true,
        "dispatchMode": "mechanical",
        "aiReplyExpression": "",
        "eventExpressions": event_expressions,
    })
}

#[cfg(test)]
mod tests {
    use super::read_dances_manifest;

    #[test]
    fn read_dances_manifest_filters_missing_or_escaping_paths() {
        let base =
            std::env::temp_dir().join(format!("live2d_dance_manifest_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let dances_dir = base.join("Dances");
        std::fs::create_dir_all(&dances_dir).expect("create temp dances dir");
        std::fs::write(dances_dir.join("ghost.mp4"), b"dummy").expect("write video");
        let manifest = serde_json::json!([
            { "id": "ok", "name": "幽灵舞", "videoRel": "Dances/ghost.mp4" },
            { "id": "missing", "name": "不存在", "videoRel": "Dances/missing.mp4" },
            { "id": "escape", "name": "越界", "videoRel": "../secret.mp4" }
        ]);
        std::fs::write(
            dances_dir.join("dances.json"),
            serde_json::to_string_pretty(&manifest).expect("json"),
        )
        .expect("write manifest");

        let valid = read_dances_manifest(&base);
        assert_eq!(valid.len(), 1);
        assert_eq!(valid[0].get("id").and_then(|v| v.as_str()), Some("ok"));

        let _ = std::fs::remove_dir_all(&base);
    }
}
