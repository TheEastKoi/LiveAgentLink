//! 皮套窗口的缩放约束。
//!
//! 拖动/缩放本身由前端调用 Tauri 的 startDragging / startResizeDragging，
//! 交给 Windows 的系统移动循环（跟着光标走，不是逐帧算窗口位置）。
//! 这里只在窗口过程里补两件系统循环不会做的事：
//! 1. 锁定比例：WM_SIZING 里按比例修正矩形，缩放过程中就保持宽高比；
//! 2. 最小尺寸：WM_GETMINMAXINFO 里限制 280x360（逻辑像素，按 DPI 缩放）。
#![allow(clippy::missing_safety_doc)]

use std::sync::atomic::{AtomicI32, AtomicIsize, Ordering};

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetWindowRect, MINMAXINFO, WMSZ_BOTTOM, WMSZ_TOP, WMSZ_TOPLEFT, WMSZ_TOPRIGHT,
    WM_GETMINMAXINFO, WM_NCLBUTTONDBLCLK, WM_SIZING,
};

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CursorRelative {
    pub cursor_x: i32,
    pub cursor_y: i32,
    pub win_left: i32,
    pub win_top: i32,
    pub win_width: i32,
    pub win_height: i32,
}

/// 读取当前全局鼠标坐标与皮套窗口位置（供「眼神跟随」插件做全屏光标追踪）
pub fn cursor_relative_to_avatar() -> Option<CursorRelative> {
    let hwnd_raw = MAIN.load(Ordering::Relaxed);
    if hwnd_raw == 0 {
        return None;
    }
    let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
    let mut pt = POINT::default();
    let mut rect = RECT::default();
    unsafe {
        if GetCursorPos(&mut pt).is_err() || GetWindowRect(hwnd, &mut rect).is_err() {
            return None;
        }
    }
    let win_width = rect.right - rect.left;
    let win_height = rect.bottom - rect.top;
    if win_width <= 0 || win_height <= 0 {
        return None;
    }
    Some(CursorRelative {
        cursor_x: pt.x,
        cursor_y: pt.y,
        win_left: rect.left,
        win_top: rect.top,
        win_width,
        win_height,
    })
}

/// 锁定比例（宽 / 高）* 1000；0 表示自定义（自由缩放）
static ASPECT: AtomicI32 = AtomicI32::new(0);
/// 顶层窗口句柄
static MAIN: AtomicIsize = AtomicIsize::new(0);

pub fn set_aspect(aspect: Option<f64>) {
    let value = aspect
        .filter(|value| value.is_finite() && *value > 0.05)
        .map(|value| (value * 1000.0).round() as i32)
        .unwrap_or(0);
    ASPECT.store(value, Ordering::Relaxed);
}

pub fn attach(hwnd_raw: isize) {
    if hwnd_raw == 0 {
        return;
    }
    MAIN.store(hwnd_raw, Ordering::Relaxed);
    let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
    unsafe {
        let _ = SetWindowSubclass(hwnd, Some(subclass_proc), 1, 0);
    }
}

fn dpi_scale(hwnd: HWND) -> f64 {
    unsafe {
        let dpi = GetDpiForWindow(hwnd);
        if dpi == 0 {
            1.0
        } else {
            dpi as f64 / 96.0
        }
    }
}

unsafe extern "system" fn subclass_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    match msg {
        WM_SIZING => {
            let aspect = ASPECT.load(Ordering::Relaxed);
            if aspect > 0 {
                let target = aspect as f64 / 1000.0;
                let ptr = lparam.0 as *mut RECT;
                if !ptr.is_null() {
                    let rect = &mut *ptr;
                    let side = wparam.0 as u32;
                    let width = (rect.right - rect.left) as f64;
                    let height = (rect.bottom - rect.top) as f64;
                    if matches!(side, WMSZ_TOP | WMSZ_BOTTOM) {
                        // 拖上下边：以高度为准反推宽度，左边固定
                        if height > 1.0 {
                            rect.right = rect.left + (height * target).round() as i32;
                        }
                    } else if width > 1.0 {
                        // 其余方向以宽度为准反推高度；拖上边时底边固定
                        let next = (width / target).round() as i32;
                        if matches!(side, WMSZ_TOPLEFT | WMSZ_TOPRIGHT) {
                            rect.top = rect.bottom - next;
                        } else {
                            rect.bottom = rect.top + next;
                        }
                    }
                }
            }
            DefSubclassProc(hwnd, msg, wparam, lparam)
        }
        WM_GETMINMAXINFO => {
            let scale = dpi_scale(hwnd);
            let ptr = lparam.0 as *mut MINMAXINFO;
            if !ptr.is_null() {
                let info = &mut *ptr;
                info.ptMinTrackSize.x = (280.0 * scale).round() as i32;
                info.ptMinTrackSize.y = (360.0 * scale).round() as i32;
            }
            LRESULT(0)
        }
        // 双击标题栏不要最大化
        WM_NCLBUTTONDBLCLK => LRESULT(0),
        _ => DefSubclassProc(hwnd, msg, wparam, lparam),
    }
}
