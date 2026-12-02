use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::events::EventBus;
use crate::models::{now_millis, CompanionActivityEvent, CompanionActivityLevel};
use crate::platform::PlatformAdapter;

const POLL_INTERVAL_SECS: u64 = 5;
const FLOW_IDLE_THRESHOLD_SECS: u64 = 4;
const ACTIVE_IDLE_THRESHOLD_SECS: u64 = 20;
const FLOW_SUSTAINED_SECS: u64 = 30;
const REST_RESET_IDLE_SECS: u64 = 5 * 60;
const HYDRATE_INTERVAL_MINS: u32 = 45;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CompanionSnapshot {
    pub level: CompanionActivityLevel,
    pub continuous_active_mins: u32,
    pub hydrate_suggested: bool,
}

#[derive(Debug)]
pub struct CompanionStateMachine {
    level: CompanionActivityLevel,
    recent_high_freq_secs: u64,
    continuous_active_secs: u64,
    hydrate_suggested: bool,
    next_hydrate_threshold_mins: u32,
}

impl Default for CompanionStateMachine {
    fn default() -> Self {
        Self {
            level: CompanionActivityLevel::Idle,
            recent_high_freq_secs: 0,
            continuous_active_secs: 0,
            hydrate_suggested: false,
            next_hydrate_threshold_mins: HYDRATE_INTERVAL_MINS,
        }
    }
}

impl CompanionStateMachine {
    /// Advances state using non-invasive OS idle duration (no keylogging or hooks).
    pub fn tick(&mut self, idle_secs: u64, delta_secs: u64) -> CompanionSnapshot {
        if idle_secs >= REST_RESET_IDLE_SECS {
            self.continuous_active_secs = 0;
            self.recent_high_freq_secs = 0;
            self.hydrate_suggested = false;
            self.next_hydrate_threshold_mins = HYDRATE_INTERVAL_MINS;
            self.level = CompanionActivityLevel::Idle;
            return self.snapshot();
        }

        if idle_secs < FLOW_IDLE_THRESHOLD_SECS {
            self.recent_high_freq_secs = self
                .recent_high_freq_secs
                .saturating_add(delta_secs)
                .min(FLOW_SUSTAINED_SECS * 2);
            self.continuous_active_secs = self.continuous_active_secs.saturating_add(delta_secs);
            self.level = if self.recent_high_freq_secs >= FLOW_SUSTAINED_SECS {
                CompanionActivityLevel::Flow
            } else {
                CompanionActivityLevel::Active
            };
        } else if idle_secs < ACTIVE_IDLE_THRESHOLD_SECS {
            self.recent_high_freq_secs = 0;
            self.continuous_active_secs = self.continuous_active_secs.saturating_add(delta_secs);
            self.level = CompanionActivityLevel::Active;
        } else {
            self.recent_high_freq_secs = 0;
            self.level = CompanionActivityLevel::Idle;
        }

        let active_mins = (self.continuous_active_secs / 60) as u32;
        if active_mins >= self.next_hydrate_threshold_mins {
            self.hydrate_suggested = true;
        }

        self.snapshot()
    }

    pub fn reset_hydrate(&mut self) -> CompanionSnapshot {
        self.continuous_active_secs = 0;
        self.hydrate_suggested = false;
        self.next_hydrate_threshold_mins = HYDRATE_INTERVAL_MINS;
        self.snapshot()
    }

    pub fn snapshot(&self) -> CompanionSnapshot {
        CompanionSnapshot {
            level: self.level,
            continuous_active_mins: (self.continuous_active_secs / 60) as u32,
            hydrate_suggested: self.hydrate_suggested,
        }
    }
}

#[derive(Clone)]
pub struct CompanionTracker {
    state: Arc<Mutex<CompanionStateMachine>>,
    last_emitted: Arc<Mutex<Option<CompanionSnapshot>>>,
    events: EventBus,
}

impl CompanionTracker {
    pub fn new(events: EventBus) -> Self {
        Self {
            state: Arc::new(Mutex::new(CompanionStateMachine::default())),
            last_emitted: Arc::new(Mutex::new(None)),
            events,
        }
    }

