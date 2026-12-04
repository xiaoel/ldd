use std::sync::{Arc, Mutex};

use crate::core::agent_discovery::AgentDiscoveryService;
use crate::core::calendar::CalendarService;
use crate::core::clipboard::ClipboardService;
use crate::core::companion::CompanionTracker;
use crate::core::guard::NotificationGuardService;
use crate::core::hit_test::HitTestController;
use crate::core::lyrics::LyricsService;
use crate::core::mcp::McpService;
use crate::core::meeting::MeetingService;
use crate::core::memo::MemoService;
use crate::core::quick_ask::QuickAskService;
use crate::core::shelf::ShelfService;
use crate::core::skills::SkillService;
use crate::core::storage::Storage;
use crate::core::system_monitor::SystemMonitor;
use crate::core::teleprompter::TeleprompterService;
use crate::core::updater::UpdaterService;
use crate::events::EventBus;
use crate::models::ForegroundContext;
use crate::platform::PlatformAdapter;

#[derive(Clone)]
pub struct AppState {
    pub storage: Storage,
    pub shelf: ShelfService,
    pub skills: SkillService,
    pub teleprompter: TeleprompterService,
    pub companion: CompanionTracker,
    pub system_monitor: SystemMonitor,
    pub clipboard: ClipboardService,
    pub quick_ask: QuickAskService,
    pub guard: NotificationGuardService,
    pub calendar: CalendarService,
    pub lyrics: LyricsService,
    pub memo: MemoService,
    pub meeting: MeetingService,
    pub updater: UpdaterService,
    pub last_foreground: Arc<Mutex<Option<ForegroundContext>>>,
    pub mcp: McpService,
    pub agent_discovery: AgentDiscoveryService,
    pub hit_test: HitTestController,
    pub platform: Arc<dyn PlatformAdapter>,
    pub events: EventBus,
}
