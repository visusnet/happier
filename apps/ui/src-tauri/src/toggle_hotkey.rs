//! The system-wide shortcut that shows and hides the main window, like a dedicated hotkey window.
//!
//! Native-owned: the shortcut must work before any web UI exists (a login start in menu-bar mode
//! has no window), so the saved accelerator lives next to the other window preferences and the
//! settings screen only reads and writes it through the two commands below.

use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, sync::Mutex};
use tauri::{App, AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};

use crate::window_chrome::{request_show_main_window, MAIN_WINDOW_LABEL};

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ToggleAction {
    Show,
    Hide,
}

/// What the shortcut does for the main window as it is right now. Only a window the person is
/// looking at is hidden; a minimized, hidden or covered window is brought to the front instead.
pub(crate) fn decide_toggle(visible: bool, focused: bool, minimized: bool) -> ToggleAction {
    if visible && focused && !minimized {
        ToggleAction::Hide
    } else {
        ToggleAction::Show
    }
}

/// Whether this session lets an app listen for system-wide shortcuts. A Wayland session does not:
/// the shortcut would register and then never fire, so the settings screen says so instead.
pub(crate) fn global_shortcuts_available(is_linux: bool, session_type: Option<&str>) -> bool {
    !(is_linux && session_type.is_some_and(|session| session.eq_ignore_ascii_case("wayland")))
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct SavedToggleHotkey {
    accelerator: Option<String>,
    enabled: bool,
}

/// The shortcut that is listened for: the saved one, only while the feature is switched on. Turning
/// it off releases the shortcut but keeps the saved value for the next time.
fn active_accelerator(accelerator: Option<&str>, enabled: bool) -> Option<&str> {
    accelerator.filter(|_| enabled)
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct LoadedToggleHotkey {
    pub accelerator: Option<String>,
    pub enabled: bool,
    pub unreadable: bool,
}

/// The accelerator that was saved last, in Tauri's string form (for example `Alt+Space`).
pub(crate) struct ToggleHotkeyPreferences {
    path: PathBuf,
}

impl ToggleHotkeyPreferences {
    pub(crate) fn new(path: PathBuf) -> Self {
        Self { path }
    }

    /// A missing file means no shortcut. An unreadable one also means no shortcut, but is reported
    /// so the settings screen can say the saved shortcut could not be loaded.
    pub(crate) fn load(&self) -> LoadedToggleHotkey {
        match fs::read(&self.path) {
            Ok(bytes) => match serde_json::from_slice::<SavedToggleHotkey>(&bytes) {
                Ok(saved) => LoadedToggleHotkey {
                    accelerator: saved.accelerator,
                    enabled: saved.enabled,
                    unreadable: false,
                },
                Err(error) => {
                    log::warn!("could not read the window toggle shortcut: {error}");
                    LoadedToggleHotkey {
                        unreadable: true,
                        ..LoadedToggleHotkey::default()
                    }
                }
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                LoadedToggleHotkey::default()
            }
            Err(error) => {
                log::warn!("could not read the window toggle shortcut: {error}");
                LoadedToggleHotkey {
                    unreadable: true,
                    ..LoadedToggleHotkey::default()
                }
            }
        }
    }

    pub(crate) fn save(&self, accelerator: Option<&str>, enabled: bool) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let bytes = serde_json::to_vec(&SavedToggleHotkey {
            accelerator: accelerator.map(str::to_string),
            enabled,
        })
        .map_err(|error| error.to_string())?;
        fs::write(&self.path, bytes).map_err(|error| error.to_string())
    }
}

/// What the settings screen shows: the saved accelerator, and whether the system accepted it
/// (another app may already own the combination).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToggleHotkeyStatus {
    /// The saved shortcut; it is kept while the feature is switched off.
    pub accelerator: Option<String>,
    pub enabled: bool,
    pub registration_failed: bool,
    /// The system lets no app listen for shortcuts (a Wayland session).
    pub unavailable: bool,
    /// The saved shortcut could not be read, so none is active until one is set again.
    pub persistence_error: bool,
}

struct Registered {
    shortcut: Option<Shortcut>,
    status: ToggleHotkeyStatus,
}

