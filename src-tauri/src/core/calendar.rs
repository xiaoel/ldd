//! Minimal, dependency-free ICS calendar polling for the Windows parity batch.
//!
//! Documented limitations:
//! - `TZID` parameters are ignored; those times are treated as local time.
//! - `EXDATE` is ignored, so excluded occurrences may still appear.
//! - Only `FREQ=DAILY` and `FREQ=WEEKLY` recurrences are expanded; other FREQ values
//!   are treated as single occurrences.

use std::collections::{HashMap, HashSet};
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use chrono::{
    Datelike, Duration as ChronoDuration, Local, NaiveDate, NaiveDateTime, TimeZone, Utc,
};
use futures_util::StreamExt;

use crate::core::storage::Storage;
use crate::events::EventBus;
use crate::models::CalendarEvent;

const MAX_ICS_BYTES: usize = 2 * 1024 * 1024;
const MAX_EVENTS: usize = 2000;
const MAX_TOTAL_OCCURRENCES: usize = 5000;
const MAX_REDIRECTS: usize = 5;
const MINUTE_MS: i64 = 60_000;
const HOUR_MS: i64 = 60 * MINUTE_MS;
const DAY_MS: i64 = 24 * HOUR_MS;
const HORIZON_MS: i64 = 30 * DAY_MS;
const RECURRENCE_HORIZON_MS: i64 = 60 * DAY_MS;
const MAX_RECURRENCE_DAYS: i64 = 20_000;
const TICK_SECS: u64 = 60;
const INITIAL_DELAY_SECS: u64 = 2;
const USER_AGENT: &str = "IslandAI/0.1";

#[derive(Clone)]
pub struct CalendarService {
    storage: Storage,
    events: EventBus,
    http: reqwest::Client,
    next_event: Arc<Mutex<Option<CalendarEvent>>>,
    last_refresh: Arc<Mutex<Option<Instant>>>,
}

