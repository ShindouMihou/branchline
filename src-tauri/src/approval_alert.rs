use crate::{ai, review_attention, windows, Connector};
use std::sync::Mutex;
use tauri::{Emitter, Manager, WebviewWindow};

pub const LABEL: &str = "approval-alert";
const WIDTH: f64 = 410.;
const HEIGHT: f64 = 262.;
#[derive(Default)]
pub struct Alerts(Mutex<Queue>);
#[derive(Default)]
struct Queue {
    ids: Vec<String>,
    expanded: bool,
    reviewed: Option<ReviewedRequest>,
    displayed_id: Option<String>,
    returned_plan: Option<String>,
    paused_for_review: bool,
    ready: bool,
    idle_generation: u64,
    retiring: bool,
    last_window_retired: bool,
}

struct ReviewedRequest {
    id: String,
    digest: String,
    fingerprint: String,
    risks: Vec<String>,
}

impl Queue {
    fn set_expanded(&mut self, expanded: bool) {
        self.expanded = expanded;
        self.reviewed = None;
    }

    fn approve_expanded(&self, id: &str, digest: &str, fingerprint: Option<&str>, risks: &[String]) -> bool {
        self.expanded && self.should_show() && self.reviewed.as_ref().is_some_and(|reviewed|
            reviewed.id == id && reviewed.digest == digest
                && Some(reviewed.fingerprint.as_str()) == fingerprint && reviewed.risks == risks)
    }

    fn hide(&mut self, for_review: bool) {
        self.set_expanded(false);
        self.displayed_id = None;
        self.paused_for_review = for_review;
        self.returned_plan = None;
        if !for_review {
            self.ids.clear();
        }
    }

    fn enqueue(&mut self, id: &str, selected: bool) {
        if selected {
            self.set_expanded(false);
            self.displayed_id = None;
            self.returned_plan = Some(id.into());
        }
        self.paused_for_review = false;
        self.idle_generation = self.idle_generation.wrapping_add(1);
        if !self.ids.iter().any(|queued| queued == id) {
            self.ids.push(id.into());
        }
    }

    fn should_show(&self) -> bool {
        !self.paused_for_review && !self.ids.is_empty()
    }
}

fn verify(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == LABEL {
        Ok(())
    } else {
        Err("Expected the compact approval window.".into())
    }
}

pub fn foreground(app: &tauri::AppHandle) -> bool {
    #[cfg(target_os = "macos")]
    {
        let Some(main) = objc2::MainThreadMarker::new() else {
            return false;
        };
        if !objc2_app_kit::NSApplication::sharedApplication(main).isActive() {
            return false;
        }
    }
    app.webview_windows().iter().any(|(label, w)| {
        label != LABEL && w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false)
    })
}