pub struct DesktopToggleHotkeyState {
    preferences: ToggleHotkeyPreferences,
    registered: Mutex<Registered>,
}

pub fn register(app: &mut App) -> tauri::Result<()> {
    app.handle()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())?;
    let preferences = ToggleHotkeyPreferences::new(
        app.path()
            .app_config_dir()?
            .join("window-state/toggle-hotkey.json"),
    );
    let loaded = preferences.load();
    let available = global_shortcuts_available(
        cfg!(target_os = "linux"),
        std::env::var("XDG_SESSION_TYPE").ok().as_deref(),
    );
    app.manage(DesktopToggleHotkeyState {
        preferences,
        registered: Mutex::new(Registered {
            shortcut: None,
            status: ToggleHotkeyStatus {
                accelerator: loaded.accelerator.clone(),
                enabled: loaded.enabled,
                unavailable: !available,
                persistence_error: loaded.unreadable,
                ..ToggleHotkeyStatus::default()
            },
        }),
    });
    if available {
        let state = app.state::<DesktopToggleHotkeyState>();
        if let Ok(mut registered) = state.registered.lock() {
            let wanted = active_accelerator(loaded.accelerator.as_deref(), loaded.enabled);
            if let Err(error) =
                replace_shortcut(&SystemShortcuts(app.handle()), &mut registered, wanted)
            {
                log::warn!("could not register the window toggle shortcut: {error}");
                registered.status.registration_failed = true;
            }
        };
    }
    Ok(())
}

/// The operating system's shortcut table, behind the two calls the transition needs.
trait ShortcutRegistry {
    fn register(&self, shortcut: Shortcut) -> Result<(), String>;
    fn unregister(&self, shortcut: Shortcut) -> Result<(), String>;
}

struct SystemShortcuts<'a>(&'a AppHandle);

impl ShortcutRegistry for SystemShortcuts<'_> {
    fn register(&self, shortcut: Shortcut) -> Result<(), String> {
        self.0
            .global_shortcut()
            .on_shortcut(shortcut, on_shortcut)
            .map_err(|error| error.to_string())
    }

    fn unregister(&self, shortcut: Shortcut) -> Result<(), String> {
        self.0
            .global_shortcut()
            .unregister(shortcut)
            .map_err(|error| error.to_string())
    }
}

/// Moves the registration from the current shortcut to `accelerator` (`None` releases it). The new
/// shortcut is registered before the old one is released, so a combination another app owns fails
/// the change and leaves the working shortcut and its status exactly as they were.
fn replace_shortcut(
    registry: &impl ShortcutRegistry,
    registered: &mut Registered,
    accelerator: Option<&str>,
) -> Result<(), String> {
    let next = accelerator
        .map(|value| value.parse::<Shortcut>().map_err(|error| error.to_string()))
        .transpose()?;
    if next != registered.shortcut {
        if let Some(next) = next {
            registry.register(next)?;
        }
        if let Some(previous) = registered.shortcut {
            if let Err(error) = registry.unregister(previous) {
                if let Some(next) = next {
                    let _ = registry.unregister(next);
                }
                return Err(error);
            }
        }
        registered.shortcut = next;
    }
    registered.status.registration_failed = false;
    Ok(())
}

fn on_shortcut(app: &AppHandle, _shortcut: &Shortcut, event: ShortcutEvent) {
    if event.state() == ShortcutState::Pressed {
        toggle_main_window(app);
    }
}