    pub fn start_polling(&self, platform: Arc<dyn PlatformAdapter>) {
        let tracker = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(POLL_INTERVAL_SECS));
            loop {
                interval.tick().await;
                let platform_ref = platform.clone();
                let idle_opt =
                    tokio::task::spawn_blocking(move || platform_ref.get_last_input_idle_secs())
                        .await
                        .ok()
                        .flatten();

                if let Some(idle_secs) = idle_opt {
                    tracker.apply_sample(idle_secs, POLL_INTERVAL_SECS);
                }
            }
        });
    }

    pub fn apply_sample(&self, idle_secs: u64, delta_secs: u64) {
        let next_snapshot = {
            let Ok(mut guard) = self.state.lock() else {
                return;
            };
            guard.tick(idle_secs, delta_secs)
        };

        let should_emit = {
            let Ok(mut last) = self.last_emitted.lock() else {
                return;
            };
            if *last != Some(next_snapshot) {
                *last = Some(next_snapshot);
                true
            } else {
                false
            }
        };

        if should_emit {
            self.emit_snapshot(next_snapshot);
        }
    }

    pub fn reset_hydrate(&self) {
        let next_snapshot = {
            let Ok(mut guard) = self.state.lock() else {
                return;
            };
            guard.reset_hydrate()
        };

        if let Ok(mut last) = self.last_emitted.lock() {
            *last = Some(next_snapshot);
        }
        self.emit_snapshot(next_snapshot);
    }

    fn emit_snapshot(&self, snap: CompanionSnapshot) {
        self.events.emit_companion_activity(CompanionActivityEvent {
            level: snap.level,
            continuous_active_mins: snap.continuous_active_mins,
            hydrate_suggested: snap.hydrate_suggested,
            updated_at: now_millis(),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::EVENT_COMPANION_ACTIVITY;

    #[test]
    fn transitions_idle_to_active_to_flow() {
        let mut sm = CompanionStateMachine::default();
        assert_eq!(sm.snapshot().level, CompanionActivityLevel::Idle);

        // Idle >= 20s stays idle
        assert_eq!(sm.tick(25, 5).level, CompanionActivityLevel::Idle);

        // Brief activity (< 4s idle) enters Active first, reaches Flow after 30s sustained
        for step in 0..5 {
            let snap = sm.tick(1, 5);
            assert_eq!(
                snap.level,
                CompanionActivityLevel::Active,
                "step {step} should remain Active before 30s"
            );
        }
        let flow = sm.tick(1, 5);
        assert_eq!(flow.level, CompanionActivityLevel::Flow);

        // Slowing down to 10s idle returns to Active
        assert_eq!(sm.tick(10, 5).level, CompanionActivityLevel::Active);
    }

    #[test]
    fn triggers_hydrate_at_45_mins_and_respects_reset_and_rest() {
        let mut sm = CompanionStateMachine::default();

        // Simulate 44 minutes of active work -> no hydrate prompt yet
        for _ in 0..(44 * 12) {
            let snap = sm.tick(2, 5);
            assert!(!snap.hydrate_suggested);
        }
        assert_eq!(sm.snapshot().continuous_active_mins, 44);

        // Cross 45-minute threshold -> hydrate suggested
        for _ in 0..12 {
            sm.tick(2, 5);
        }
        let at_45 = sm.snapshot();
        assert_eq!(at_45.continuous_active_mins, 45);
        assert!(at_45.hydrate_suggested);

        // User acknowledges hydrate -> restarts continuous work timer from 0 and clears prompt
        let after_reset = sm.reset_hydrate();
        assert!(!after_reset.hydrate_suggested);
        assert_eq!(after_reset.continuous_active_mins, 0);

        // Work 10 more minutes -> still suppressed (10 < 45)
        for _ in 0..(10 * 12) {
            assert!(!sm.tick(2, 5).hydrate_suggested);
        }
        assert_eq!(sm.snapshot().continuous_active_mins, 10);

        // Rest for 5+ minutes -> resets continuous active mins to 0
        let rested = sm.tick(305, 5);
        assert_eq!(rested.level, CompanionActivityLevel::Idle);
        assert_eq!(rested.continuous_active_mins, 0);
        assert!(!rested.hydrate_suggested);
    }

    #[test]
    fn tracker_emits_only_on_change_and_immediately_on_reset() {
        let (events, log) = EventBus::memory();
        let tracker = CompanionTracker::new(events);

        tracker.apply_sample(25, 5);
        tracker.apply_sample(30, 5); // Same snapshot -> no duplicate emit
        assert_eq!(log.lock().unwrap().len(), 1);

        tracker.apply_sample(2, 5); // Idle -> Active
        assert_eq!(log.lock().unwrap().len(), 2);

        tracker.reset_hydrate(); // Always emits updated state
        let guard = log.lock().unwrap();
        assert_eq!(guard.len(), 3);
        assert_eq!(guard[2].0, EVENT_COMPANION_ACTIVITY);
        assert_eq!(guard[2].1["hydrateSuggested"], false);
    }
}
