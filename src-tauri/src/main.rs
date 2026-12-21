#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(not(dev))]
mod server;

use tauri::{webview::NewWindowResponse, Manager, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

fn open_panel(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(dev)]
    let url = app.config().build.dev_url.clone().ok_or("Missing devUrl")?;
    #[cfg(not(dev))]
    let url = server::start(app)?;

    let origin = url.origin();
    WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
        .title("Y Token Panel")
        .inner_size(1360.0, 900.0)
        .min_inner_size(800.0, 560.0)
        .center()
        .initialization_script("window.__Y_TOKEN_PANEL_DESKTOP__ = true;")
        .on_navigation(move |url| url.origin() == origin)
        .on_new_window(|url: Url, _| {
            if matches!(url.scheme(), "http" | "https") {
                let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if let Err(error) = open_panel(app) {
                eprintln!("Unable to start Y Token Panel: {error}");
                app.dialog()
                    .message(format!("无法启动本地面板。\n{error}"))
                    .title("Y Token Panel")
                    .kind(MessageDialogKind::Error)
                    .show({
                        let handle = app.handle().clone();
                        move |_| handle.exit(1)
                    });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Unable to start Y Token Panel");
}