impl CalendarService {
    pub fn new(storage: Storage, events: EventBus) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() >= MAX_REDIRECTS
                    || attempt
                        .url()
                        .host_str()
                        .map(is_private_host)
                        .unwrap_or(true)
                {
                    attempt.stop()
                } else {
                    attempt.follow()
                }
            }))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            storage,
            events,
            http,
            next_event: Arc::new(Mutex::new(None)),
            last_refresh: Arc::new(Mutex::new(None)),
        }
    }

    pub fn next(&self) -> Option<CalendarEvent> {
        self.next_event.lock().ok().and_then(|guard| guard.clone())
    }

    /// Starts the background loop from the synchronous Tauri setup context.
    pub fn start(&self) {
        let service = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(INITIAL_DELAY_SECS)).await;
            service.refresh_if_due().await;
            loop {
                tokio::time::sleep(Duration::from_secs(TICK_SECS)).await;
                service.refresh_if_due().await;
            }
        });
    }

    async fn refresh_if_due(&self) {
        let settings = self.storage.load_settings();
        let calendar = settings.calendar;
        if !calendar.enabled || calendar.ics_url.trim().is_empty() {
            // Disabling the calendar (or clearing the URL) must immediately clear the cache so
            // the frontend stops showing a stale event.
            self.clear_cached_event();
            return;
        }

        let due = self
            .last_refresh
            .lock()
            .ok()
            .and_then(|guard| *guard)
            .map(|at| {
                at.elapsed()
                    >= Duration::from_secs(calendar.refresh_minutes.clamp(5, 120) as u64 * 60)
            })
            .unwrap_or(true);
        if !due {
            return;
        }

        let result = self.refresh().await;
        // Back off (and avoid a 60s request storm against a broken URL) even when the
        // refresh failed: the next attempt waits `refresh_minutes`.
        if let Ok(mut last) = self.last_refresh.lock() {
            *last = Some(Instant::now());
        }
        if let Err(err) = result {
            tracing::warn!(error = %err, "Calendar refresh failed");
        }
    }

    /// Clears the cached selection, emitting `None` only when something was actually cached.
    /// Also resets the refresh timer so re-enabling the calendar fetches immediately.
    fn clear_cached_event(&self) {
        let changed = match self.next_event.lock() {
            Ok(mut cached) => {
                if cached.is_some() {
                    *cached = None;
                    true
                } else {
                    false
                }
            }
            Err(_) => false,
        };
        if changed {
            self.events.emit_calendar_updated(None);
        }
        if let Ok(mut last) = self.last_refresh.lock() {
            *last = None;
        }
    }

    pub async fn refresh(&self) -> Result<Option<CalendarEvent>, String> {
        let calendar = self.storage.load_settings().calendar;
        if !calendar.enabled || calendar.ics_url.trim().is_empty() {
            self.clear_cached_event();
            return Ok(None);
        }

        let url = normalize_ics_url(&calendar.ics_url)
            .ok_or_else(|| "日历 ICS 地址不是 http(s) / webcal 链接".to_string())?;

        let parsed = reqwest::Url::parse(&url)
            .map_err(|e| format!("日历 ICS 地址格式无效: {e}"))?;
        let host = parsed
            .host_str()
            .ok_or_else(|| "日历 ICS 地址缺少主机名".to_string())?;
        if is_private_host(host) {
            return Err("安全限制：日历地址不允许指向本机或私有网络".to_string());
        }

        let response = self
            .http
            .get(&url)
            .header(reqwest::header::USER_AGENT, USER_AGENT)
            .send()
            .await
            .map_err(|e| format!("获取 ICS 日历失败: {e}"))?;

        if !response.status().is_success() {
            return Err(format!("ICS 日历接口返回 HTTP {}", response.status()));
        }

        if response
            .content_length()
            .is_some_and(|len| len > MAX_ICS_BYTES as u64)
        {
            return Err("ICS 日历超过 2MB 上限，已拒绝解析".to_string());
        }

        let mut bytes: Vec<u8> = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| format!("读取 ICS 响应失败: {e}"))?;
            if bytes.len().saturating_add(chunk.len()) > MAX_ICS_BYTES {
                return Err("ICS 日历超过 2MB 上限，已拒绝解析".to_string());
            }
            bytes.extend_from_slice(&chunk);
        }

        let now = crate::models::now_millis();
        let text = String::from_utf8_lossy(&bytes);
        let events = parse_ics(&text, now);
        let next = select_next_event(&events, now);

        if let Ok(mut last) = self.last_refresh.lock() {
            *last = Some(Instant::now());
        }

        let changed = match self.next_event.lock() {
            Ok(mut cached) => {
                if *cached == next {
                    false
                } else {
                    *cached = next.clone();
                    true
                }
            }
            Err(_) => false,
        };
        if changed {
            self.events.emit_calendar_updated(next.clone());
        }

        Ok(next)
    }
}

/// Normalizes `webcal://` to `https://` and rejects non-http(s) sources.
pub(crate) fn normalize_ics_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    let candidate = if let Some(rest) = lower.strip_prefix("webcal://") {
        format!("https://{}", &trimmed[trimmed.len() - rest.len()..])
    } else {
        trimmed.to_string()
    };
    if candidate.starts_with("http://") || candidate.starts_with("https://") {
        Some(candidate)
    } else {
        None
    }
}

/// Rejects localhost and loopback/private/link-local/unspecified/broadcast IP literals,
/// used for both the initial ICS URL and every redirect hop (SSRF hardening).
pub(crate) fn is_private_host(host: &str) -> bool {
    let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() {
        return true;
    }
    if host == "localhost" || host.ends_with(".localhost") {
        return true;
    }
    if let Ok(v4) = host.parse::<Ipv4Addr>() {
        return is_private_v4(v4);
    }
    if let Ok(v6) = host.parse::<Ipv6Addr>() {
        if v6.is_loopback() || v6.is_unspecified() {
            return true;
        }
        let segments = v6.segments();
        // Unique local fc00::/7 and link-local fe80::/10.
        if (segments[0] & 0xfe00) == 0xfc00 || (segments[0] & 0xffc0) == 0xfe80 {
            return true;
        }
        if let Some(v4) = v6.to_ipv4() {
            return is_private_v4(v4);
        }
    }
    false
}

