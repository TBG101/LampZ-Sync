mod app_state;
mod app_store;
mod audio_analyzer;
mod audio_thread;
mod capture_thread;
mod color;
mod commands;
mod config;
mod detector;
mod lamp;
mod lamp_thread;
mod mcp;
mod screen_capture;

use std::sync::{
    mpsc::{self, Receiver},
    Arc, Condvar, Mutex,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};

use crate::{
    app_state::{AppState, LampMailbox},
    commands::{
        connect_lamp, get_audio_devices, get_config, get_device_info, get_monitors, set_lamp_mode,
        set_lamp_power, set_monitor, set_static_color, set_sync_enabled, update_audio_config,
        update_capture_regions, update_lamp_tuning, update_mcp_config,
    },
    config::Config,
};

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn start_lampz_sync(
    state: Arc<AppState>,
    app: &AppHandle,
    monitor_sender: Receiver<String>,
    initial_device_name: Option<String>,
) {
    capture_thread::start_capture_thread(Arc::clone(&state), monitor_sender, initial_device_name);

    audio_thread::start_audio_thread(app);

    lamp_thread::start_lamp_thread(app);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mailbox = Arc::new((Mutex::new(LampMailbox::default()), Condvar::new()));

    let (monitor_tx, monitor_rx) = mpsc::channel::<String>();

    let state = Arc::new(AppState {
        config: std::sync::RwLock::new(Config::default()),
        mailbox,
        monitor_sender: monitor_tx,
    });

    tauri::Builder::default()
        .manage(Arc::clone(&state))
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .setup(move |app| {
            // Load persisted config
            let config = app_store::load_config(&app.handle());

            // Put persisted config into runtime state
            {
                let mut state_config = state.config.write().unwrap();
                *state_config = config.clone();
            }

            // -------------------------
            // Create tray menu
            // -------------------------

            let show = MenuItem::with_id(app, "show", "Show LampZ Sync", true, None::<&str>)?;

            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;

            let menu = Menu::with_items(app, &[&show, &quit])?;

            // -------------------------
            // Create tray icon
            // -------------------------

            let mut tray = TrayIconBuilder::new()
                .menu(&menu)
                .show_menu_on_left_click(false);

            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }

            tray.on_menu_event(|app, event| match event.id.as_ref() {
                "show" => show_main_window(app),
                "quit" => app.exit(0),
                _ => {}
            })
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    show_main_window(tray.app_handle());
                }
            })
            .build(app)?;

            // Start workers after config has been loaded
            start_lampz_sync(
                Arc::clone(&state),
                &app.handle(),
                monitor_rx,
                config.monitor_device_name.clone(),
            );

            // Start (or wait to start) the embedded MCP server.
            mcp::spawn_mcp_supervisor(app.handle().clone());

            if let Some(window) = app.get_webview_window("main") {
                let window_for_event = window.clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = window_for_event.hide();
                    }
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            connect_lamp,
            get_audio_devices,
            get_config,
            get_device_info,
            get_monitors,
            set_lamp_mode,
            set_lamp_power,
            set_monitor,
            set_static_color,
            set_sync_enabled,
            update_audio_config,
            update_capture_regions,
            update_lamp_tuning,
            update_mcp_config
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
