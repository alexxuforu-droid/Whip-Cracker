// All direct Win32 interop for the overlay lives here (no-slop §6): isolated
// from the command layer, and every unsafe block carries a written safety
// contract explaining why it is sound — never unsafe for convenience.
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, SM_CXSCREEN,
    SM_CXVIRTUALSCREEN, SM_CYSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
    WS_EX_LAYERED, WS_EX_TRANSPARENT,
};

/// Full virtual screen bounds (all monitors), falling back to the primary
/// monitor when the virtual metrics are unavailable.
pub fn virtual_screen() -> (i32, i32, i32, i32) {
    // SAFETY: GetSystemMetrics is a pure read of system-wide metrics — no
    // pointers and no owned state, so there is nothing to invalidate. The
    // SM_* constants used here are always valid.
    unsafe {
        let w = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let h = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
        if w == 0 || h == 0 {
            (
                0,
                0,
                GetSystemMetrics(SM_CXSCREEN),
                GetSystemMetrics(SM_CYSCREEN),
            )
        } else {
            (x, y, w, h)
        }
    }
}

/// Compute the new extended-window style for the click-through toggle. Pure
/// function so the bit math is unit-testable without touching a real window.
pub fn toggle_transparent_style(ex_style: u32, enabled: bool) -> u32 {
    if enabled {
        ex_style | WS_EX_TRANSPARENT.0 | WS_EX_LAYERED.0
    } else {
        ex_style & !WS_EX_TRANSPARENT.0
    }
}

/// Apply the click-through style (WS_EX_TRANSPARENT) to a window handle.
pub fn set_click_through(hwnd: HWND, enabled: bool) -> Result<(), windows::core::Error> {
    // SAFETY CONTRACT: `hwnd` comes from a live tauri::WebviewWindow and stays
    // valid for the duration of this call — window setup/teardown is
    // serialized on the main thread, so the window cannot be destroyed while
    // we hold it. GetWindowLongPtrW returns the raw style, we compute the new
    // value in u32 space (the windows crate's WS_EX_* are u32), and write it
    // back with SetWindowLongPtrW; the u32→isize cast round-trips on 64-bit
    // Windows. No other thread mutates this window's extended style.
    unsafe {
        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        let new_style = toggle_transparent_style(ex_style, enabled);
        let _ = SetWindowLongPtrW(hwnd, GWL_EXSTYLE, new_style as isize);
    }
    Ok(())
}