fn is_private_v4(ip: Ipv4Addr) -> bool {
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
}

pub(crate) fn select_next_event(events: &[CalendarEvent], now_ms: i64) -> Option<CalendarEvent> {
    if let Some(ongoing) = events
        .iter()
        .filter(|event| {
            event.start_at <= now_ms && now_ms < event.end_at && !event.all_day
        })
        .min_by_key(|event| event.start_at)
    {
        return Some(ongoing.clone());
    }

    let horizon = now_ms.saturating_add(HORIZON_MS);
    events
        .iter()
        .filter(|event| event.start_at > now_ms && event.start_at <= horizon)
        .min_by_key(|event| event.start_at)
        .cloned()
}

pub(crate) fn parse_ics(text: &str, now_ms: i64) -> Vec<CalendarEvent> {
    parse_ics_with_limits(text, now_ms, MAX_EVENTS, MAX_TOTAL_OCCURRENCES)
}

pub(crate) fn parse_ics_with_limits(
    text: &str,
    now_ms: i64,
    max_events: usize,
    max_occurrences: usize,
) -> Vec<CalendarEvent> {
    let lines = unfold_lines(text);
    let mut events = Vec::new();
    let mut in_event = false;
    let mut props: HashMap<String, String> = HashMap::new();
    let mut truncated = false;

    for line in lines {
        let trimmed = line.trim();
        if trimmed.eq_ignore_ascii_case("BEGIN:VEVENT") {
            in_event = true;
            props.clear();
            continue;
        }
        if trimmed.eq_ignore_ascii_case("END:VEVENT") {
            if in_event {
                if events.len() >= max_events {
                    truncated = true;
                    break;
                }
                let remaining = max_occurrences.saturating_sub(events.len());
                if remaining == 0 {
                    truncated = true;
                    break;
                }
                let built = build_events(&props, now_ms, events.len(), remaining);
                if built.len() >= remaining {
                    truncated = true;
                }
                events.extend(built);
            }
            in_event = false;
            props.clear();
            continue;
        }
        if !in_event {
            continue;
        }
        if let Some((raw_name, value)) = split_property(trimmed) {
            let key = raw_name
                .split(';')
                .next()
                .unwrap_or(raw_name)
                .trim()
                .to_ascii_uppercase();
            props.entry(key).or_insert_with(|| value.to_string());
        }
    }

    if truncated {
        tracing::warn!(
            events = events.len(),
            max_events,
            max_occurrences,
            "ICS calendar exceeded safety limits; parsing truncated"
        );
    }

    events
}

fn unfold_lines(text: &str) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for line in text.lines() {
        if line.starts_with(' ') || line.starts_with('\t') {
            if let Some(last) = lines.last_mut() {
                last.push_str(line.trim_start());
                continue;
            }
        }
        lines.push(line.trim_end().to_string());
    }
    lines
}

/// Returns the property name (including parameters) and its value, splitting on the first
/// colon that is not inside double quotes.
fn split_property(line: &str) -> Option<(&str, &str)> {
    let mut in_quotes = false;
    for (idx, ch) in line.char_indices() {
        match ch {
            '"' => in_quotes = !in_quotes,
            ':' if !in_quotes => return Some((&line[..idx], &line[idx + 1..])),
            _ => {}
        }
    }
    None
}

