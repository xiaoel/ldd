use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

use tracing::{debug, trace};

use crate::events::EventBus;
use crate::models::{DragWakePayload, DropZone, HitRect};
use crate::platform::{PlatformAdapter, ISLAND_CANVAS_HEIGHT, ISLAND_CANVAS_WIDTH};

/// Default compact pill hit-box so the island is immediately interactive before the
/// frontend reports its first measured DOM rects.
pub const DEFAULT_COMPACT_HIT_RECT: HitRect = HitRect {
    x: (ISLAND_CANVAS_WIDTH - 222.0) / 2.0,
    y: 0.0,
    width: 222.0,
    height: 46.0,
};

/// Top-center hotzone (360 x 48 logical px) that wakes DRAG_MORPH when dragging from outside.
const DRAG_HOTZONE_HALF_WIDTH: f64 = 180.0;
const DRAG_HOTZONE_HEIGHT: f64 = 48.0;

/// Grace period after releasing mouse button during DRAG_MORPH so OS WM_DROPFILES / DragDrop
/// events are never dropped by premature cursor pass-through re-enabling.
const DROP_GRACE_DURATION: Duration = Duration::from_millis(200);

/// Consecutive miss frames required before flipping pass-through from false -> true.
const MISS_DEBOUNCE_FRAMES: u8 = 2;

/// Extended keep-alive zone while DRAG_MORPH is active (centered on 820x640 canvas).
const DRAG_KEEP_RECT: HitRect = HitRect {
    x: 60.0,
    y: 0.0,
    width: ISLAND_CANVAS_WIDTH - 120.0,
    height: 320.0,
};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PointerEvalResult {
    pub ignore_cursor: bool,
    pub drag_wake_active: bool,
    pub drag_wake_changed: bool,
    pub cursor_x: f64,
}

#[derive(Debug)]
pub struct DragTrackerState {
    pub prev_left_down: bool,
    pub drag_started_outside: bool,
    pub drag_wake_active: bool,
    pub drop_grace_until: Option<Instant>,
    pub miss_streak: u8,
    pub last_ignore_cursor: bool,
}

impl Default for DragTrackerState {
    fn default() -> Self {
        Self {
            prev_left_down: false,
            drag_started_outside: false,
            drag_wake_active: false,
            drop_grace_until: None,
            miss_streak: 0,
            last_ignore_cursor: true,
        }
    }
}

impl DragTrackerState {
    pub fn cancel_drop_grace(&mut self) {
        self.drop_grace_until = None;
    }

    pub fn evaluate_at(
        &mut self,
        rects: &[HitRect],
        local_x: f64,
        local_y: f64,
        left_down: bool,
        now: Instant,
    ) -> PointerEvalResult {
        let hit_any = hit_test_point(rects, local_x, local_y);

        // Detect rising edge of left mouse button to know whether drag originated outside the island.
        if left_down && !self.prev_left_down {
            self.drag_started_outside = !hit_any;
        } else if !left_down {
            self.drag_started_outside = false;
        }
        self.prev_left_down = left_down;

        let center_x = ISLAND_CANVAS_WIDTH / 2.0;
        let in_top_hotzone = local_x >= (center_x - DRAG_HOTZONE_HALF_WIDTH)
            && local_x <= (center_x + DRAG_HOTZONE_HALF_WIDTH)
            && (0.0..=DRAG_HOTZONE_HEIGHT).contains(&local_y);

        let prev_wake = self.drag_wake_active;

        if self.drag_wake_active {
            if !left_down {
                self.drag_wake_active = false;
                // Keep pass-through disabled briefly so native drop arrives safely.
                self.drop_grace_until = Some(now + DROP_GRACE_DURATION);
            } else if !DRAG_KEEP_RECT.contains(local_x, local_y) {
                self.drag_wake_active = false;
            }
        } else if left_down && self.drag_started_outside && in_top_hotzone {
            self.drag_wake_active = true;
            self.drop_grace_until = None;
        }

        if let Some(deadline) = self.drop_grace_until {
            if now >= deadline {
                self.drop_grace_until = None;
            }
        }
        let in_drop_grace = self.drop_grace_until.is_some();

        let wants_interactive = hit_any || self.drag_wake_active || in_drop_grace;
        let ignore_cursor = if wants_interactive {
            self.miss_streak = 0;
            false
        } else if !self.last_ignore_cursor {
            // 2-frame debounce when transitioning interactive -> click-through
            self.miss_streak = self.miss_streak.saturating_add(1);
            self.miss_streak >= MISS_DEBOUNCE_FRAMES
        } else {
            true
        };
        self.last_ignore_cursor = ignore_cursor;

        PointerEvalResult {
            ignore_cursor,
            drag_wake_active: self.drag_wake_active,
            drag_wake_changed: prev_wake != self.drag_wake_active,
            cursor_x: local_x.clamp(0.0, ISLAND_CANVAS_WIDTH),
        }
    }
}