fn toggle_main_window(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    if macos::toggle(app) {
        return;
    }
    let action = match app.get_webview_window(MAIN_WINDOW_LABEL) {
        Some(window) => decide_toggle(
            window.is_visible().unwrap_or(false),
            window.is_focused().unwrap_or(false),
            window.is_minimized().unwrap_or(false),
        ),
        // Menu-bar mode has no window: showing builds it again.
        None => ToggleAction::Show,
    };
    match action {
        ToggleAction::Show => request_show_main_window(app),
        ToggleAction::Hide => {
            if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                if let Err(error) = window.hide() {
                    log::warn!("failed to hide the main window: {error}");
                }
            }
        }
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::{decide_toggle, ToggleAction};
    use crate::window_chrome::MAIN_WINDOW_LABEL;
    use objc2_app_kit::{NSApplication, NSWindow, NSWindowCollectionBehavior, NSWindowStyleMask};
    use objc2_foundation::MainThreadMarker;
    use tauri::{AppHandle, Manager};

    /// The macOS toggle, decided on the main thread from the native window. The person is looking at
    /// the window when the app is active and the window is on the Space they are on; the window being
    /// the key window is not required, since it only becomes key once activation has finished.
    fn toggle_native_window(window: &NSWindow, app: &NSApplication) {
        let looking_at_it = app.isActive() && window.isOnActiveSpace();
        match decide_toggle(window.isVisible(), looking_at_it, window.isMiniaturized()) {
            ToggleAction::Show => show_native_window(window, app),
            ToggleAction::Hide => hide_native_window(window, app),
        }
    }

    /// Shows the window where the person is. Activating the app makes macOS jump to the Space its
    /// window is on, so the window is marked to move to the active Space and put in front before the
    /// app is activated. The mark is not taken off right after: activation finishes asynchronously, and
    /// doing so makes macOS jump anyway. Only hiding with the shortcut takes it off; any other way of
    /// hiding leaves it, which is harmless since the window then reopens on the Space the person is on.
    fn show_native_window(window: &NSWindow, app: &NSApplication) {
        window.setCollectionBehavior(
            window.collectionBehavior() | NSWindowCollectionBehavior::MoveToActiveSpace,
        );
        app.unhideWithoutActivation();
        if window.isMiniaturized() {
            window.deminiaturize(None);
        }
        window.orderFrontRegardless();
        #[allow(deprecated)]
        app.activateIgnoringOtherApps(true);
        window.makeKeyAndOrderFront(None);
    }

    /// Hides only the main window, so the pet overlay stays on screen, and hands focus back. A
    /// full-screen window owns its Space: ordering it out would leave that Space black, so there the
    /// whole app is hidden (Cmd+H), which also takes the pet overlay along until the app is shown again.
    fn hide_native_window(window: &NSWindow, app: &NSApplication) {
        window.setCollectionBehavior(
            window.collectionBehavior() & !NSWindowCollectionBehavior::MoveToActiveSpace,
        );
        if window.styleMask().contains(NSWindowStyleMask::FullScreen) {
            app.hide(None);
        } else {
            window.orderOut(None);
            release_app_focus(app);
        }
    }

    /// With no window left to type into, Happier would stay the active app. Deactivating it hands focus
    /// to the next app; macOS before 14 has no such call, and there the window just hides.
    fn release_app_focus(app: &NSApplication) {
        use objc2::runtime::NSObjectProtocol;
        use objc2::sel;

        if app.respondsToSelector(sel!(deactivate)) {
            app.deactivate();
        }
    }

    /// Queues the toggle on the main thread, where the native window is looked up and used. Returns
    /// whether there was a window to toggle.
    pub(super) fn toggle(app: &AppHandle) -> bool {
        if app.get_webview_window(MAIN_WINDOW_LABEL).is_none() {
            return false;
        }
        let handle = app.clone();
        let queued = app.run_on_main_thread(move || {
            let Some(mtm) = MainThreadMarker::new() else {
                return;
            };
            let Some(window) = handle.get_webview_window(MAIN_WINDOW_LABEL) else {
                return;
            };
            let ns_window = match window.ns_window() {
                Ok(ns_window) => ns_window,
                Err(error) => {
                    log::warn!("no native window to use: {error}");
                    return;
                }
            };
            // SAFETY: the pointer belongs to the live main window and is only used on this thread, now.
            let ns_window = unsafe { &*(ns_window as *const NSWindow) };
            toggle_native_window(ns_window, &NSApplication::sharedApplication(mtm));
        });
        if let Err(error) = &queued {
            log::warn!("failed to reach the main thread: {error}");
        }
        queued.is_ok()
    }
}

#[tauri::command]
pub async fn desktop_get_toggle_hotkey(app: AppHandle) -> Result<ToggleHotkeyStatus, String> {
    let state = app.state::<DesktopToggleHotkeyState>();
    let registered = state.registered.lock().map_err(|error| error.to_string())?;
    Ok(registered.status.clone())
}