fn build_events(
    props: &HashMap<String, String>,
    now_ms: i64,
    base_index: usize,
    max_occurrences: usize,
) -> Vec<CalendarEvent> {
    let Some((start_ms, all_day)) = props.get("DTSTART").and_then(|v| parse_ics_time(v)) else {
        return Vec::new();
    };

    let end_ms = props
        .get("DTEND")
        .and_then(|v| parse_ics_time(v))
        .map(|(ms, _)| ms)
        .unwrap_or_else(|| start_ms + if all_day { DAY_MS } else { HOUR_MS });
    let end_ms = if all_day && end_ms <= start_ms {
        start_ms + DAY_MS
    } else {
        end_ms
    };
    let duration = (end_ms - start_ms).max(MINUTE_MS);

    let title = props
        .get("SUMMARY")
        .map(|value| unescape_ics(value))
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "未命名日程".to_string());
    let location = props
        .get("LOCATION")
        .map(|value| unescape_ics(value))
        .filter(|value| !value.trim().is_empty());
    let description = props
        .get("DESCRIPTION")
        .map(|value| unescape_ics(value))
        .unwrap_or_default();
    let join_text = format!(
        "{} {}",
        location.as_deref().unwrap_or_default(),
        description
    );
    let join_url = extract_join_url(&join_text);
    let uid = props
        .get("UID")
        .cloned()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| format!("ics-{base_index}"));

    let occurrences = expand_occurrences(
        start_ms,
        duration,
        props.get("RRULE").map(String::as_str),
        now_ms,
        max_occurrences,
    );
    let multiple = occurrences.len() > 1;

    occurrences
        .into_iter()
        .map(|(occ_start, occ_end)| CalendarEvent {
            id: if multiple {
                format!("{uid}#{occ_start}")
            } else {
                uid.clone()
            },
            title: title.clone(),
            start_at: occ_start,
            end_at: occ_end,
            location: location.clone(),
            join_url: join_url.clone(),
            all_day,
        })
        .collect()
}

fn parse_ics_time(raw: &str) -> Option<(i64, bool)> {
    let value = raw.trim();
    if value.len() == 8 && value.chars().all(|c| c.is_ascii_digit()) {
        let date = NaiveDate::parse_from_str(value, "%Y%m%d").ok()?;
        return Some((local_millis(date.and_hms_opt(0, 0, 0)?)?, true));
    }
    if value.len() >= 16 && value.ends_with('Z') {
        let naive = NaiveDateTime::parse_from_str(value, "%Y%m%dT%H%M%SZ").ok()?;
        return Some((Utc.from_utc_datetime(&naive).timestamp_millis(), false));
    }
    if value.len() >= 15 {
        let naive = NaiveDateTime::parse_from_str(value, "%Y%m%dT%H%M%S").ok()?;
        return Some((local_millis(naive)?, false));
    }
    None
}

fn local_millis(naive: NaiveDateTime) -> Option<i64> {
    Local
        .from_local_datetime(&naive)
        .single()
        .or_else(|| Local.from_local_datetime(&naive).earliest())
        .map(|dt| dt.timestamp_millis())
}

fn unescape_ics(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(ch) = chars.next() {
        if ch != '\\' {
            out.push(ch);
            continue;
        }
        match chars.next() {
            Some('n') | Some('N') => out.push('\n'),
            Some(',') => out.push(','),
            Some(';') => out.push(';'),
            Some('\\') => out.push('\\'),
            Some(other) => out.push(other),
            None => {}
        }
    }
    out
}

const JOIN_DOMAINS: &[&str] = &[
    "meeting.tencent.com",
    "zoom.us",
    "vc.feishu.cn",
    "feishu.cn",
    "wemeet.tencent.com",
    "tencent.com",
];

fn host_is_join_domain(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    JOIN_DOMAINS
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
}

