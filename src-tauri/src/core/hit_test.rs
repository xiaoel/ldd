use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use tracing::{debug, trace};

use crate::core::mcp::McpService;
use crate::core::storage::Storage;
use crate::events::EventBus;
use crate::models::{
    DockEdge, DragWakePayload, DropZone, HitRect, IslandDragPreviewPayload,
};
use crate::platform::{
    compute_canvas_placement, snap_cursor_to_dock, PlatformAdapter, ISLAND_CANVAS_HEIGHT,
    ISLAND_CANVAS_WIDTH,
};

/// Default compact pill hit-box so the island is immediately interactive before the
/// frontend reports its first measured DOM rects.
pub const DEFAULT_COMPACT_HIT_RECT: HitRect = HitRect {
    x: (ISLAND_CANVAS_WIDTH - 222.0) / 2.0,
    y: 0.0,
    width: 222.0,
    height: 46.0,
};

/// Tight padding around active capsule bounding box for external drag-wake hotzone.
const DRAG_HOTZONE_EXPAND_PX: f64 = 16.0;

/// Minimum pointer travel (logical px) after pressing outside before external drag-wake engages.
/// Prevents stationary stray clicks beside the pill from waking DRAG_MORPH.
const DRAG_WAKE_MIN_DISTANCE_PX: f64 = 18.0;

/// Grace period after releasing mouse button during DRAG_MORPH so OS WM_DROPFILES / DragDrop
/// events are never dropped by premature cursor pass-through re-enabling.
const DROP_GRACE_DURATION: Duration = Duration::from_millis(200);

/// Consecutive miss frames required before flipping pass-through from false -> true.
/// Set to 1 so leaving the capsule restores click-through immediately with zero trailing lag.
const MISS_DEBOUNCE_FRAMES: u8 = 1;

#[derive(Debug, Clone, Copy)]
pub struct DockRuntimeState {
    pub dock_edge: DockEdge,
    pub dock_position_ratio: f64,
    pub anchor_local_x: f64,
    pub anchor_local_y: f64,
    pub top_center_override: bool,
}

