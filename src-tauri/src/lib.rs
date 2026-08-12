use tauri::Manager;

mod error;
mod windows;

use error::AppError;

/// Size + position the overlay to cover the full virtual screen (all monitors)
/// and park the control pill at the top-right of the primary monitor.
/// Graceful degrade is intentional (a sizing hiccup must never crash the
/// overlay) — but failures are logged, not silently swallowed (§C4).
fn layout_windows(app: &tauri::AppHandle) {
    fn log(label: &str, e: tauri::Error) {
        #[cfg(debug_assertions)]
        eprintln!("whip-cracker: {label}: {e}");
        let _ = (label, e);
    }
    let (vx, vy, vw, vh) = windows::virtual_screen();
    if let Some(overlay) = app.get_webview_window("overlay") {
        if let Err(e) =
            overlay.set_size(tauri::PhysicalSize::new(vw.max(1) as u32, vh.max(1) as u32))
        {
            log("resize overlay", e);
        }
        if let Err(e) = overlay.set_position(tauri::PhysicalPosition::new(vx, vy)) {
            log("position overlay", e);
        }
    }
    if let Some(pill) = app.get_webview_window("pill") {
        let pw = 272;
        let ph = 180;
        let px = vx + vw - pw - 16;
        let py = vy + 16;
        if let Err(e) = pill.set_size(tauri::PhysicalSize::new(pw as u32, ph as u32)) {
            log("resize pill", e);
        }
        if let Err(e) = pill.set_position(tauri::PhysicalPosition::new(px, py)) {
            log("position pill", e);
        }
    }
}

/// Re-assert always-on-top for both windows. The config flag only applies at
/// creation; other topmost windows (fullscreen apps, modal dialogs) can steal
/// it afterwards, which is why we re-pin it after a beat.
fn assert_always_on_top(app: &tauri::AppHandle) {
    for label in ["overlay", "pill"] {
        if let Some(w) = app.get_webview_window(label) {
            if let Err(e) = w.set_always_on_top(true) {
                #[cfg(debug_assertions)]
                eprintln!("whip-cracker: topmost {label}: {e}");
            }
        }
    }
}

/// Toggle click-through on the OVERLAY window via WS_EX_TRANSPARENT. While
/// enabled, mouse events pass straight through to the desktop (so the whip
/// surface never blocks your work); the always-interactive pill window stays
/// clickable to turn it back off.
#[tauri::command]
fn set_overlay_pass_through(app: tauri::AppHandle, enabled: bool) -> Result<(), AppError> {
    let overlay = app
        .get_webview_window("overlay")
        .ok_or(AppError::OverlayNotFound)?;
    let hwnd = overlay
        .hwnd()
        .map_err(|e| AppError::WindowHandle(e.to_string()))?;
    // `::windows` (leading colons) is the external crate — our own `mod
    // windows;` shadows the bare name inside this file.
    let hwnd = ::windows::Win32::Foundation::HWND(hwnd.0);
    windows::set_click_through(hwnd, enabled).map_err(|e| AppError::WindowHandle(e.to_string()))
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    // fire-and-forget by design — nothing meaningful to fail, and the pill /
    // Esc caller must never be blocked on a quit error
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            layout_windows(app.handle());
            assert_always_on_top(app.handle());
            // Re-pin shortly after launch: some apps assert topmost during
            // their own startup and would otherwise bury the whip.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(1200));
                assert_always_on_top(&handle);
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![set_overlay_pass_through, quit_app])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use windows::Win32::UI::WindowsAndMessaging::{WS_EX_LAYERED, WS_EX_TRANSPARENT};

    use crate::windows::toggle_transparent_style;

    #[test]
    fn click_through_bit_math_round_trips() {
        let on = toggle_transparent_style(0, true);
        assert_ne!(on & WS_EX_TRANSPARENT.0, 0);
        assert_ne!(on & WS_EX_LAYERED.0, 0);
        // enabling twice is idempotent
        assert_eq!(toggle_transparent_style(on, true), on);
        // disabling drops ONLY the transparent bit (layered may be left for
        // other windows to rely on)
        let off = toggle_transparent_style(on, false);
        assert_eq!(off & WS_EX_TRANSPARENT.0, 0);
    }
}