pub fn hit_test_point(rects: &[HitRect], local_x: f64, local_y: f64) -> bool {
    rects.iter().any(|r| r.contains(local_x, local_y))
}

pub fn classify_drop_zone(local_x: f64) -> DropZone {
    if local_x < ISLAND_CANVAS_WIDTH / 2.0 {
        DropZone::Shelf
    } else {
        DropZone::Magic
    }
}

#[derive(Clone)]
pub struct HitTestController {
    rects: Arc<RwLock<Vec<HitRect>>>,
    ignoring_cursor: Arc<AtomicBool>,
    running: Arc<AtomicBool>,
    geometry_dirty: Arc<AtomicBool>,
    drop_grace_cancel: Arc<AtomicBool>,
    interaction_hidden: Arc<AtomicBool>,
    external_drag_active: Arc<AtomicBool>,
}

/// RAII guard that keeps the island click-through while a native OLE/AppKit
/// file drag-out session is in progress, so the transparent overlay canvas
/// never intercepts drop targets underneath.
pub struct ExternalDragGuard {
    external_drag_active: Arc<AtomicBool>,
}

impl Drop for ExternalDragGuard {
    fn drop(&mut self) {
        self.external_drag_active.store(false, Ordering::SeqCst);
    }
}

impl HitTestController {
    pub fn new() -> Self {
        Self {
            rects: Arc::new(RwLock::new(vec![DEFAULT_COMPACT_HIT_RECT])),
            ignoring_cursor: Arc::new(AtomicBool::new(false)),
            running: Arc::new(AtomicBool::new(false)),
            geometry_dirty: Arc::new(AtomicBool::new(true)),
            drop_grace_cancel: Arc::new(AtomicBool::new(false)),
            interaction_hidden: Arc::new(AtomicBool::new(false)),
            external_drag_active: Arc::new(AtomicBool::new(false)),
        }
    }

    /// Marks an outbound drag session as active and immediately forces cursor
    /// pass-through on the island window until the returned guard is dropped.
    pub fn begin_external_drag(&self, window: &tauri::WebviewWindow) -> ExternalDragGuard {
        self.external_drag_active.store(true, Ordering::SeqCst);
        if window.set_ignore_cursor_events(true).is_ok() {
            self.ignoring_cursor.store(true, Ordering::Relaxed);
        }
        ExternalDragGuard {
            external_drag_active: Arc::clone(&self.external_drag_active),
        }
    }

    #[allow(dead_code)]
    pub fn external_drag_active(&self) -> bool {
        self.external_drag_active.load(Ordering::SeqCst)
    }

    /// While hidden (e.g. fullscreen auto-avoidance), the polling loop forces click-through
    /// and suppresses hit-testing/drag-wake until this is cleared.
    pub fn set_interaction_hidden(&self, hidden: bool) {
        self.interaction_hidden.store(hidden, Ordering::SeqCst);
    }

    #[allow(dead_code)]
    pub fn interaction_hidden(&self) -> bool {
        self.interaction_hidden.load(Ordering::SeqCst)
    }

    pub fn update_rects(&self, rects: Vec<HitRect>) {
        if let Ok(mut guard) = self.rects.write() {
            *guard = if rects.is_empty() {
                vec![DEFAULT_COMPACT_HIT_RECT]
            } else {
                rects
            };
        }
    }

    pub fn invalidate_geometry_cache(&self) {
        self.geometry_dirty.store(true, Ordering::SeqCst);
    }

    pub fn notify_native_drop_completed(&self) {
        self.drop_grace_cancel.store(true, Ordering::SeqCst);
    }