pub(crate) fn extract_join_url(text: &str) -> Option<String> {
    for token in text.split(|ch: char| {
        ch.is_whitespace()
            || matches!(
                ch,
                '<' | '>' | '"' | '\'' | '(' | ')' | '[' | ']' | ',' | '，' | '。' | '：'
            )
    }) {
        let trimmed = token.trim();
        let start = match (trimmed.find("https://"), trimmed.find("http://")) {
            (Some(idx), _) => idx,
            (None, Some(idx)) => idx,
            (None, None) => continue,
        };
        let url = trimmed[start..].trim_end_matches(|ch: char| {
            matches!(ch, ',' | ';' | '，' | '。' | ')' | ']' | '>' | '"')
        });
        if url.is_empty() {
            continue;
        }

        // Trust only the parsed host. A substring check would treat
        // `https://evil.com/?zoom.us` or `https://zoom.us@evil.com/j` as meetings.
        let Ok(parsed) = reqwest::Url::parse(url) else {
            continue;
        };
        if !matches!(parsed.scheme(), "http" | "https") {
            continue;
        }
        let Some(host) = parsed.host_str() else {
            continue;
        };
        if host_is_join_domain(host) {
            return Some(url.to_string());
        }
    }
    None
}

struct Rrule {
    freq: String,
    interval: i64,
    count: Option<usize>,
    until: Option<i64>,
    byday: Vec<String>,
}

fn parse_rrule(raw: &str) -> Rrule {
    let mut rule = Rrule {
        freq: String::new(),
        interval: 1,
        count: None,
        until: None,
        byday: Vec::new(),
    };
    for part in raw.split(';') {
        let Some((key, value)) = part.split_once('=') else {
            continue;
        };
        match key.trim().to_ascii_uppercase().as_str() {
            "FREQ" => rule.freq = value.trim().to_ascii_uppercase(),
            "INTERVAL" => {
                rule.interval = value.trim().parse::<i64>().unwrap_or(1).max(1);
            }
            "COUNT" => {
                rule.count = value.trim().parse::<usize>().ok().filter(|count| *count > 0);
            }
            "UNTIL" => rule.until = parse_ics_time(value).map(|(ms, _)| ms),
            "BYDAY" => {
                rule.byday = value
                    .split(',')
                    .map(|day| day.trim().to_ascii_uppercase())
                    .filter(|day| matches!(day.as_str(), "MO" | "TU" | "WE" | "TH" | "FR" | "SA" | "SU"))
                    .collect();
            }
            _ => {}
        }
    }
    rule
}

fn expand_occurrences(
    start_ms: i64,
    duration: i64,
    rrule: Option<&str>,
    now_ms: i64,
    max_output: usize,
) -> Vec<(i64, i64)> {
    if max_output == 0 {
        return Vec::new();
    }
    let Some(rrule) = rrule else {
        return vec![(start_ms, start_ms + duration)];
    };
    let rule = parse_rrule(rrule);
    if rule.freq != "DAILY" && rule.freq != "WEEKLY" {
        return vec![(start_ms, start_ms + duration)];
    }

    let Some(start_local) = Local.timestamp_millis_opt(start_ms).single() else {
        return vec![(start_ms, start_ms + duration)];
    };
    let start_date = start_local.date_naive();
    let start_time = start_local.time();
    let weekly = rule.freq == "WEEKLY";

    let weekday_set: HashSet<u32> = if weekly {
        if rule.byday.is_empty() {
            [start_date.weekday().num_days_from_monday()]
                .into_iter()
                .collect()
        } else {
            rule.byday
                .iter()
                .filter_map(|day| weekday_from_code(day))
                .collect()
        }
    } else {
        HashSet::new()
    };

    let upper_bound = now_ms.saturating_add(RECURRENCE_HORIZON_MS);
    let mut out: Vec<(i64, i64)> = Vec::new();
    // `emitted` counts every match and only drives COUNT. Past occurrences must not consume
    // the output budget, otherwise a DAILY event that started years ago would exhaust the cap
    // before reaching the future and disappear from the UI.
    let mut emitted = 0usize;

    for day_offset in 0..MAX_RECURRENCE_DAYS {
        if out.len() >= max_output {
            break;
        }
        let date = start_date + ChronoDuration::days(day_offset);
        let matches = if weekly {
            (day_offset / 7) % rule.interval == 0
                && weekday_set.contains(&date.weekday().num_days_from_monday())
        } else {
            day_offset % rule.interval == 0
        };
        if !matches {
            continue;
        }

        if let Some(count) = rule.count {
            if emitted >= count {
                break;
            }
        }

        let Some(occ_start) = local_millis(date.and_time(start_time)) else {
            continue;
        };
        if let Some(until) = rule.until {
            if occ_start > until {
                break;
            }
        }

        emitted += 1;
        let occ_end = occ_start.saturating_add(duration);
        if occ_end >= now_ms {
            out.push((occ_start, occ_end));
            if out.len() >= max_output {
                break;
            }
        }
        if occ_start > upper_bound {
            break;
        }
        if let Some(count) = rule.count {
            if emitted >= count {
                break;
            }
        }
    }

    if out.is_empty() {
        vec![(start_ms, start_ms + duration)]
    } else {
        out
    }
}

