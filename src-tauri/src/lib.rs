use tauri::Manager;

/// Size + position the overlay to cover the full virtual screen (all monitors)
/// and park the control pill at the top-right of the primary monitor.
fn layout_windows(app: &tauri::AppHandle) {
    let (vx, vy, vw, vh) = virtual_screen();
    if let Some(overlay) = app.get_webview_window("overlay") {
        let _ = overlay.set_size(tauri::PhysicalSize::new(vw.max(1) as u32, vh.max(1) as u32));
        let _ = overlay.set_position(tauri::PhysicalPosition::new(vx as i32, vy as i32));
    }
    if let Some(pill) = app.get_webview_window("pill") {
        let pw = 272;
        let ph = 180;
        let px = vx + vw - pw - 16;
        let py = vy + 16;
        let _ = pill.set_size(tauri::PhysicalSize::new(pw as u32, ph as u32));
        let _ = pill.set_position(tauri::PhysicalPosition::new(px as i32, py as i32));
    }
}

/// Re-assert always-on-top for both windows. The config flag only applies at
/// creation; other topmost windows (fullscreen apps, modal dialogs) can steal
/// it afterwards, which is why we re-pin it after a beat.
fn assert_always_on_top(app: &tauri::AppHandle) {
    for label in ["overlay", "pill"] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.set_always_on_top(true);
        }
    }
}

/// Full virtual screen bounds (all monitors), falling back to the primary
/// monitor when the virtual metrics are unavailable.
fn virtual_screen() -> (i32, i32, i32, i32) {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, SM_CXSCREEN, SM_CXVIRTUALSCREEN, SM_CYSCREEN, SM_CYVIRTUALSCREEN,
        SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
    };
    unsafe {
        let w = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let h = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
        if w == 0 || h == 0 {
            (0, 0, GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN))
        } else {
            (x, y, w, h)
        }
    }
}

/// Toggle click-through on the OVERLAY window via WS_EX_TRANSPARENT. While
/// enabled, mouse events pass straight through to the desktop (so the whip
/// surface never blocks your work); the always-interactive pill window stays
/// clickable to turn it back off.
///
/// NOTE: the command's injected `window` is the CALLER (the pill) — we must
/// resolve the overlay by label instead of styling the wrong window.
#[tauri::command]
fn set_overlay_pass_through(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_LAYERED, WS_EX_TRANSPARENT,
    };
    let overlay = app
        .get_webview_window("overlay")
        .ok_or("overlay window not found")?;
    let hwnd = overlay.hwnd().map_err(|e| e.to_string())?;
    let hwnd = windows::Win32::Foundation::HWND(hwnd.0);
    unsafe {
        // GetWindowLongPtrW returns a raw isize; WS_EX_* constants in the
        // windows crate are u32, so work in u32 space throughout.
        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        let new_style = if enabled {
            ex_style | WS_EX_TRANSPARENT.0 | WS_EX_LAYERED.0
        } else {
            ex_style & !WS_EX_TRANSPARENT.0
        };
        let _ = SetWindowLongPtrW(hwnd, GWL_EXSTYLE, new_style as isize);
    }
    Ok(())
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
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