    #[allow(dead_code)]
    pub fn current_rects(&self) -> Vec<HitRect> {
        self.rects
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| vec![DEFAULT_COMPACT_HIT_RECT])
    }

    pub fn start_polling(
        &self,
        window: tauri::WebviewWindow,
        platform: Arc<dyn PlatformAdapter>,
        events: EventBus,
    ) {
        if self.running.swap(true, Ordering::SeqCst) {
            return;
        }

        // Only engage automatic click-through if the platform supports global cursor queries
        // (avoids permanently locking platforms whose cursor hook is not yet linked).
        if platform.get_cursor_position().is_none() {
            debug!("Global cursor query unavailable on this platform; skipping click-through lock");
            return;
        }

        let rects = Arc::clone(&self.rects);
        let ignoring_cursor = Arc::clone(&self.ignoring_cursor);
        let running = Arc::clone(&self.running);
        let geometry_dirty = Arc::clone(&self.geometry_dirty);
        let drop_grace_cancel = Arc::clone(&self.drop_grace_cancel);
        let interaction_hidden = Arc::clone(&self.interaction_hidden);
        let external_drag_active = Arc::clone(&self.external_drag_active);

        if window.set_ignore_cursor_events(true).is_ok() {
            ignoring_cursor.store(true, Ordering::Relaxed);
        }

        std::thread::Builder::new()
            .name("island-hit-test".to_string())
            .spawn(move || {
                let mut tracker = DragTrackerState::default();
                let mut cached_origin = (0.0_f64, 0.0_f64);
                let mut cached_scale = 1.0_f64;
                let mut frame_counter: u64 = 0;
                let mut suppressed_latched = false;

                while running.load(Ordering::Relaxed) {
                    // Pause polling while the island window is hidden from the tray
                    if !window.is_visible().unwrap_or(true) {
                        std::thread::sleep(Duration::from_millis(100));
                        continue;
                    }

                    let hidden = interaction_hidden.load(Ordering::SeqCst);
                    let ext_drag = external_drag_active.load(Ordering::SeqCst);
                    if hidden || ext_drag {
                        // Force click-through only on the transition, then stay latched.
                        if !ignoring_cursor.load(Ordering::Relaxed)
                            && window.set_ignore_cursor_events(true).is_ok()
                        {
                            ignoring_cursor.store(true, Ordering::Relaxed);
                            trace!(
                                hidden,
                                ext_drag,
                                "Hit-test suppressed: forced cursor pass-through"
                            );
                        }
                        // Cancel any active drag-wake exactly once with a final `false`.
                        if tracker.drag_wake_active {
                            events.emit_drag_wake(DragWakePayload {
                                active: false,
                                cursor_x: ISLAND_CANVAS_WIDTH / 2.0,
                            });
                        }
                        if !suppressed_latched {
                            tracker = DragTrackerState::default();
                            tracker.last_ignore_cursor = true;
                            suppressed_latched = true;
                        }
                        let sleep_ms = if ext_drag { 33 } else { 100 };
                        std::thread::sleep(Duration::from_millis(sleep_ms));
                        continue;
                    }
                    suppressed_latched = false;

                    if frame_counter.is_multiple_of(20)
                        || geometry_dirty.swap(false, Ordering::SeqCst)
                    {
                        if let Ok(scale) = window.scale_factor() {
                            cached_scale = scale.max(0.5);
                        }
                        if let Ok(pos) = window.outer_position() {
                            cached_origin = (
                                pos.x as f64 / cached_scale,
                                pos.y as f64 / cached_scale,
                            );
                        }
                    }
                    frame_counter = frame_counter.wrapping_add(1);

                    if drop_grace_cancel.swap(false, Ordering::SeqCst) {
                        tracker.cancel_drop_grace();
                    }

                    let mut near_top_band = false;

                    if let Some((phys_x, phys_y)) = platform.get_cursor_position() {
                        let logical_x = phys_x as f64 / cached_scale;
                        let logical_y = phys_y as f64 / cached_scale;
                        let local_x = logical_x - cached_origin.0;
                        let local_y = logical_y - cached_origin.1;

                        near_top_band = (-24.0..=(ISLAND_CANVAS_HEIGHT + 40.0)).contains(&local_y);
                        let left_down = platform.is_left_mouse_button_down();

                        let current_rects = rects
                            .read()
                            .map(|g| g.clone())
                            .unwrap_or_else(|_| vec![DEFAULT_COMPACT_HIT_RECT]);

                        let eval = tracker.evaluate_at(
                            &current_rects,
                            local_x,
                            local_y,
                            left_down,
                            Instant::now(),
                        );

                        let prev_ignore = ignoring_cursor.load(Ordering::Relaxed);
                        if eval.ignore_cursor != prev_ignore
                            && window.set_ignore_cursor_events(eval.ignore_cursor).is_ok()
                        {
                            ignoring_cursor.store(eval.ignore_cursor, Ordering::Relaxed);
                            trace!(ignore = eval.ignore_cursor, "Flipped cursor pass-through");
                        }

                        if eval.drag_wake_changed {
                            debug!(
                                active = eval.drag_wake_active,
                                cursor_x = eval.cursor_x,
                                "Emitting drag-wake transition"
                            );
                            events.emit_drag_wake(DragWakePayload {
                                active: eval.drag_wake_active,
                                cursor_x: eval.cursor_x,
                            });
                        }
                    }

                    let sleep_ms = if near_top_band { 16 } else { 33 };
                    std::thread::sleep(Duration::from_millis(sleep_ms));
                }
            })
            .ok();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hit_test_matches_inside_and_rejects_outside() {
        let rects = vec![HitRect {
            x: 270.0,
            y: 6.0,
            width: 220.0,
            height: 36.0,
        }];
        assert!(hit_test_point(&rects, 380.0, 20.0));
        assert!(hit_test_point(&rects, 270.0, 6.0));
        assert!(!hit_test_point(&rects, 100.0, 20.0));
        assert!(!hit_test_point(&rects, 380.0, 80.0));
    }

    #[test]
    fn drag_wake_honors_drop_grace_and_miss_debounce() {
        let rects = vec![DEFAULT_COMPACT_HIT_RECT];
        let mut tracker = DragTrackerState::default();
        let t0 = Instant::now();

        // Press mouse button outside the island
        let e1 = tracker.evaluate_at(&rects, 50.0, 300.0, true, t0);
        assert!(e1.ignore_cursor);
        assert!(!e1.drag_wake_active);

        // Drag into top-center hotzone -> wakes DRAG_MORPH and disables pass-through
        let e2 = tracker.evaluate_at(&rects, 240.0, 24.0, true, t0 + Duration::from_millis(16));
        assert!(!e2.ignore_cursor);
        assert!(e2.drag_wake_active);
        assert!(e2.drag_wake_changed);

        // Release mouse button -> drag_wake ends, but 200ms drop grace keeps ignore_cursor = false
        let t_release = t0 + Duration::from_millis(50);
        let e3 = tracker.evaluate_at(&rects, 420.0, 150.0, false, t_release);
        assert!(!e3.drag_wake_active);
        assert!(e3.drag_wake_changed);
        assert!(!e3.ignore_cursor);

        // Still inside 200ms grace window -> stays non-pass-through
        let e4 = tracker.evaluate_at(
            &rects,
            420.0,
            150.0,
            false,
            t_release + Duration::from_millis(100),
        );
        assert!(!e4.ignore_cursor);

        // After 200ms grace expires: 1st miss frame debounced, 2nd miss frame restores pass-through
        let e5 = tracker.evaluate_at(
            &rects,
            420.0,
            150.0,
            false,
            t_release + Duration::from_millis(210),
        );
        assert!(!e5.ignore_cursor);
        let e6 = tracker.evaluate_at(
            &rects,
            420.0,
            150.0,
            false,
            t_release + Duration::from_millis(226),
        );
        assert!(e6.ignore_cursor);
    }

    #[test]
    fn clicking_inside_island_does_not_trigger_drag_wake() {
        let rects = vec![DEFAULT_COMPACT_HIT_RECT];
        let mut tracker = DragTrackerState::default();
        let t0 = Instant::now();

        let e1 = tracker.evaluate_at(&rects, ISLAND_CANVAS_WIDTH / 2.0, 20.0, true, t0);
        assert!(!e1.ignore_cursor);
        assert!(!e1.drag_wake_active);
        assert!(!e1.drag_wake_changed);
    }

    #[test]
    fn interaction_hidden_flag_defaults_false_and_toggles() {
        let controller = HitTestController::new();
        assert!(!controller.interaction_hidden());

        controller.set_interaction_hidden(true);
        assert!(controller.interaction_hidden());

        controller.set_interaction_hidden(false);
        assert!(!controller.interaction_hidden());

        // Default hit rect fallback must remain intact for normal interactive mode.
        assert_eq!(controller.current_rects(), vec![DEFAULT_COMPACT_HIT_RECT]);
    }

    #[test]
    fn drop_zone_splits_canvas_left_shelf_right_magic() {
        let half = ISLAND_CANVAS_WIDTH / 2.0;
        assert_eq!(classify_drop_zone(180.0), DropZone::Shelf);
        assert_eq!(classify_drop_zone(half - 0.1), DropZone::Shelf);
        assert_eq!(classify_drop_zone(half), DropZone::Magic);
        assert_eq!(classify_drop_zone(600.0), DropZone::Magic);
    }

    #[test]
    fn external_drag_guard_sets_and_restores_flag() {
        let controller = HitTestController::new();
        assert!(!controller.external_drag_active());

        controller.external_drag_active.store(true, Ordering::SeqCst);
        let guard = ExternalDragGuard {
            external_drag_active: Arc::clone(&controller.external_drag_active),
        };
        assert!(controller.external_drag_active());
        drop(guard);
        assert!(!controller.external_drag_active());
    }
}
