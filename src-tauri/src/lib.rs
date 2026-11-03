//! Genshin Music Player 桌面应用壳：IPC 命令、事件、设置、自定义乐器存储与全局热键。

pub mod audio_midi;
pub mod audio_transcription;
pub mod commands;
pub mod composer;
pub mod composer_server;
pub mod error;
pub mod events;
pub mod hotkeys;
pub mod input_environment;
pub mod library;
pub mod repositories;
pub mod settings;
pub mod state;
pub mod storage;

use std::io;
use std::sync::{Arc, RwLock};

use player_core::guard::default_source;
use player_core::player::{Player, PlayerConfig, PlayerSink};
use player_core::target::TargetProbe;
use tauri::{AppHandle, Emitter, Manager, RunEvent, Runtime};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent};

use crate::events::{HOTKEY_ERROR_EVENT, HOTKEY_EVENT, TauriSink};
use crate::hotkeys::{hotkey_action, register_on_startup};
use crate::library::LibraryPaths;
use crate::library::handle::{LibraryHandle, build_tracker};
use crate::library::tracker::TrackingSink;
use crate::settings::load_settings;
use crate::state::{AppState, player_config};
use crate::storage::AppPaths;

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(on_hotkey)
                .build(),
        )
        .setup(|app| {
            setup(app.handle())?;
            Ok(())
        })
        .invoke_handler(commands::invoke_handler())
        .build(tauri::generate_context!())
        .expect("Failed to start the application");
    app.run(|app, event| {
        // app.exit() 最终调用 process::exit，托管的 Player 不会被 Drop，这里显式停止以松开所有按键。
        // ExitRequested 和 Exit 在正常退出流程里都会触发一次，两次都调用 stop 是安全的：第二次调用时
        // 播放器通常已经是 Idle，stop 等价于空操作（返回 INVALID_STATE，被下面忽略），不会重复发键。
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit)
            && let Some(state) = app.try_state::<AppState>()
        {
            // 退出流程：stop 失败不阻塞退出，只记录一行日志
            state.stop_for_exit();
        }
        if matches!(event, RunEvent::Exit)
            && let Some(state) = app.try_state::<AppState>()
        {
            let _ = crate::storage::clear_shutdown_marker(&state.paths.shutdown_marker);
        }
    });
}

#[derive(Clone, Copy)]
pub struct ComposerConfig {
    pub port: u16,
}

/// 读取设置 → 注册全局热键 → 创建播放线程 → 托管 AppState。设置损坏与热键注册失败只写入启动警告。
fn setup<R: Runtime>(app: &AppHandle<R>) -> Result<(), Box<dyn std::error::Error>> {
    let paths = AppPaths::new(app.path().app_data_dir()?);
    let previous_run_unclean = crate::storage::had_unclean_shutdown(&paths.shutdown_marker);
    crate::storage::mark_unclean_shutdown(&paths.shutdown_marker)?;
    let loaded = load_settings(&paths.settings_file);
    let mut settings = loaded.settings;
    let mut startup_warnings: Vec<String> = loaded.warning.into_iter().collect();
    if previous_run_unclean {
        startup_warnings.push("The previous session did not close cleanly; temporary app-owned state was checked during startup".to_string());
    }
    let composer_port = composer_server::start(app, settings.composer_port).map_err(
        |error| -> Box<dyn std::error::Error> {
            let port = settings.composer_port.map_or_else(
                || "a loopback port".to_string(),
                |port| format!("127.0.0.1:{port}"),
            );
            Box::new(io::Error::new(
                error.kind(),
                format!(
                    "Could not bind Composer to {port}; storage origin cannot be preserved: {error}"
                ),
            ))
        },
    )?;
    if settings.composer_port != Some(composer_port) {
        settings.composer_port = Some(composer_port);
        crate::settings::save_settings_file(&paths.settings_file, &settings)?;
    }
    app.manage(ComposerConfig {
        port: composer_port,
    });
    startup_warnings.extend(register_on_startup(
        app.global_shortcut(),
        &settings.hotkeys,
    ));

    let probe = TargetProbe::new(
        default_source(),
        Arc::new(RwLock::new(settings.target.clone())),
    );
    let target = probe.monitor();
    // 曲库打开失败不阻止应用启动：只有曲库命令报错
    let library = LibraryHandle::open(LibraryPaths::under(&paths.data_dir));
    startup_warnings.extend(library.warning());
    let sink = TrackingSink::new(TauriSink::new(app.clone()), build_tracker(&library));
    let (player, backend) = spawn_player(sink, probe, player_config(&settings, &paths))?;
    app.manage(library);
    app.manage(crate::audio_transcription::AudioTranscriptionState::default());
    app.manage(AppState::new(
        player,
        backend,
        settings,
        target,
        paths,
        startup_warnings,
    ));
    Ok(())
}