// Size and anchor using the same work area, including its origin on secondary displays.
fn layout(window: &WebviewWindow, monitor: &tauri::Monitor, expanded: bool) -> Result<(), String> {
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let available = area.size.to_logical::<f64>(scale);
    let fit = |extent: f64, compact: f64| {
        let requested = if expanded {
            (extent / 2.).max(compact)
        } else {
            compact
        };
        requested.min((extent - 32.).max(1.))
    };
    let width = fit(available.width, WIDTH);
    let height = fit(available.height, HEIGHT);
    let size = tauri::LogicalSize::new(width, height).to_physical::<u32>(scale);
    let offset = (16. * scale).round() as u32;
    let x = area.position.x + area.size.width.saturating_sub(size.width + offset) as i32;
    let y = area.position.y + area.size.height.saturating_sub(size.height + offset) as i32;
    window.set_size(size).map_err(|e| e.to_string())?;
    window
        .set_position(tauri::PhysicalPosition::new(x, y))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_approval_alert_expanded(window: WebviewWindow, expanded: bool) -> Result<(), String> {
    verify(&window)?;
    let monitor = window
        .current_monitor()
        .map_err(|e| e.to_string())?
        .ok_or("Could not locate the alert display.")?;
    let state = window.state::<Alerts>();
    let mut queue = state.0.lock().map_err(|_| "Alert queue unavailable")?;
    if !queue.should_show() || !window.is_visible().map_err(|e| e.to_string())? {
        return Err("This alert is no longer visible.".into());
    }
    queue.set_expanded(false);
    layout(&window, &monitor, expanded)?;
    queue.set_expanded(expanded);
    Ok(())
}

fn show(window: &WebviewWindow) -> Result<(), String> {
    let app = window.app_handle();
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    if let Some(monitor) = monitor {
        layout(window, &monitor, false)?;
    }
    #[cfg(target_os = "macos")]
    {
        // Tauri show() calls makeKeyAndOrderFront; alerts must preserve the user's active app.
        let _main = objc2::MainThreadMarker::new().ok_or("Expected AppKit main thread")?;
        let native = window.ns_window().map_err(|e| e.to_string())?;
        unsafe {
            // ns_window is the owned Tauri window, accessed here on the AppKit main thread.
            let native = &*native.cast::<objc2_app_kit::NSWindow>();
            native.setOpaque(false);
            native.setBackgroundColor(Some(&objc2_app_kit::NSColor::clearColor()));
            if let Some(view) = native.contentView() {
                view.setWantsLayer(true);
                if let Some(layer) = view.layer() {
                    layer.setCornerRadius(14.);
                    layer.setMasksToBounds(true);
                }
            }
            native.invalidateShadow();
            native.orderFrontRegardless();
        }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    window.show().map_err(|e| e.to_string())
}

pub fn route(app: &tauri::AppHandle, id: &str) -> Result<(), String> {
    route_selected(app, id, false)
}

fn route_selected(app: &tauri::AppHandle, id: &str, selected: bool) -> Result<(), String> {
    let alerts = app.state::<Alerts>();
    let mut queue = alerts.0.lock().map_err(|_| "Alert queue unavailable")?;
    queue.enqueue(id, selected);
    if queue.retiring {
        return Ok(());
    }
    if let Some(window) = app.get_webview_window(LABEL) {
        let ready = queue.ready;
        drop(queue);
        app.emit_to(LABEL, "ai-alert-requested", id)
            .map_err(|e| e.to_string())?;
        if ready && !window.is_visible().unwrap_or(false) {
            show(&window)?;
        }
    } else {
        queue.ready = false;
        drop(queue);
        tauri::WebviewWindowBuilder::new(
            app,
            LABEL,
            tauri::WebviewUrl::App("approval-alert.html".into()),
        )
        .title("Branchline request")
        .inner_size(WIDTH, HEIGHT)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focusable(false)
        .focused(false)
        .accept_first_mouse(true)
        .visible(false)
        .build()
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn ready(window: &WebviewWindow) -> Result<(), String> {
    let state = window.state::<Alerts>();
    let mut q = state.0.lock().map_err(|_| "Alert queue unavailable")?;
    q.ready = true;
    q.set_expanded(false);
    if q.should_show() {
        show(window)?;
    }
    Ok(())
}

fn snapshot(
    app: &tauri::AppHandle,
    selected: Option<&str>,
) -> Result<ai::alert::AlertStatus, String> {
    let state = app.state::<Alerts>();
    let mut q = state.0.lock().map_err(|_| "Alert queue unavailable")?;
    if q.paused_for_review {
        return Ok(ai::alert::AlertStatus { pending: 0, plan: None });
    }
    let connector = app.state::<Connector>();
    let shared = connector.0.as_ref().map_err(Clone::clone)?;
    let b = shared.lock().map_err(|_| "Connector unavailable")?;
    let returned = q.returned_plan.clone();
    let status = b.alert_status(&mut q.ids, returned.as_deref().or(selected));
    q.displayed_id = status.plan.as_ref().map(|p| p.id.clone());
    if q.reviewed.as_ref().is_some_and(|reviewed|
        !status.plan.as_ref().is_some_and(|p| p.id == reviewed.id && p.digest == reviewed.digest)) {
        q.reviewed = None;
    }
    if status.plan.as_ref().map(|p| &p.id) != returned.as_ref() {
        q.returned_plan = None;
    }
    Ok(status)
}

#[tauri::command]
pub async fn approval_alert_status(
    window: WebviewWindow,
    plan_id: Option<String>,
) -> Result<ai::alert::AlertStatus, String> {
    verify(&window)?;
    tauri::async_runtime::spawn_blocking(move || snapshot(window.app_handle(), plan_id.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn approval_alert_summary(
    window: WebviewWindow,
    plan_id: String,
    digest: String,
) -> Result<ai::alert::AlertSummary, String> {
    verify(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let alerts = window.state::<Alerts>();
        let mut queue = alerts.0.lock().map_err(|_| "Alert queue unavailable")?;
        if !queue.expanded || queue.paused_for_review || queue.displayed_id.as_ref() != Some(&plan_id) {
            return Err("This request is no longer in the alert queue.".into());
        }
        let connector = window.state::<Connector>();
        let broker = connector
            .0
            .as_ref()
            .map_err(Clone::clone)?
            .lock()
            .map_err(|_| "Connector unavailable")?;
        let summary = broker.alert_summary(&plan_id, &digest)?;
        queue.reviewed = summary.review.as_ref().map(|review| ReviewedRequest {
            id: plan_id,
            digest,
            fingerprint: review.fingerprint.clone(),
            risks: review.risks.iter().map(|risk| risk.code.clone()).collect(),
        });
        Ok(summary)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn decide_approval_alert(
    window: WebviewWindow,
    plan_id: String,
    digest: String,
    approve: bool,
    expanded: Option<bool>,
) -> Result<(), String> {
    verify(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let plan = snapshot(window.app_handle(), Some(&plan_id))?
            .plan
            .filter(|p| p.id == plan_id && p.digest == digest)
            .ok_or("This alert changed. Review its current details.")?;
        let decision = if approve {
            if expanded.unwrap_or(false) {
                let state = window.state::<Alerts>();
                let queue = state.0.lock().map_err(|_| "Alert queue unavailable")?;
                if !queue.approve_expanded(&plan.id, &plan.digest, plan.review_fingerprint.as_deref(), &plan.risks) {
                    return Err("The expanded review changed. Reopen it before approving.".into());
                }
            } else if !plan.can_approve {
                return Err("Open the full request to review this command.".into());
            }
            ai::Native::Approve {
                plan_id,
                digest,
                through: plan.through,
                acknowledge: true,
                acknowledged_risks: plan.risks,
            }
        } else {
            ai::Native::Decline {
                plan_id,
                reason: None,
            }
        };
        let connector = window.state::<Connector>();
        ai::Broker::native(connector.0.as_ref().map_err(Clone::clone)?, decision).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn hide_for_review(app: &tauri::AppHandle) -> Result<(), String> {
    hide(app, false, true).map(|_| ())
}

fn hide(app: &tauri::AppHandle, only_if_empty: bool, for_review: bool) -> Result<bool, String> {
    let alerts = app.state::<Alerts>();
    let mut q = alerts.0.lock().map_err(|_| "Alert queue unavailable")?;
    if only_if_empty {
        if q.paused_for_review {
            return Ok(true);
        }
        let connector = app.state::<Connector>();
        let b = connector
            .0
            .as_ref()
            .map_err(Clone::clone)?
            .lock()
            .map_err(|_| "Connector unavailable")?;
        if b.alert_status(&mut q.ids, None).pending > 0 {
            return Ok(false);
        }
    }
    let schedule = q.should_show()
        || app
            .get_webview_window(LABEL)
            .is_some_and(|w| w.is_visible().unwrap_or(false));
    q.hide(for_review);
    if schedule {
        if let Some(w) = app.get_webview_window(LABEL) {
            w.hide().map_err(|e| e.to_string())?;
            let _ = app.emit_to(LABEL, "ai-alert-dismissed", ());
        }
        // Reuse the WebKit view during bursts, then release it once the queue stays idle.
        q.idle_generation = q.idle_generation.wrapping_add(1);
        let generation = q.idle_generation;
        let handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(3));
            let app = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                let alerts = app.state::<Alerts>();
                let Ok(mut q) = alerts.0.lock() else { return };
                if q.idle_generation != generation || q.should_show() || q.retiring {
                    return;
                }
                if let Some(w) = app.get_webview_window(LABEL) {
                    q.retiring = true;
                    q.last_window_retired = app.webview_windows().len() == 1;
                    drop(q);
                    if w.destroy().is_err() {
                        if let Ok(mut q) = alerts.0.lock() {
                            q.retiring = false;
                        }
                    }
                }
            });
        });
    }
    Ok(true)
}

#[tauri::command]
pub fn dismiss_approval_alert(
    window: WebviewWindow,
    only_if_empty: Option<bool>,
) -> Result<bool, String> {
    verify(&window)?;
    hide(window.app_handle(), only_if_empty.unwrap_or(false), false)
}

#[tauri::command]
pub fn open_approval_from_alert(window: WebviewWindow, plan_id: String) -> Result<(), String> {
    verify(&window)?;
    let app = window.app_handle();
    if snapshot(app, Some(&plan_id))?
        .plan
        .is_none_or(|p| p.id != plan_id)
    {
        return Err("This request is no longer waiting.".into());
    }
    review_attention::show_request(app, &plan_id, true)
}

#[tauri::command]
pub fn return_to_compact_alert(window: WebviewWindow, plan_id: String, digest: String) -> Result<(), String> {
    if window.label() != windows::APPROVAL {
        return Err("Expected the approval window.".into());
    }
    let app = window.app_handle();
    {
        let connector = app.state::<Connector>();
        let broker = connector.0.as_ref().map_err(Clone::clone)?.lock().map_err(|_| "Connector unavailable")?;
        let mut candidate = vec![plan_id.clone()];
        if broker.alert_status(&mut candidate, Some(&plan_id)).plan.is_none_or(|p| p.digest != digest) {
            return Err("This request changed or is no longer waiting.".into());
        }
    }
    route_selected(app, &plan_id, true)?;
    app.state::<windows::Windows>().dismiss_approval(app)
}

pub fn destroyed(app: &tauri::AppHandle) {
    let state = app.state::<Alerts>();
    let queued = if let Ok(mut q) = state.0.lock() {
        q.retiring = false;
        q.ready = false;
        q.set_expanded(false);
        if q.should_show() { q.ids.first().cloned() } else { None }
    } else {
        None
    };
    if let Some(id) = queued {
        let handle = app.clone();
        // Tauri removes the old label after its Destroyed event.
        tauri::async_runtime::spawn_blocking(move || {
            let app = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if let Err(e) = route(&app, &id) {
                    eprintln!("Could not restore queued alert: {e}");
                }
            });
        });
    }
}

impl Alerts {
    pub fn keep_broker_alive(&self) -> bool {
        self.0
            .lock()
            .map(|mut q| std::mem::take(&mut q.last_window_retired))
            .unwrap_or(false)
    }
}

#[cfg(test)]
mod tests {
    use super::{Queue, ReviewedRequest};

    #[test]
    fn expanded_approval_requires_the_delivered_review_in_the_current_window_mode() {
        let mut queue = Queue::default();
        queue.enqueue("a", false);
        queue.set_expanded(true);
        let valid = |q: &Queue| q.approve_expanded("a", "digest-a", Some("preview-a"), &["risk".into()]);
        assert!(!valid(&queue));
        let bind = |q: &mut Queue| {
            q.reviewed = Some(ReviewedRequest {
                id: "a".into(), digest: "digest-a".into(), fingerprint: "preview-a".into(),
                risks: vec!["risk".into()],
            });
        };
        bind(&mut queue);
        assert!(valid(&queue));
        assert!(!queue.approve_expanded("b", "digest-a", Some("preview-a"), &["risk".into()]));
        assert!(!queue.approve_expanded("a", "stale", Some("preview-a"), &["risk".into()]));
        assert!(!queue.approve_expanded("a", "digest-a", Some("changed"), &["risk".into()]));
        assert!(!queue.approve_expanded("a", "digest-a", Some("preview-a"), &[]));
        queue.enqueue("b", false);
        assert!(valid(&queue));
        queue.set_expanded(false);
        queue.set_expanded(true);
        assert!(!valid(&queue));
        bind(&mut queue);
        queue.hide(true);
        assert!(!valid(&queue));
        queue.enqueue("b", true);
        queue.set_expanded(true);
        assert!(!valid(&queue));
    }

    #[test]
    fn full_details_preserves_queued_requests_across_alert_retirement() {
        let mut queue = Queue::default();
        queue.enqueue("first", false);
        queue.enqueue("second", false);
        queue.hide(true);
        assert!(!queue.should_show());
        assert_eq!(queue.ids, ["first", "second"]);
        queue.enqueue("second", true);
        assert!(queue.should_show());
        assert_eq!(queue.ids, ["first", "second"]);
        assert_eq!(queue.returned_plan.as_deref(), Some("second"));
        queue.hide(false);
        assert!(queue.ids.is_empty());
        assert!(queue.returned_plan.is_none());
    }
}