impl Default for DockRuntimeState {
    fn default() -> Self {
        Self {
            dock_edge: DockEdge::Top,
            dock_position_ratio: 0.5,
            anchor_local_x: ISLAND_CANVAS_WIDTH / 2.0,
            anchor_local_y: 24.0,
            top_center_override: false,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct MonitorBounds {
    mon_x: f64,
    mon_y: f64,
    screen_w: f64,
    screen_h: f64,
    safe_top: f64,
    safe_bottom: f64,
    scale_factor: f64,
}

struct RepositionDragSession {
    grab_local_x: f64,
    grab_local_y: f64,
    monitor_bounds: Option<MonitorBounds>,
    last_moved_phys: Option<(i32, i32)>,
    last_preview: Option<(DockEdge, f64)>,
}

pub fn default_compact_hit_rect_for_dock(
    dock_edge: DockEdge,
    anchor_local_x: f64,
    anchor_local_y: f64,
) -> HitRect {
    match dock_edge {
        DockEdge::Top => {
            let w = 222.0;
            let x = (anchor_local_x - w / 2.0).clamp(0.0, ISLAND_CANVAS_WIDTH - w);
            HitRect {
                x,
                y: 0.0,
                width: w,
                height: 46.0,
            }
        }
        DockEdge::Left => {
            let h = 136.0;
            let y = (anchor_local_y - h / 2.0).clamp(0.0, ISLAND_CANVAS_HEIGHT - h);
            HitRect {
                x: 0.0,
                y,
                width: 46.0,
                height: h,
            }
        }
        DockEdge::Right => {
            let h = 136.0;
            let y = (anchor_local_y - h / 2.0).clamp(0.0, ISLAND_CANVAS_HEIGHT - h);
            HitRect {
                x: ISLAND_CANVAS_WIDTH - 46.0,
                y,
                width: 46.0,
                height: h,
            }
        }
    }
}

pub fn compute_drag_hotzone(
    rects: &[HitRect],
    dock_edge: DockEdge,
    anchor_local_x: f64,
    anchor_local_y: f64,
) -> HitRect {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_r = f64::NEG_INFINITY;
    let mut max_b = f64::NEG_INFINITY;

    for r in rects {
        if r.width > 1.0 && r.height > 1.0 {
            min_x = min_x.min(r.x);
            min_y = min_y.min(r.y);
            max_r = max_r.max(r.x + r.width);
            max_b = max_b.max(r.y + r.height);
        }
    }

    if !min_x.is_finite() {
        let fb = default_compact_hit_rect_for_dock(dock_edge, anchor_local_x, anchor_local_y);
        min_x = fb.x;
        min_y = fb.y;
        max_r = fb.x + fb.width;
        max_b = fb.y + fb.height;
    }

    let mut x = (min_x - DRAG_HOTZONE_EXPAND_PX).max(0.0);
    let mut y = (min_y - DRAG_HOTZONE_EXPAND_PX).max(0.0);
    let mut right = (max_r + DRAG_HOTZONE_EXPAND_PX).min(ISLAND_CANVAS_WIDTH);
    let bottom = (max_b + DRAG_HOTZONE_EXPAND_PX).min(ISLAND_CANVAS_HEIGHT);

    match dock_edge {
        DockEdge::Top => y = 0.0,
        DockEdge::Left => x = 0.0,
        DockEdge::Right => right = ISLAND_CANVAS_WIDTH,
    }

    HitRect {
        x,
        y,
        width: (right - x).max(0.0),
        height: (bottom - y).max(0.0),
    }
}

pub fn compute_drag_keep_rect(
    dock_edge: DockEdge,
    anchor_local_x: f64,
    anchor_local_y: f64,
) -> HitRect {
    match dock_edge {
        DockEdge::Top => {
            let panel_left = (anchor_local_x - 280.0).clamp(8.0, ISLAND_CANVAS_WIDTH - 568.0);
            let x = (panel_left - 24.0).max(0.0);
            let right = (panel_left + 560.0 + 24.0).min(ISLAND_CANVAS_WIDTH);
            HitRect {
                x,
                y: 0.0,
                width: (right - x).max(0.0),
                height: 300.0_f64.min(ISLAND_CANVAS_HEIGHT),
            }
        }
        DockEdge::Left => {
            let panel_top = (anchor_local_y - 98.0).clamp(8.0, ISLAND_CANVAS_HEIGHT - 204.0);
            let y = (panel_top - 32.0).max(0.0);
            let bottom = (panel_top + 220.0).min(ISLAND_CANVAS_HEIGHT);
            HitRect {
                x: 0.0,
                y,
                width: 600.0_f64.min(ISLAND_CANVAS_WIDTH),
                height: (bottom - y).max(0.0),
            }
        }
        DockEdge::Right => {
            let panel_top = (anchor_local_y - 98.0).clamp(8.0, ISLAND_CANVAS_HEIGHT - 204.0);
            let y = (panel_top - 32.0).max(0.0);
            let bottom = (panel_top + 220.0).min(ISLAND_CANVAS_HEIGHT);
            let x = (ISLAND_CANVAS_WIDTH - 600.0).max(0.0);
            HitRect {
                x,
                y,
                width: (ISLAND_CANVAS_WIDTH - x).max(0.0),
                height: (bottom - y).max(0.0),
            }
        }
    }
}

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
    pub press_origin: Option<(f64, f64)>,
    pub press_started_inside_hit: bool,
    pub press_started_outside_hotzone: bool,
    pub drag_wake_active: bool,
    pub drop_grace_until: Option<Instant>,
    pub miss_streak: u8,
    pub last_ignore_cursor: bool,
}

impl Default for DragTrackerState {
    fn default() -> Self {
        Self {
            prev_left_down: false,
            press_origin: None,
            press_started_inside_hit: false,
            press_started_outside_hotzone: false,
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

    #[allow(clippy::too_many_arguments)]
    pub fn evaluate_at(
        &mut self,
        rects: &[HitRect],
        dock_edge: DockEdge,
        anchor_local_x: f64,
        anchor_local_y: f64,
        local_x: f64,
        local_y: f64,
        left_down: bool,
        now: Instant,
    ) -> PointerEvalResult {
        let hit_any = hit_test_point(rects, local_x, local_y);
        let hotzone = compute_drag_hotzone(rects, dock_edge, anchor_local_x, anchor_local_y);

        // Rising edge: track whether press started inside capsule (keep interactive while dragging)
        // or cleanly outside both capsule and hotzone (eligible for external drag-wake).
        if left_down && !self.prev_left_down {
            self.press_origin = Some((local_x, local_y));
            self.press_started_inside_hit = hit_any;
            self.press_started_outside_hotzone = !hit_any && !hotzone.contains(local_x, local_y);
        } else if !left_down {
            self.press_origin = None;
            self.press_started_inside_hit = false;
            self.press_started_outside_hotzone = false;
        }
        self.prev_left_down = left_down;

        let dragged_far_enough = self
            .press_origin
            .map(|(ox, oy)| (local_x - ox).hypot(local_y - oy) >= DRAG_WAKE_MIN_DISTANCE_PX)
            .unwrap_or(false);

        let in_hotzone = hotzone.contains(local_x, local_y);
        let prev_wake = self.drag_wake_active;

        if self.drag_wake_active {
            if !left_down {
                self.drag_wake_active = false;
                // Keep pass-through disabled briefly so native drop arrives safely.
                self.drop_grace_until = Some(now + DROP_GRACE_DURATION);
            } else if !compute_drag_keep_rect(dock_edge, anchor_local_x, anchor_local_y)
                .contains(local_x, local_y)
            {
                self.drag_wake_active = false;
            }
        } else if left_down && self.press_started_outside_hotzone && dragged_far_enough && in_hotzone
        {
            self.drag_wake_active = true;
            self.drop_grace_until = None;
        }

        if let Some(deadline) = self.drop_grace_until {
            if now >= deadline {
                self.drop_grace_until = None;
            }
        }
        let in_drop_grace = self.drop_grace_until.is_some();

        let wants_interactive = hit_any
            || (left_down && self.press_started_inside_hit)
            || self.drag_wake_active
            || in_drop_grace;
        let ignore_cursor = if wants_interactive {
            self.miss_streak = 0;
            false
        } else if !self.last_ignore_cursor {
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

#[allow(dead_code)]
pub fn classify_drop_zone(local_x: f64) -> DropZone {
    if local_x < ISLAND_CANVAS_WIDTH / 2.0 {
        DropZone::Shelf
    } else {
        DropZone::Magic
    }
}

pub fn classify_drop_zone_for_dock(
    local_x: f64,
    dock_edge: DockEdge,
    anchor_local_x: f64,
) -> DropZone {
    let panel_left = match dock_edge {
        DockEdge::Top => (anchor_local_x - 280.0).clamp(8.0, ISLAND_CANVAS_WIDTH - 568.0),
        DockEdge::Left => 8.0,
        DockEdge::Right => ISLAND_CANVAS_WIDTH - 8.0 - 560.0,
    };
    let split_mid_x = panel_left + 280.0;
    if local_x < split_mid_x {
        DropZone::Shelf
    } else {
        DropZone::Magic
    }
}

#[derive(Clone)]
pub struct HitTestController {
    rects: Arc<RwLock<Vec<HitRect>>>,
    dock_state: Arc<RwLock<DockRuntimeState>>,
    reposition_drag: Arc<Mutex<Option<RepositionDragSession>>>,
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
            dock_state: Arc::new(RwLock::new(DockRuntimeState::default())),
            reposition_drag: Arc::new(Mutex::new(None)),
            ignoring_cursor: Arc::new(AtomicBool::new(false)),
            running: Arc::new(AtomicBool::new(false)),
            geometry_dirty: Arc::new(AtomicBool::new(true)),
            drop_grace_cancel: Arc::new(AtomicBool::new(false)),
            interaction_hidden: Arc::new(AtomicBool::new(false)),
            external_drag_active: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn set_dock_state(
        &self,
        dock_edge: DockEdge,
        dock_position_ratio: f64,
        anchor_local_x: f64,
        anchor_local_y: f64,
    ) {
        if let Ok(mut guard) = self.dock_state.write() {
            guard.dock_edge = dock_edge;
            guard.dock_position_ratio = dock_position_ratio;
            guard.anchor_local_x = anchor_local_x;
            guard.anchor_local_y = anchor_local_y;
        }
        self.geometry_dirty.store(true, Ordering::SeqCst);
    }

    pub fn set_top_center_override(&self, active: bool) {
        if let Ok(mut guard) = self.dock_state.write() {
            guard.top_center_override = active;
        }
        self.geometry_dirty.store(true, Ordering::SeqCst);
    }

    pub fn effective_dock(&self, saved_edge: DockEdge, saved_ratio: f64) -> (DockEdge, f64) {
        let override_active = self
            .dock_state
            .read()
            .map(|g| g.top_center_override)
            .unwrap_or(false);
        if override_active && saved_edge != DockEdge::Top {
            (DockEdge::Top, 0.5)
        } else {
            (saved_edge, saved_ratio)
        }
    }

    pub fn classify_drop_zone(&self, local_x: f64) -> DropZone {
        let state = self
            .dock_state
            .read()
            .map(|g| *g)
            .unwrap_or_default();
        classify_drop_zone_for_dock(local_x, state.dock_edge, state.anchor_local_x)
    }

    pub fn start_reposition_drag(&self, grab_local_x: f64, grab_local_y: f64) {
        if let Ok(mut guard) = self.reposition_drag.lock() {
            *guard = Some(RepositionDragSession {
                grab_local_x: if grab_local_x.is_finite() {
                    grab_local_x.clamp(0.0, ISLAND_CANVAS_WIDTH)
                } else {
                    ISLAND_CANVAS_WIDTH / 2.0
                },
                grab_local_y: if grab_local_y.is_finite() {
                    grab_local_y.clamp(0.0, ISLAND_CANVAS_HEIGHT)
                } else {
                    24.0
                },
                monitor_bounds: None,
                last_moved_phys: None,
                last_preview: None,
            });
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
        let dock = self
            .dock_state
            .read()
            .map(|g| *g)
            .unwrap_or_default();
        if let Ok(mut guard) = self.rects.write() {
            *guard = if rects.is_empty() {
                vec![default_compact_hit_rect_for_dock(
                    dock.dock_edge,
                    dock.anchor_local_x,
                    dock.anchor_local_y,
                )]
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
        storage: Storage,
        mcp: McpService,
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
        let dock_state = Arc::clone(&self.dock_state);
        let reposition_drag = Arc::clone(&self.reposition_drag);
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
                        if let Ok(mut drag_guard) = reposition_drag.lock() {
                            if drag_guard.take().is_some() {
                                let d = dock_state.read().map(|g| *g).unwrap_or_default();
                                events.emit_island_drag_preview(IslandDragPreviewPayload {
                                    active: false,
                                    target_edge: d.dock_edge,
                                    target_ratio: d.dock_position_ratio,
                                });
                            }
                        }
                        std::thread::sleep(Duration::from_millis(100));
                        continue;
                    }

                    // Active 120Hz island reposition drag takes precedence over normal hit-testing.
                    let active_drag_session = reposition_drag
                        .lock()
                        .ok()
                        .and_then(|mut g| g.take());
                    if let Some(mut session) = active_drag_session {
                        if ignoring_cursor.load(Ordering::Relaxed)
                            && window.set_ignore_cursor_events(false).is_ok()
                        {
                            ignoring_cursor.store(false, Ordering::Relaxed);
                        }
                        if tracker.drag_wake_active {
                            tracker.drag_wake_active = false;
                            events.emit_drag_wake(DragWakePayload {
                                active: false,
                                cursor_x: ISLAND_CANVAS_WIDTH / 2.0,
                            });
                        }

                        if session.monitor_bounds.is_none() {
                            let settings = storage.load_settings();
                            session.monitor_bounds = Some(resolve_monitor_bounds(
                                &window,
                                &*platform,
                                settings.layout.display_index,
                                settings.layout.top_offset_px,
                                settings.layout.dock_edge,
                                settings.layout.dock_position_ratio,
                            ));
                        }
                        let bounds = session.monitor_bounds.unwrap();
                        cached_scale = bounds.scale_factor;

                        if let Some((phys_x, phys_y)) = platform.get_cursor_position() {
                            let logical_x = phys_x as f64 / cached_scale;
                            let logical_y = phys_y as f64 / cached_scale;
                            let left_down = platform.is_left_mouse_button_down();

                            if left_down {
                                let target_origin_x = logical_x - session.grab_local_x;
                                let target_origin_y = logical_y - session.grab_local_y;
                                let target_phys = (
                                    (target_origin_x * cached_scale).round() as i32,
                                    (target_origin_y * cached_scale).round() as i32,
                                );
                                if session.last_moved_phys != Some(target_phys)
                                    && platform
                                        .move_island_window_logical(
                                            &window,
                                            target_origin_x,
                                            target_origin_y,
                                            cached_scale,
                                        )
                                        .is_ok()
                                {
                                    session.last_moved_phys = Some(target_phys);
                                    cached_origin = (target_origin_x, target_origin_y);
                                }

                                let (target_edge, target_ratio) = snap_cursor_to_dock(
                                    logical_x,
                                    logical_y,
                                    bounds.mon_x,
                                    bounds.mon_y,
                                    bounds.screen_w,
                                    bounds.screen_h,
                                    bounds.safe_top,
                                    bounds.safe_bottom,
                                );
                                let q_ratio = (target_ratio * 200.0).round() / 200.0;
                                if session.last_preview != Some((target_edge, q_ratio)) {
                                    session.last_preview = Some((target_edge, q_ratio));
                                    events.emit_island_drag_preview(IslandDragPreviewPayload {
                                        active: true,
                                        target_edge,
                                        target_ratio,
                                    });
                                }

                                if let Ok(mut guard) = reposition_drag.lock() {
                                    if guard.is_none() {
                                        *guard = Some(session);
                                    }
                                }
                                std::thread::sleep(Duration::from_millis(8));
                                continue;
                            }

                            // Mouse button released: snap to final edge, persist & refresh window.
                            let (final_edge, final_ratio) = snap_cursor_to_dock(
                                logical_x,
                                logical_y,
                                bounds.mon_x,
                                bounds.mon_y,
                                bounds.screen_w,
                                bounds.screen_h,
                                bounds.safe_top,
                                bounds.safe_bottom,
                            );
                            let placement = compute_canvas_placement(
                                bounds.mon_x,
                                bounds.mon_y,
                                bounds.screen_w,
                                bounds.screen_h,
                                bounds.safe_top,
                                bounds.safe_bottom,
                                final_edge,
                                final_ratio,
                            );

                            let mut settings = storage.load_settings();
                            settings.layout.dock_edge = final_edge;
                            settings.layout.dock_position_ratio = final_ratio;
                            let _ = storage.save_settings(&settings);
                            settings.llm.has_api_key = storage.has_llm_api_key();
                            settings.stt.has_cloud_api_key = storage.has_stt_api_key();
                            settings.mcp_port = mcp.current_port();

                            if let Ok(mut ds) = dock_state.write() {
                                ds.dock_edge = final_edge;
                                ds.dock_position_ratio = final_ratio;
                                ds.anchor_local_x = placement.anchor_local_x;
                                ds.anchor_local_y = placement.anchor_local_y;
                                ds.top_center_override = false;
                            }
                            if let Ok(mut rg) = rects.write() {
                                *rg = vec![default_compact_hit_rect_for_dock(
                                    final_edge,
                                    placement.anchor_local_x,
                                    placement.anchor_local_y,
                                )];
                            }
                            let _ = platform.move_island_window_logical(
                                &window,
                                placement.canvas_origin_x,
                                placement.canvas_origin_y,
                                cached_scale,
                            );
                            cached_origin = (placement.canvas_origin_x, placement.canvas_origin_y);
                            geometry_dirty.store(true, Ordering::SeqCst);
                            tracker = DragTrackerState::default();
                            tracker.last_ignore_cursor = ignoring_cursor.load(Ordering::Relaxed);

                            events.emit_island_drag_preview(IslandDragPreviewPayload {
                                active: false,
                                target_edge: final_edge,
                                target_ratio: final_ratio,
                            });
                            events.emit_settings_updated(&settings);
                            std::thread::sleep(Duration::from_millis(8));
                            continue;
                        } else {
                            // Cursor query failed mid-drag: cancel cleanly without leaving preview stuck.
                            let d = dock_state.read().map(|g| *g).unwrap_or_default();
                            events.emit_island_drag_preview(IslandDragPreviewPayload {
                                active: false,
                                target_edge: d.dock_edge,
                                target_ratio: d.dock_position_ratio,
                            });
                        }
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
                        if let Ok(pos) = window.inner_position().or_else(|_| window.outer_position())
                        {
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

                    let mut near_island_band = false;

                    if let Some((phys_x, phys_y)) = platform.get_cursor_position() {
                        let logical_x = phys_x as f64 / cached_scale;
                        let logical_y = phys_y as f64 / cached_scale;
                        let local_x = logical_x - cached_origin.0;
                        let local_y = logical_y - cached_origin.1;

                        near_island_band = (-24.0..=(ISLAND_CANVAS_WIDTH + 24.0)).contains(&local_x)
                            && (-24.0..=(ISLAND_CANVAS_HEIGHT + 40.0)).contains(&local_y);
                        let left_down = platform.is_left_mouse_button_down();

                        let dock = dock_state.read().map(|g| *g).unwrap_or_default();
                        let current_rects = rects
                            .read()
                            .map(|g| g.clone())
                            .unwrap_or_else(|_| {
                                vec![default_compact_hit_rect_for_dock(
                                    dock.dock_edge,
                                    dock.anchor_local_x,
                                    dock.anchor_local_y,
                                )]
                            });

                        let eval = tracker.evaluate_at(
                            &current_rects,
                            dock.dock_edge,
                            dock.anchor_local_x,
                            dock.anchor_local_y,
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

                    let sleep_ms = if near_island_band { 16 } else { 33 };
                    std::thread::sleep(Duration::from_millis(sleep_ms));
                }
            })
            .ok();
    }
}

fn resolve_monitor_bounds(
    window: &tauri::WebviewWindow,
    platform: &dyn PlatformAdapter,
    display_index: usize,
    top_offset_px: i32,
    dock_edge: DockEdge,
    dock_ratio: f64,
) -> MonitorBounds {
    let mut mon_x = 0.0;
    let mut mon_y = 0.0;
    let mut mon_w = 1920.0;
    let mut mon_h = 1080.0;
    let mut scale = window.scale_factor().unwrap_or(1.0).max(0.5);

    if let Ok(monitors) = window.available_monitors() {
        let selected = monitors
            .get(display_index)
            .cloned()
            .or_else(|| window.primary_monitor().ok().flatten())
            .or_else(|| monitors.into_iter().next());
        if let Some(m) = selected {
            scale = m.scale_factor().max(0.5);
            mon_x = m.position().x as f64 / scale;
            mon_y = m.position().y as f64 / scale;
            mon_w = m.size().width as f64 / scale;
            mon_h = m.size().height as f64 / scale;
        }
    }

    if let Ok(metrics) =
        platform.get_display_metrics(window, display_index, top_offset_px, dock_edge, dock_ratio)
    {
        return MonitorBounds {
            mon_x,
            mon_y,
            screen_w: metrics.screen_width,
            screen_h: metrics.screen_height,
            safe_top: metrics.safe_area_top,
            safe_bottom: metrics.safe_area_bottom,
            scale_factor: metrics.scale_factor.max(0.5),
        };
    }

    MonitorBounds {
        mon_x,
        mon_y,
        screen_w: mon_w,
        screen_h: mon_h,
        safe_top: 0.0,
        safe_bottom: 48.0,
        scale_factor: scale,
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
    fn drag_wake_requires_outside_drag_distance_and_honors_drop_grace() {
        let rects = vec![DEFAULT_COMPACT_HIT_RECT];
        let mut tracker = DragTrackerState::default();
        let t0 = Instant::now();
        let anchor_x = ISLAND_CANVAS_WIDTH / 2.0;

        // Press mouse button well outside both capsule and tight hotzone
        let e1 = tracker.evaluate_at(&rects, DockEdge::Top, anchor_x, 24.0, 50.0, 300.0, true, t0);
        assert!(e1.ignore_cursor);
        assert!(!e1.drag_wake_active);

        // Drag into hotzone around capsule -> wakes DRAG_MORPH and disables pass-through
        let e2 = tracker.evaluate_at(
            &rects,
            DockEdge::Top,
            anchor_x,
            24.0,
            290.0,
            24.0,
            true,
            t0 + Duration::from_millis(16),
        );
        assert!(!e2.ignore_cursor);
        assert!(e2.drag_wake_active);
        assert!(e2.drag_wake_changed);

        // Release mouse button -> drag_wake ends, but 200ms drop grace keeps ignore_cursor = false
        let t_release = t0 + Duration::from_millis(50);
        let e3 = tracker.evaluate_at(
            &rects,
            DockEdge::Top,
            anchor_x,
            24.0,
            420.0,
            150.0,
            false,
            t_release,
        );
        assert!(!e3.drag_wake_active);
        assert!(e3.drag_wake_changed);
        assert!(!e3.ignore_cursor);

        // Still inside 200ms grace window -> stays non-pass-through
        let e4 = tracker.evaluate_at(
            &rects,
            DockEdge::Top,
            anchor_x,
            24.0,
            420.0,
            150.0,
            false,
            t_release + Duration::from_millis(100),
        );
        assert!(!e4.ignore_cursor);

        // After 200ms grace expires: 1-frame immediate pass-through restoration
        let e5 = tracker.evaluate_at(
            &rects,
            DockEdge::Top,
            anchor_x,
            24.0,
            420.0,
            150.0,
            false,
            t_release + Duration::from_millis(210),
        );
        assert!(e5.ignore_cursor);
    }

    #[test]
    fn stationary_click_right_of_compact_pill_does_not_trigger_drag_wake() {
        let rects = vec![HitRect {
            x: 300.0,
            y: 4.0,
            width: 220.0,
            height: 40.0,
        }];
        let mut tracker = DragTrackerState::default();
        let t0 = Instant::now();
        let anchor_x = ISLAND_CANVAS_WIDTH / 2.0;

        // Click 35px to the right of the compact pill (outside HitRect, stationary)
        for offset_x in [532.0, 560.0, 650.0] {
            let down = tracker.evaluate_at(
                &rects,
                DockEdge::Top,
                anchor_x,
                24.0,
                offset_x,
                20.0,
                true,
                t0,
            );
            assert!(down.ignore_cursor);
            assert!(!down.drag_wake_active);
            assert!(!down.drag_wake_changed);

            let up = tracker.evaluate_at(
                &rects,
                DockEdge::Top,
                anchor_x,
                24.0,
                offset_x,
                20.0,
                false,
                t0 + Duration::from_millis(40),
            );
            assert!(up.ignore_cursor);
            assert!(!up.drag_wake_active);
        }
    }

    #[test]
    fn drag_wake_follows_left_and_right_docked_rects() {
        let mut tracker = DragTrackerState::default();
        let t0 = Instant::now();
        let left_rects = vec![HitRect {
            x: 0.0,
            y: 120.0,
            width: 44.0,
            height: 136.0,
        }];

        // Press inside screen interior away from left pill
        let e1 = tracker.evaluate_at(&left_rects, DockEdge::Left, 21.0, 188.0, 300.0, 188.0, true, t0);
        assert!(e1.ignore_cursor);
        assert!(!e1.drag_wake_active);

        // Drag into left pill's edge hotzone
        let e2 = tracker.evaluate_at(
            &left_rects,
            DockEdge::Left,
            21.0,
            188.0,
            52.0,
            188.0,
            true,
            t0 + Duration::from_millis(16),
        );
        assert!(!e2.ignore_cursor);
        assert!(e2.drag_wake_active);

        // Reset and verify right dock
        let mut right_tracker = DragTrackerState::default();
        let right_rects = vec![HitRect {
            x: 776.0,
            y: 120.0,
            width: 44.0,
            height: 136.0,
        }];
        let r1 = right_tracker.evaluate_at(
            &right_rects,
            DockEdge::Right,
            799.0,
            188.0,
            500.0,
            188.0,
            true,
            t0,
        );
        assert!(r1.ignore_cursor);
        assert!(!r1.drag_wake_active);

        let r2 = right_tracker.evaluate_at(
            &right_rects,
            DockEdge::Right,
            799.0,
            188.0,
            766.0,
            188.0,
            true,
            t0 + Duration::from_millis(16),
        );
        assert!(!r2.ignore_cursor);
        assert!(r2.drag_wake_active);
    }

    #[test]
    fn clicking_inside_island_does_not_trigger_drag_wake() {
        let rects = vec![DEFAULT_COMPACT_HIT_RECT];
        let mut tracker = DragTrackerState::default();
        let t0 = Instant::now();

        let e1 = tracker.evaluate_at(
            &rects,
            DockEdge::Top,
            ISLAND_CANVAS_WIDTH / 2.0,
            24.0,
            ISLAND_CANVAS_WIDTH / 2.0,
            20.0,
            true,
            t0,
        );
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
    fn classify_drop_zone_for_dock_aligns_with_left_right_and_top() {
        // Left dock: DragMorph starts at x=8..568, midpoint=288
        assert_eq!(
            classify_drop_zone_for_dock(280.0, DockEdge::Left, 21.0),
            DropZone::Shelf
        );
        assert_eq!(
            classify_drop_zone_for_dock(290.0, DockEdge::Left, 21.0),
            DropZone::Magic
        );

        // Right dock: DragMorph starts at x=252..812, midpoint=532
        assert_eq!(
            classify_drop_zone_for_dock(520.0, DockEdge::Right, 799.0),
            DropZone::Shelf
        );
        assert_eq!(
            classify_drop_zone_for_dock(540.0, DockEdge::Right, 799.0),
            DropZone::Magic
        );

        // Top center dock: midpoint=410
        assert_eq!(
            classify_drop_zone_for_dock(405.0, DockEdge::Top, 410.0),
            DropZone::Shelf
        );
        assert_eq!(
            classify_drop_zone_for_dock(415.0, DockEdge::Top, 410.0),
            DropZone::Magic
        );
    }

    #[test]
    fn press_inside_capsule_keeps_interactive_while_dragging_out() {
        let rects = vec![DEFAULT_COMPACT_HIT_RECT];
        let mut tracker = DragTrackerState::default();
        let t0 = Instant::now();
        let anchor_x = ISLAND_CANVAS_WIDTH / 2.0;

        // Press inside capsule HitRect
        let down = tracker.evaluate_at(&rects, DockEdge::Top, anchor_x, 24.0, 410.0, 40.0, true, t0);
        assert!(!down.ignore_cursor);
        assert!(!down.drag_wake_active);

        // Drag downward out of HitRect while holding left mouse button -> stays interactive until 6px drag starts
        let dragged = tracker.evaluate_at(
            &rects,
            DockEdge::Top,
            anchor_x,
            24.0,
            410.0,
            60.0,
            true,
            t0 + Duration::from_millis(16),
        );
        assert!(!dragged.ignore_cursor);
        assert!(!dragged.drag_wake_active);

        // Release mouse outside HitRect -> pass-through restores immediately
        let up = tracker.evaluate_at(
            &rects,
            DockEdge::Top,
            anchor_x,
            24.0,
            410.0,
            60.0,
            false,
            t0 + Duration::from_millis(32),
        );
        assert!(up.ignore_cursor);
        assert!(!up.drag_wake_active);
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