/// 热键回调在主线程上运行；AppState 还没创建（启动过程中）时忽略。
/// 模拟发声模式下后端不驱动播放器（那会向游戏发键），把动作转发给前端去控制试听。
/// 命令的结果通过 player:// 事件反映到界面上，这里不再单独处理错误。
fn on_hotkey<R: Runtime>(app: &AppHandle<R>, shortcut: &Shortcut, event: ShortcutEvent) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let settings = state.settings();
    if let Some(action) = hotkey_action(&settings.hotkeys, shortcut, event.state) {
        if settings.simulate_sound {
            let _ = app.emit(HOTKEY_EVENT, action);
        } else if let Err(error) = state.handle_hotkey(action) {
            // Player-originated failures arrive through player://state, but preflight
            // failures happen before a Player command exists. Surface those to the UI
            // so F9 never fails silently.
            let _ = app.emit(HOTKEY_ERROR_EVENT, error);
        }
    }
}

/// 输入后端：Windows 用 SendInput，macOS 用 CGEvent（需要辅助功能权限，见 platform::is_trusted），
/// 其他平台用 Mock（只记录，不发键）。前台判定在所有平台上都走同一个 TargetProbe。
#[cfg(windows)]
fn spawn_player<S: PlayerSink + 'static>(
    sink: S,
    probe: TargetProbe,
    config: PlayerConfig,
) -> io::Result<(Player, &'static str)> {
    use player_core::input::KeyboardOutput;
    use player_core::input::windows::WindowsBackend;

    let output = KeyboardOutput::new(WindowsBackend);
    let backend = output.backend_name();
    let player = Player::spawn(output, probe, sink, config)?;
    Ok((player, backend))
}

#[cfg(target_os = "macos")]
fn spawn_player<S: PlayerSink + 'static>(
    sink: S,
    probe: TargetProbe,
    config: PlayerConfig,
) -> io::Result<(Player, &'static str)> {
    use player_core::input::KeyboardOutput;
    use player_core::input::macos::MacBackend;

    let output = KeyboardOutput::new(MacBackend::new());
    let backend = output.backend_name();
    let player = Player::spawn(output, probe, sink, config)?;
    Ok((player, backend))
}

/// 其他平台：Mock 后端不发键，前台检测沿用旧行为——始终认为目标在前台（演示环境），不使用 TargetProbe。
#[cfg(not(any(windows, target_os = "macos")))]
fn spawn_player<S: PlayerSink + 'static>(
    sink: S,
    _probe: TargetProbe,
    config: PlayerConfig,
) -> io::Result<(Player, &'static str)> {
    use player_core::guard::mock::MockProbe;
    use player_core::input::KeyboardOutput;
    use player_core::input::mock::MockBackend;

    let output = KeyboardOutput::new(MockBackend::new());
    let backend = output.backend_name();
    let player = Player::spawn(output, MockProbe::new(), sink, config)?;
    Ok((player, backend))
}
