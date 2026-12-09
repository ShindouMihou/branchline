use crate::{approval_alert, windows};
use std::sync::atomic::{AtomicI32, Ordering};
use tauri::{Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

pub struct Attention {
    next_notification: AtomicI32,
}
impl Default for Attention {
    fn default() -> Self {
        Self {
            next_notification: AtomicI32::new(1),
        }
    }
}

pub fn install(app: &tauri::AppHandle) -> Result<(), String> {
    let handle = app.clone();
    app.notification()
        .on_action(move |action| {
            if action.action_id() != "tap" {
                return;
            }
            let Some(id) = action
                .notification()
                .and_then(|notification| notification.extra().get("branchlinePlanId"))
                .and_then(|value| value.as_str())
                .map(str::to_owned)
            else {
                return;
            };
            let app = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if let Err(error) = show_request(&app, &id, true) {
                    eprintln!("Could not open the notification's request: {error}");
                }
            });
        })
        .map_err(|error| error.to_string())
}

pub fn show_request(app: &tauri::AppHandle, id: &str, select: bool) -> Result<(), String> {
    app.state::<windows::Windows>()
        .show_approval(app, id, select)?;
    approval_alert::hide_for_review(app)?;
    let event = if select {
        "ai-review-selected"
    } else {
        "ai-review-requested"
    };
    app.emit_to(windows::APPROVAL, event, id)
        .map_err(|error| error.to_string())
}

pub fn dispatch(app: &tauri::AppHandle, id: &str, auto_open: bool, notifications: bool) {
    if auto_open {
        let result = if approval_alert::foreground(app) { show_request(app, id, false) } else { approval_alert::route(app,id) };
        match result {
            Ok(()) => return,
            Err(error) => eprintln!("Could not present the AI request: {error}"),
        }
    }
    if notifications {
        let notification_id = app
            .state::<Attention>()
            .next_notification
            .fetch_add(1, Ordering::Relaxed);
        if let Err(error) = app
            .notification()
            .builder()
            .id(notification_id)
            .title("AI request ready to review")
            .body("Open Branchline to approve or deny. Nothing runs automatically.")
            .extra("branchlinePlanId", id)
            .show()
        {
            eprintln!("Could not prepare the AI request notification: {error}");
        }
    }
}