fn weekday_from_code(code: &str) -> Option<u32> {
    Some(match code {
        "MO" => 0,
        "TU" => 1,
        "WE" => 2,
        "TH" => 3,
        "FR" => 4,
        "SA" => 5,
        "SU" => 6,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utc_ms(y: i32, mo: u32, d: u32, h: u32, mi: u32, s: u32) -> i64 {
        Utc.with_ymd_and_hms(y, mo, d, h, mi, s)
            .unwrap()
            .timestamp_millis()
    }

    fn sample_ics(dtstart: &str, dtend: &str, extra: &str) -> String {
        format!(
            "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:sample-1\r\nSUMMARY:Team Sync\r\nDTSTART:{dtstart}\r\nDTEND:{dtend}\r\n{extra}END:VEVENT\r\nEND:VCALENDAR\r\n"
        )
    }

    #[test]
    fn selects_next_single_timed_event() {
        let now = utc_ms(2025, 12, 31, 0, 0, 0);
        let ics = sample_ics("20260101T100000Z", "20260101T103000Z", "");
        let events = parse_ics(&ics, now);
        assert_eq!(events.len(), 1);
        let next = select_next_event(&events, now).expect("next event");
        assert_eq!(next.title, "Team Sync");
        assert_eq!(next.start_at, utc_ms(2026, 1, 1, 10, 0, 0));
        assert_eq!(next.end_at, utc_ms(2026, 1, 1, 10, 30, 0));
        assert!(!next.all_day);
    }

    #[test]
    fn parses_all_day_event_with_exclusive_end() {
        let now = utc_ms(2026, 1, 1, 0, 0, 0);
        let ics = sample_ics("20260105", "20260106", "");
        let events = parse_ics(&ics, now);
        assert_eq!(events.len(), 1);
        let event = &events[0];
        assert!(event.all_day);
        let expected_start =
            local_millis(NaiveDate::from_ymd_opt(2026, 1, 5).unwrap().and_hms_opt(0, 0, 0).unwrap())
                .unwrap();
        assert_eq!(event.start_at, expected_start);
        assert_eq!(event.end_at - event.start_at, DAY_MS);
    }

    #[test]
    fn parses_utc_z_timestamps() {
        let now = utc_ms(2025, 12, 1, 0, 0, 0);
        let ics = sample_ics("20260101T120000Z", "20260101T130000Z", "");
        let event = parse_ics(&ics, now).remove(0);
        assert_eq!(event.start_at, utc_ms(2026, 1, 1, 12, 0, 0));
        assert!(!event.all_day);
    }

    #[test]
    fn expands_weekly_byday_occurrences() {
        let now = utc_ms(2025, 12, 31, 0, 0, 0);
        let ics = sample_ics(
            "20260105T090000Z",
            "20260105T100000Z",
            "RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4\r\n",
        );
        let events = parse_ics(&ics, now);
        assert_eq!(events.len(), 4);
        let deltas: Vec<i64> = events.iter().map(|e| e.start_at - events[0].start_at).collect();
        assert_eq!(deltas, vec![0, 2 * DAY_MS, 7 * DAY_MS, 9 * DAY_MS]);
        assert!(events.iter().all(|e| e.id.contains('#')));
    }

    #[test]
    fn extracts_join_urls_from_known_domains() {
        assert_eq!(
            extract_join_url("Join https://zoom.us/j/123456 now").as_deref(),
            Some("https://zoom.us/j/123456")
        );
        assert_eq!(
            extract_join_url("会议：https://meeting.tencent.com/dm/abc").as_deref(),
            Some("https://meeting.tencent.com/dm/abc")
        );
        assert_eq!(
            extract_join_url("https://vc.feishu.cn/j/999").as_deref(),
            Some("https://vc.feishu.cn/j/999")
        );
        assert!(extract_join_url("https://example.com/not-a-meeting").is_none());
    }

    #[test]
    fn join_url_validation_uses_host_not_substring() {
        assert_eq!(
            extract_join_url("https://zoom.us/j/1").as_deref(),
            Some("https://zoom.us/j/1")
        );
        assert_eq!(
            extract_join_url("https://meeting.tencent.com/x").as_deref(),
            Some("https://meeting.tencent.com/x")
        );
        // Domain in path/query must not be trusted.
        assert!(extract_join_url("https://evil.com/?zoom.us").is_none());
        // Userinfo spoofing must not be trusted.
        assert!(extract_join_url("https://zoom.us@evil.com/j").is_none());
        assert!(extract_join_url("https://evilzoom.us/j/1").is_none());
    }

    #[test]
    fn all_day_event_does_not_shadow_evening_meeting() {
        let now = 1_800_000_000_000;
        let all_day = CalendarEvent {
            id: "all-day".to_string(),
            title: "All day".to_string(),
            start_at: now - 2 * HOUR_MS,
            end_at: now + 12 * HOUR_MS,
            location: None,
            join_url: None,
            all_day: true,
        };
        let meeting = CalendarEvent {
            id: "evening-meeting".to_string(),
            title: "Evening meeting".to_string(),
            start_at: now + 6 * HOUR_MS,
            end_at: now + 7 * HOUR_MS,
            location: None,
            join_url: None,
            all_day: false,
        };

        let selected = select_next_event(&[all_day, meeting], now).unwrap();
        assert_eq!(selected.id, "evening-meeting");
    }

    #[test]
    fn normalizes_webcal_to_https() {
        assert_eq!(
            normalize_ics_url("webcal://example.com/calendar.ics").as_deref(),
            Some("https://example.com/calendar.ics")
        );
        assert_eq!(
            normalize_ics_url("https://example.com/a.ics").as_deref(),
            Some("https://example.com/a.ics")
        );
        assert!(normalize_ics_url("ftp://example.com/a.ics").is_none());
        assert!(normalize_ics_url("   ").is_none());
    }

    #[test]
    fn ongoing_event_wins_over_future_event() {
        let now = 1_800_000_000_000;
        let ongoing = CalendarEvent {
            id: "ongoing".to_string(),
            title: "Ongoing".to_string(),
            start_at: now - 10 * MINUTE_MS,
            end_at: now + 10 * MINUTE_MS,
            location: None,
            join_url: None,
            all_day: false,
        };
        let future = CalendarEvent {
            id: "future".to_string(),
            title: "Future".to_string(),
            start_at: now + HOUR_MS,
            end_at: now + 2 * HOUR_MS,
            location: None,
            join_url: None,
            all_day: false,
        };
        let selected = select_next_event(&[future, ongoing.clone()], now).unwrap();
        assert_eq!(selected.id, "ongoing");
    }

    #[test]
    fn empty_feed_and_disabled_service_return_none() {
        assert!(parse_ics("", 1_800_000_000_000).is_empty());
        assert!(select_next_event(&[], 1_800_000_000_000).is_none());

        let dir = std::env::temp_dir().join(format!("island_calendar_{}", uuid::Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, _log) = EventBus::memory();
        let service = CalendarService::new(storage, events);
        assert!(service.next().is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn disabled_calendar_refresh_clears_cache_and_emits_none() {
        let dir = std::env::temp_dir().join(format!("island_calendar_dis_{}", uuid::Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, log) = EventBus::memory();
        let service = CalendarService::new(storage, events);

        *service.next_event.lock().unwrap() = Some(CalendarEvent {
            id: "stale".to_string(),
            title: "Stale event".to_string(),
            start_at: 1_800_000_000_000,
            end_at: 1_800_000_600_000,
            location: None,
            join_url: None,
            all_day: false,
        });

        let result = service.refresh().await.unwrap();
        assert!(result.is_none());
        assert!(service.next().is_none());
        assert!(service.last_refresh.lock().unwrap().is_none());

        let emitted_null = {
            let guard = log.lock().unwrap();
            guard.iter().any(|(name, value)| {
                name == crate::events::EVENT_CALENDAR_UPDATED && value.is_null()
            })
        };
        assert!(emitted_null);

        // A second call with an empty cache must not emit again.
        let before = log.lock().unwrap().len();
        let result = service.refresh().await.unwrap();
        assert!(result.is_none());
        assert_eq!(log.lock().unwrap().len(), before);

        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod robustness_tests {
    use super::*;

    fn utc_ms(y: i32, mo: u32, d: u32, h: u32, mi: u32, s: u32) -> i64 {
        Utc.with_ymd_and_hms(y, mo, d, h, mi, s)
            .unwrap()
            .timestamp_millis()
    }

    #[test]
    fn parse_ics_respects_event_and_occurrence_limits() {
        let now = utc_ms(2026, 1, 1, 0, 0, 0);
        let single = |idx: usize| {
            format!(
                "BEGIN:VEVENT\r\nUID:e{idx}\r\nSUMMARY:E{idx}\r\nDTSTART:20260102T100000Z\r\nDTEND:20260102T110000Z\r\nEND:VEVENT\r\n"
            )
        };
        let ics = format!(
            "BEGIN:VCALENDAR\r\n{}{}{}END:VCALENDAR\r\n",
            single(1),
            single(2),
            single(3)
        );

        assert_eq!(parse_ics_with_limits(&ics, now, 2, 100).len(), 2);
        assert_eq!(parse_ics_with_limits(&ics, now, 100, 2).len(), 2);

        let daily = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:d\r\nSUMMARY:Daily\r\nDTSTART:20260102T100000Z\r\nDTEND:20260102T110000Z\r\nRRULE:FREQ=DAILY\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        assert_eq!(parse_ics_with_limits(daily, now, 10, 3).len(), 3);
    }

    #[test]
    fn old_daily_event_still_yields_future_occurrences() {
        let now = utc_ms(2026, 1, 1, 0, 0, 0);
        let start_ms = now - 1095 * DAY_MS;
        let dtstart = Local
            .timestamp_millis_opt(start_ms)
            .single()
            .unwrap()
            .format("%Y%m%dT%H%M%S")
            .to_string();
        let ics = format!(
            "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:old\r\nSUMMARY:Old Daily\r\nDTSTART:{dtstart}\r\nRRULE:FREQ=DAILY\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
        );

        let events = parse_ics(&ics, now);
        assert!(!events.is_empty());
        assert!(events.iter().any(|event| event.start_at > now));
    }

    #[test]
    fn private_host_detection_blocks_ssrf_targets() {
        for host in [
            "127.0.0.1",
            "10.1.2.3",
            "192.168.1.5",
            "169.254.1.1",
            "0.0.0.0",
            "255.255.255.255",
            "::1",
            "::",
            "fc00::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "localhost",
            "LOCALHOST.",
        ] {
            assert!(is_private_host(host), "{host} should be private");
        }

        for host in [
            "zoom.us",
            "meeting.tencent.com",
            "example.com",
            "8.8.8.8",
            "172.32.0.1",
        ] {
            assert!(!is_private_host(host), "{host} should be public");
        }
    }
}
