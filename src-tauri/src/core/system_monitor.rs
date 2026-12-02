use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::events::EventBus;
use crate::models::{HudEvent, HudKind, SystemMetrics};
use crate::platform::PlatformAdapter;

const SAMPLE_INTERVAL_MS: u64 = 2500;
const LOW_BATTERY_THRESHOLD: u8 = 20;

#[derive(Debug, Default)]
struct HudDiffTracker {
    initialized: bool,
    last_volume: Option<f64>,
    last_muted: Option<bool>,
    last_battery: Option<u8>,
    last_charging: Option<bool>,
    low_battery_notified: bool,
}

impl HudDiffTracker {
    fn evaluate(&mut self, metrics: &SystemMetrics) -> Vec<HudEvent> {
        let mut huds = Vec::new();

        if !self.initialized {
            self.initialized = true;
            self.last_volume = metrics.volume_percent;
            self.last_muted = metrics.is_muted;
            self.last_battery = metrics.battery_percent;
            self.last_charging = metrics.is_charging;
            self.low_battery_notified = metrics
                .battery_percent
                .is_some_and(|p| p < LOW_BATTERY_THRESHOLD);
            return huds;
        }

        // Volume / mute change detection
        let volume_changed = match (self.last_volume, metrics.volume_percent) {
            (Some(prev), Some(curr)) => (curr - prev).abs() >= 1.0,
            (None, Some(_)) => true,
            _ => false,
        };
        let mute_changed = self.last_muted != metrics.is_muted && metrics.is_muted.is_some();

        if volume_changed || mute_changed {
            let muted = metrics.is_muted.unwrap_or(false);
            let value = if muted {
                0.0
            } else {
                metrics.volume_percent.unwrap_or(0.0)
            };
            let label = if muted {
                Some("静音".to_string())
            } else {
                Some(format!("音量 {}%", value.round() as u32))
            };
            huds.push(HudEvent {
                kind: HudKind::Volume,
                value,
                label,
            });
        }
        self.last_volume = metrics.volume_percent;
        self.last_muted = metrics.is_muted;

        // Battery charging toggle or first drop below 20%
        let charging_changed =
            self.last_charging != metrics.is_charging && metrics.is_charging.is_some();
        if let Some(pct) = metrics.battery_percent {
            let charging = metrics.is_charging.unwrap_or(false);
            if pct >= LOW_BATTERY_THRESHOLD || charging {
                self.low_battery_notified = false;
            }
            let newly_low = !charging && pct < LOW_BATTERY_THRESHOLD && !self.low_battery_notified;

            if charging_changed {
                let label = if charging {
                    format!("正在充电 · {pct}%")
                } else {
                    format!("已断开电源 · {pct}%")
                };
                huds.push(HudEvent {
                    kind: HudKind::Battery,
                    value: pct as f64,
                    label: Some(label),
                });
            } else if newly_low {
                self.low_battery_notified = true;
                huds.push(HudEvent {
                    kind: HudKind::Battery,
                    value: pct as f64,
                    label: Some(format!("电量偏低 · {pct}%")),
                });
            }
        }
        self.last_battery = metrics.battery_percent;
        self.last_charging = metrics.is_charging;

        huds
    }
}

#[derive(Clone)]
pub struct SystemMonitor {
    latest: Arc<Mutex<SystemMetrics>>,
    tracker: Arc<Mutex<HudDiffTracker>>,
    events: EventBus,
}

impl SystemMonitor {
    pub fn new(events: EventBus) -> Self {
        Self {
            latest: Arc::new(Mutex::new(SystemMetrics::default())),
            tracker: Arc::new(Mutex::new(HudDiffTracker::default())),
            events,
        }
    }

    pub fn current_metrics(&self) -> SystemMetrics {
        self.latest
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn start_polling(&self, platform: Arc<dyn PlatformAdapter>) {
        let monitor = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(SAMPLE_INTERVAL_MS));
            loop {
                interval.tick().await;
                let platform_ref = platform.clone();
                let sampled =
                    tokio::task::spawn_blocking(move || platform_ref.sample_system_metrics())
                        .await
                        .unwrap_or_default();

                monitor.record_sample(sampled);
            }
        });
    }

    pub fn record_sample(&self, metrics: SystemMetrics) {
        if let Ok(mut guard) = self.latest.lock() {
            *guard = metrics.clone();
        }

        let huds = {
            self.tracker
                .lock()
                .map(|mut t| t.evaluate(&metrics))
                .unwrap_or_default()
        };

        self.events.emit_system_metrics(metrics);
        for hud in huds {
            self.events.emit_hud_triggered(hud);
        }
    }
}