/// Saves the shortcut and whether it is switched on (`None` or blank clears the value), and
/// listens for it only while it is on. It is saved once the system accepted it, so a combination
/// another app owns is reported instead of silently kept.
#[tauri::command]
pub async fn desktop_set_toggle_hotkey(
    app: AppHandle,
    accelerator: Option<String>,
    enabled: bool,
) -> Result<ToggleHotkeyStatus, String> {
    let accelerator = accelerator
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let state = app.state::<DesktopToggleHotkeyState>();
    // One lock across register, save and rollback: two overlapping saves cannot interleave.
    let mut registered = state.registered.lock().map_err(|error| error.to_string())?;
    if registered.status.unavailable {
        return Err("system-wide shortcuts are not available in this session".to_string());
    }
    let system = SystemShortcuts(&app);
    let previous = (
        registered.status.accelerator.clone(),
        registered.status.enabled,
    );
    replace_shortcut(
        &system,
        &mut registered,
        active_accelerator(accelerator, enabled),
    )?;
    if let Err(error) = state.preferences.save(accelerator, enabled) {
        // Unsaved means gone after a restart: undo, so what is active is what is saved.
        let _ = replace_shortcut(
            &system,
            &mut registered,
            active_accelerator(previous.0.as_deref(), previous.1),
        );
        return Err(error);
    }
    registered.status.accelerator = accelerator.map(str::to_string);
    registered.status.enabled = enabled;
    registered.status.persistence_error = false;
    Ok(registered.status.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_window_the_person_is_looking_at_is_hidden() {
        assert_eq!(decide_toggle(true, true, false), ToggleAction::Hide);
        // Visible but behind another app: bring it forward instead of hiding it.
        assert_eq!(decide_toggle(true, false, false), ToggleAction::Show);
        assert_eq!(decide_toggle(false, false, false), ToggleAction::Show);
        assert_eq!(decide_toggle(true, true, true), ToggleAction::Show);
    }

    #[test]
    fn the_saved_accelerator_survives_a_restart_and_can_be_cleared() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("window-state/toggle-hotkey.json");
        let preferences = ToggleHotkeyPreferences::new(path.clone());
        assert_eq!(preferences.load(), LoadedToggleHotkey::default());

        preferences.save(Some("Alt+Space"), true).unwrap();
        let loaded = ToggleHotkeyPreferences::new(path.clone()).load();
        assert_eq!(loaded.accelerator.as_deref(), Some("Alt+Space"));
        assert!(loaded.enabled);

        // Switching it off keeps the saved shortcut.
        preferences.save(Some("Alt+Space"), false).unwrap();
        let loaded = ToggleHotkeyPreferences::new(path.clone()).load();
        assert_eq!(loaded.accelerator.as_deref(), Some("Alt+Space"));
        assert!(!loaded.enabled);

        preferences.save(None, false).unwrap();
        assert_eq!(
            ToggleHotkeyPreferences::new(path).load(),
            LoadedToggleHotkey::default()
        );
    }

    #[test]
    fn an_unreadable_file_means_no_shortcut_and_says_so() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("toggle-hotkey.json");
        fs::write(&path, b"not json").unwrap();
        assert_eq!(
            ToggleHotkeyPreferences::new(path).load(),
            LoadedToggleHotkey {
                unreadable: true,
                ..LoadedToggleHotkey::default()
            }
        );
    }

    #[test]
    fn a_shortcut_is_listened_for_only_while_it_is_switched_on() {
        assert_eq!(
            active_accelerator(Some("Alt+Space"), true),
            Some("Alt+Space")
        );
        assert_eq!(active_accelerator(Some("Alt+Space"), false), None);
        // On without a shortcut listens for nothing.
        assert_eq!(active_accelerator(None, true), None);
    }

    #[test]
    fn only_a_wayland_session_lacks_system_wide_shortcuts() {
        assert!(!global_shortcuts_available(true, Some("wayland")));
        assert!(!global_shortcuts_available(true, Some("Wayland")));
        assert!(global_shortcuts_available(true, Some("x11")));
        assert!(global_shortcuts_available(true, None));
        // The variable only describes a Linux session.
        assert!(global_shortcuts_available(false, Some("wayland")));
    }

    /// The system's shortcut table: a combination already registered, or owned by another app
    /// (`refused`), cannot be registered.
    #[derive(Default)]
    struct FakeShortcuts {
        active: std::cell::RefCell<Vec<Shortcut>>,
        refused: Vec<Shortcut>,
        /// Shortcuts the system fails to release.
        stuck: Vec<Shortcut>,
    }

    impl ShortcutRegistry for FakeShortcuts {
        fn register(&self, shortcut: Shortcut) -> Result<(), String> {
            let mut active = self.active.borrow_mut();
            if self.refused.contains(&shortcut) || active.contains(&shortcut) {
                return Err("already registered".to_string());
            }
            active.push(shortcut);
            Ok(())
        }

        fn unregister(&self, shortcut: Shortcut) -> Result<(), String> {
            if self.stuck.contains(&shortcut) {
                return Err("could not release".to_string());
            }
            self.active
                .borrow_mut()
                .retain(|active| *active != shortcut);
            Ok(())
        }
    }

    fn shortcut(accelerator: &str) -> Shortcut {
        accelerator.parse().unwrap()
    }

    fn nothing_registered() -> Registered {
        Registered {
            shortcut: None,
            status: ToggleHotkeyStatus::default(),
        }
    }

    #[test]
    fn a_refused_change_keeps_the_working_shortcut_and_its_status() {
        let system = FakeShortcuts {
            refused: vec![shortcut("Ctrl+Space")],
            ..FakeShortcuts::default()
        };
        let mut registered = nothing_registered();
        replace_shortcut(&system, &mut registered, Some("Alt+Space")).unwrap();

        assert!(replace_shortcut(&system, &mut registered, Some("Ctrl+Space")).is_err());

        assert_eq!(*system.active.borrow(), vec![shortcut("Alt+Space")]);
        assert_eq!(registered.shortcut, Some(shortcut("Alt+Space")));
        assert!(!registered.status.registration_failed);
    }

    #[test]
    fn a_change_releases_the_old_shortcut_and_clearing_releases_the_last() {
        let system = FakeShortcuts::default();
        let mut registered = nothing_registered();
        replace_shortcut(&system, &mut registered, Some("Alt+Space")).unwrap();

        replace_shortcut(&system, &mut registered, Some("Ctrl+Shift+H")).unwrap();
        assert_eq!(*system.active.borrow(), vec![shortcut("Ctrl+Shift+H")]);

        replace_shortcut(&system, &mut registered, None).unwrap();
        assert!(system.active.borrow().is_empty());
        assert_eq!(registered.shortcut, None);
    }

    #[test]
    fn setting_the_current_shortcut_again_succeeds() {
        let system = FakeShortcuts::default();
        let mut registered = nothing_registered();
        replace_shortcut(&system, &mut registered, Some("Alt+Space")).unwrap();

        replace_shortcut(&system, &mut registered, Some("Alt+Space")).unwrap();

        assert_eq!(*system.active.borrow(), vec![shortcut("Alt+Space")]);
    }

    #[test]
    fn an_unparsable_accelerator_changes_nothing() {
        let system = FakeShortcuts::default();
        let mut registered = nothing_registered();
        replace_shortcut(&system, &mut registered, Some("Alt+Space")).unwrap();

        assert!(replace_shortcut(&system, &mut registered, Some("Banana")).is_err());

        assert_eq!(*system.active.borrow(), vec![shortcut("Alt+Space")]);
    }

    #[test]
    fn a_failed_release_undoes_the_new_registration() {
        let system = FakeShortcuts {
            stuck: vec![shortcut("Alt+Space")],
            ..FakeShortcuts::default()
        };
        let mut registered = nothing_registered();
        replace_shortcut(&system, &mut registered, Some("Alt+Space")).unwrap();

        assert!(replace_shortcut(&system, &mut registered, Some("Ctrl+Shift+H")).is_err());

        assert_eq!(*system.active.borrow(), vec![shortcut("Alt+Space")]);
        assert_eq!(registered.shortcut, Some(shortcut("Alt+Space")));
    }
}
