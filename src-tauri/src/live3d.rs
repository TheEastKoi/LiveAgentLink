use std::{
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
};

use serde::Serialize;

pub const PERFORMANCE_SUFFIX: &str = ".live3d.json";

/// Live3D 与 Live2D 使用独立根目录，避免模型 ID、静态路由和扫描结果串用。
pub type SharedLive3dRoot = Arc<RwLock<PathBuf>>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Live3dModelInfo {
    /// VRM 文件相对根目录的路径，统一使用 /，包含 .vrm 后缀。
    pub id: String,
    pub name: String,
    pub model_file: String,
    /// 相对模型所在目录的外部动作文件。
    pub motions: Vec<String>,
    /// 相对模型所在目录的 Live3D 表演文件。
    pub performances: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Live3dUiState {
    pub root: String,
    pub bridge_base: String,
    pub current_model_id: String,
    /// 直播窗口是否应使用 Live3D；与 Live2D 的当前皮肤选择互不覆盖。
    pub active: bool,
    pub models: Vec<Live3dModelInfo>,
}

pub fn default_root() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        let mut dir = exe.parent().map(Path::to_path_buf);
        for _ in 0..5 {
            match &dir {
                Some(current) => {
                    candidates.push(current.join("live3D"));
                    dir = current.parent().map(Path::to_path_buf);
                }
                None => break,
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("live3D"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("live3D"));
        }
    }
    candidates.into_iter().find(|path| path.is_dir())
}

/// 把前端相对路径收敛为普通路径组件。盘符、绝对路径、空段和 .. 一律拒绝。
pub fn safe_relative(raw: &str) -> Result<PathBuf, String> {
    let normalized = raw.trim().replace('\\', "/");
    if normalized.is_empty() || normalized.starts_with('/') || normalized.contains(':') {
        return Err("路径必须是根目录内的相对路径".to_owned());
    }
    let mut result = PathBuf::new();
    for segment in normalized.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err("路径包含非法片段".to_owned());
        }
        result.push(segment);
    }
    if result.components().count() == 0 {
        return Err("路径不能为空".to_owned());
    }
    Ok(result)
}

pub fn model_path(root: &Path, model_id: &str) -> Result<PathBuf, String> {
    let relative = safe_relative(model_id)?;
    if !relative
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case("vrm"))
    {
        return Err("Live3D 模型必须是 .vrm 文件".to_owned());
    }
    let path = root.join(relative);
    if !path.is_file() {
        return Err(format!("Live3D 模型不存在：{}", path.to_string_lossy()));
    }
    Ok(path)
}

fn to_slash(path: &Path) -> String {
    path.components()
        .map(|part| part.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("/")
}

fn collect_files(
    dir: &Path,
    predicate: &dyn Fn(&str) -> bool,
    depth: usize,
    out: &mut Vec<PathBuf>,
) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if depth > 0 {
                collect_files(&path, predicate, depth - 1, out);
            }
        } else if path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| predicate(&name.to_lowercase()))
        {
            out.push(path);
        }
    }
}

fn inspect_model(root: &Path, path: &Path) -> Option<Live3dModelInfo> {
    let parent = path.parent()?;
    let id = to_slash(path.strip_prefix(root).ok()?);
    let name = path
        .file_stem()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "未命名 Live3D 模型".to_owned());

    let mut motion_paths = Vec::new();
    collect_files(
        parent,
        &|file| file.ends_with(".vrma") || file.ends_with(".glb"),
        0,
        &mut motion_paths,
    );
    collect_files(
        &parent.join("Animation"),
        &|file| file.ends_with(".vrma") || file.ends_with(".glb"),
        2,
        &mut motion_paths,
    );
    let mut motions: Vec<String> = motion_paths
        .iter()
        .filter_map(|file| file.strip_prefix(parent).ok())
        .map(to_slash)
        .collect();
    motions.sort();
    motions.dedup();

    let mut performance_paths = Vec::new();
    collect_files(
        &parent.join("Performances"),
        &|file| file.ends_with(PERFORMANCE_SUFFIX),
        1,
        &mut performance_paths,
    );
    let mut performances: Vec<String> = performance_paths
        .iter()
        .filter_map(|file| file.strip_prefix(parent).ok())
        .map(to_slash)
        .collect();
    performances.sort();

    Some(Live3dModelInfo {
        id: id.clone(),
        name,
        model_file: id,
        motions,
        performances,
    })
}

pub fn scan_models(root: &Path) -> Vec<Live3dModelInfo> {
    let mut paths = Vec::new();
    collect_files(root, &|file| file.ends_with(".vrm"), 3, &mut paths);
    paths.sort();
    let mut models: Vec<Live3dModelInfo> = paths
        .iter()
        .filter_map(|path| inspect_model(root, path))
        .collect();
    models.sort_by(|left, right| left.id.cmp(&right.id));
    models
}

#[cfg(test)]
mod tests {
    use super::safe_relative;

    #[test]
    fn accepts_normal_model_and_performance_paths() {
        assert_eq!(
            safe_relative("Demo/Model.vrm").unwrap(),
            std::path::PathBuf::from("Demo/Model.vrm")
        );
        assert!(safe_relative("Demo\\Performances\\Dance.live3d.json").is_ok());
    }

    #[test]
    fn rejects_escape_and_absolute_paths() {
        for value in [
            "",
            "../Model.vrm",
            "Demo/../Model.vrm",
            "/Demo/Model.vrm",
            "C:/Demo/Model.vrm",
            "Demo//Model.vrm",
            "./Model.vrm",
        ] {
            assert!(safe_relative(value).is_err(), "should reject {value}");
        }
    }
}
