use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;
use tracing::debug;

use crate::core::storage::Storage;
use crate::models::{now_millis, MediaSnapshot};

const NEGATIVE_CACHE_TTL: Duration = Duration::from_secs(300);
const MAX_MEMORY_CACHE_ENTRIES: usize = 256;
const LYRIC_LOOKAHEAD_SEC: f64 = 0.25;
const REAL_POS_MOVE_EPSILON_SEC: f64 = 0.05;
const REAL_POS_RESYNC_THRESHOLD_SEC: f64 = 1.5;

const WEB_SUFFIXES: &[&str] = &[
    " - youtube music",
    " - youtube",
    " - 网易云音乐",
    " - qq音乐",
    " - 酷狗音乐",
    " - 酷我音乐",
    " - spotify",
    " - apple music",
    " - 哔哩哔哩",
    "_哔哩哔哩_bilibili",
    " - bilibili",
    " | bilibili",
    " - soundcloud",
];

const NOISE_BRACKET_KEYWORDS: &[&str] = &[
    "official video",
    "official music video",
    "official audio",
    "official mv",
    "official lyric",
    "lyric video",
    "lyrics",
    "music video",
    "mv",
    "官方mv",
    "官方版",
    "纯享",
    "live",
    "现场",
    "hd",
    "4k",
    "feat.",
    "ft.",
    "audio",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CleanedTrack {
    pub title: String,
    pub artist: String,
    pub alt_swapped: Option<(String, String)>,
    pub track_key: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct LrcLine {
    pub time_sec: f64,
    pub text: String,
}

#[derive(Debug, Clone)]
enum CacheEntry {
    Found(Vec<LrcLine>),
    NotFound(Instant),
}

#[derive(Debug)]
pub struct PlaybackClockTracker {
    current_track_key: Option<String>,
    virtual_pos_sec: f64,
    last_raw_pos_sec: f64,
    last_tick: Option<Instant>,
}

impl Default for PlaybackClockTracker {
    fn default() -> Self {
        Self {
            current_track_key: None,
            virtual_pos_sec: 0.0,
            last_raw_pos_sec: 0.0,
            last_tick: None,
        }
    }
}

impl PlaybackClockTracker {
    pub fn reset(&mut self) {
        self.current_track_key = None;
        self.virtual_pos_sec = 0.0;
        self.last_raw_pos_sec = 0.0;
        self.last_tick = None;
    }

    pub fn resolve_at(
        &mut self,
        track_key: &str,
        is_playing: bool,
        raw_pos_sec: f64,
        duration_sec: f64,
        now: Instant,
    ) -> f64 {
        let clamped_raw = if raw_pos_sec.is_finite() {
            raw_pos_sec.max(0.0)
        } else {
            0.0
        };
        let valid_duration = if duration_sec.is_finite() && duration_sec > 0.0 {
            Some(duration_sec)
        } else {
            None
        };

        let track_changed = self.current_track_key.as_deref() != Some(track_key);
        if track_changed {
            self.current_track_key = Some(track_key.to_string());
            self.virtual_pos_sec = clamped_raw;
            self.last_raw_pos_sec = clamped_raw;
            self.last_tick = Some(now);
            return self.virtual_pos_sec;
        }

        let dt = self
            .last_tick
            .map(|prev| now.saturating_duration_since(prev).as_secs_f64())
            .unwrap_or(0.0)
            .clamp(0.0, 5.0);

        let raw_moved = (clamped_raw - self.last_raw_pos_sec).abs() > REAL_POS_MOVE_EPSILON_SEC;

        if is_playing {
            let predicted = self.virtual_pos_sec + dt;
            if raw_moved {
                // Real player position moved (either normal progression or explicit seek): align directly
                self.virtual_pos_sec = clamped_raw;
            } else {
                // Real position stalled (e.g., NetEase legacy SMTC or web player reporting 0)
                self.virtual_pos_sec = predicted;
            }
        } else if raw_moved
            && (clamped_raw - self.virtual_pos_sec).abs() > REAL_POS_RESYNC_THRESHOLD_SEC
        {
            // User scrubbed while paused
            self.virtual_pos_sec = clamped_raw;
        }

        if let Some(dur) = valid_duration {
            self.virtual_pos_sec = self.virtual_pos_sec.min(dur);
        }

        self.last_raw_pos_sec = clamped_raw;
        self.last_tick = Some(now);
        self.virtual_pos_sec
    }
}

#[derive(Clone)]
pub struct LyricsService {
    storage: Storage,
    http: reqwest::Client,
    cache: Arc<Mutex<HashMap<String, CacheEntry>>>,
    in_flight: Arc<Mutex<HashSet<String>>>,
    clock: Arc<Mutex<PlaybackClockTracker>>,
}

impl LyricsService {
    pub fn new(storage: Storage) -> Self {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(10))
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            storage,
            http,
            cache: Arc::new(Mutex::new(HashMap::new())),
            in_flight: Arc::new(Mutex::new(HashSet::new())),
            clock: Arc::new(Mutex::new(PlaybackClockTracker::default())),
        }
    }

    pub fn reset_clock(&self) {
        if let Ok(mut guard) = self.clock.lock() {
            guard.reset();
        }
    }

    /// Enriches a `MediaSnapshot` with virtual-clock-compensated `position_sec` and real-time
    /// `lyric_line`. Never blocks on network requests: cache misses spawn a single-flight
    /// background fetch that populates both SQLite and in-memory caches.
    pub fn enrich_snapshot(&self, snap: &mut MediaSnapshot) {
        let cleaned = clean_track_query(&snap.title, &snap.artist);
        if cleaned.track_key.is_empty() {
            return;
        }

        let effective_pos = if let Ok(mut clock) = self.clock.lock() {
            clock.resolve_at(
                &cleaned.track_key,
                snap.is_playing,
                snap.position_sec,
                snap.duration_sec,
                Instant::now(),
            )
        } else {
            snap.position_sec
        };
        snap.position_sec = (effective_pos * 100.0).round() / 100.0;

        if let Some(lines) = self.lookup_cached_lines(&cleaned.track_key) {
            snap.lyric_line = find_lyric_at(&lines, snap.position_sec);
            return;
        }

        self.spawn_fetch_if_needed(cleaned);
    }

    fn lookup_cached_lines(&self, track_key: &str) -> Option<Vec<LrcLine>> {
        if let Ok(mut cache) = self.cache.lock() {
            if let Some(entry) = cache.get(track_key) {
                match entry {
                    CacheEntry::Found(lines) => return Some(lines.clone()),
                    CacheEntry::NotFound(at) => {
                        if at.elapsed() < NEGATIVE_CACHE_TTL {
                            return Some(Vec::new());
                        }
                        cache.remove(track_key);
                    }
                }
            }
        }

        if let Ok(Some((lrc_text, _source, _fetched_at))) = self.storage.get_cached_lyrics(track_key)
        {
            let lines = parse_lrc(&lrc_text);
            self.insert_memory_cache(track_key.to_string(), CacheEntry::Found(lines.clone()));
            return Some(lines);
        }

        None
    }

    fn insert_memory_cache(&self, key: String, entry: CacheEntry) {
        if let Ok(mut cache) = self.cache.lock() {
            if cache.len() >= MAX_MEMORY_CACHE_ENTRIES && !cache.contains_key(&key) {
                cache.clear();
            }
            cache.insert(key, entry);
        }
    }

    fn spawn_fetch_if_needed(&self, cleaned: CleanedTrack) {
        {
            let Ok(mut inflight) = self.in_flight.lock() else {
                return;
            };
            if !inflight.insert(cleaned.track_key.clone()) {
                return;
            }
        }

        let service = self.clone();
        tauri::async_runtime::spawn(async move {
            let key = cleaned.track_key.clone();
            let result = service.fetch_lyrics_dual_source(&cleaned).await;
            match result {
                Some((lrc_text, source)) => {
                    let lines = parse_lrc(&lrc_text);
                    if !lines.is_empty() {
                        let _ =
                            service
                                .storage
                                .upsert_cached_lyrics(&key, &lrc_text, &source, now_millis());
                        service.insert_memory_cache(key.clone(), CacheEntry::Found(lines));
                        debug!(track = %key, source = %source, "Cached synced lyrics");
                    } else {
                        service.insert_memory_cache(key.clone(), CacheEntry::NotFound(Instant::now()));
                    }
                }
                None => {
                    service.insert_memory_cache(key.clone(), CacheEntry::NotFound(Instant::now()));
                }
            }

            if let Ok(mut inflight) = service.in_flight.lock() {
                inflight.remove(&key);
            }
        });
    }

    async fn fetch_lyrics_dual_source(&self, cleaned: &CleanedTrack) -> Option<(String, String)> {
        // 1. NetEase Cloud Music (best hit rate for CJK & Chinese tracks)
        if let Some(lrc) = self
            .fetch_netease_lyrics(&cleaned.title, &cleaned.artist)
            .await
        {
            return Some((lrc, "netease".to_string()));
        }

        if let Some((alt_title, alt_artist)) = &cleaned.alt_swapped {
            if let Some(lrc) = self.fetch_netease_lyrics(alt_title, alt_artist).await {
                return Some((lrc, "netease".to_string()));
            }
        }

        // 2. LRCLIB fallback (free, keyless, strong international catalog)
        if let Some(lrc) = self
            .fetch_lrclib_lyrics(&cleaned.title, &cleaned.artist)
            .await
        {
            return Some((lrc, "lrclib".to_string()));
        }

        if let Some((alt_title, alt_artist)) = &cleaned.alt_swapped {
            if let Some(lrc) = self.fetch_lrclib_lyrics(alt_title, alt_artist).await {
                return Some((lrc, "lrclib".to_string()));
            }
        }

        None
    }

    async fn fetch_netease_lyrics(&self, title: &str, artist: &str) -> Option<String> {
        let query = if artist.is_empty() {
            title.to_string()
        } else {
            format!("{title} {artist}")
        };
        if query.trim().is_empty() {
            return None;
        }

        let search_resp = self
            .http
            .post("https://music.163.com/api/search/get/web")
            .header("Referer", "https://music.163.com/")
            .form(&[
                ("s", query.as_str()),
                ("type", "1"),
                ("offset", "0"),
                ("limit", "6"),
            ])
            .send()
            .await
            .ok()?;

        if !search_resp.status().is_success() {
            return None;
        }
        let body: Value = search_resp.json().await.ok()?;
        let songs = body.pointer("/result/songs")?.as_array()?;
        let song_id = pick_best_netease_song_id(songs, title, artist)?;

        let lyric_url = format!(
            "https://music.163.com/api/song/lyric?id={song_id}&lv=1&kv=1&tv=-1"
        );
        let lyric_resp = self
            .http
            .get(&lyric_url)
            .header("Referer", "https://music.163.com/")
            .send()
            .await
            .ok()?;
        if !lyric_resp.status().is_success() {
            return None;
        }
        let lyric_json: Value = lyric_resp.json().await.ok()?;
        let lrc = lyric_json.pointer("/lrc/lyric")?.as_str()?.trim();
        if parse_lrc(lrc).len() >= 2 {
            Some(lrc.to_string())
        } else {
            None
        }
    }

    async fn fetch_lrclib_lyrics(&self, title: &str, artist: &str) -> Option<String> {
        if title.trim().is_empty() {
            return None;
        }

        if !artist.trim().is_empty() {
            let direct = self
                .http
                .get("https://lrclib.net/api/get")
                .query(&[("track_name", title), ("artist_name", artist)])
                .send()
                .await
                .ok();
            if let Some(resp) = direct.filter(|r| r.status().is_success()) {
                if let Ok(json) = resp.json::<Value>().await {
                    if let Some(synced) = json
                        .get("syncedLyrics")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty() && parse_lrc(s).len() >= 2)
                    {
                        return Some(synced.to_string());
                    }
                }
            }
        }

        let q = if artist.trim().is_empty() {
            title.to_string()
        } else {
            format!("{title} {artist}")
        };

        let resp = self
            .http
            .get("https://lrclib.net/api/search")
            .query(&[("q", q.as_str())])
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let arr = resp.json::<Value>().await.ok()?;
        for item in arr.as_array()? {
            if let Some(synced) = item
                .get("syncedLyrics")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty() && parse_lrc(s).len() >= 2)
            {
                return Some(synced.to_string());
            }
        }

        None
    }
}

fn pick_best_netease_song_id(songs: &[Value], title: &str, artist: &str) -> Option<i64> {
    let title_lc = title.trim().to_lowercase();
    let artist_lc = artist.trim().to_lowercase();

    let mut best: Option<(i32, i64)> = None;
    for song in songs {
        let Some(id) = song.get("id").and_then(Value::as_i64) else {
            continue;
        };
        let mut score = 0i32;
        if let Some(name) = song.get("name").and_then(Value::as_str) {
            let name_lc = name.trim().to_lowercase();
            if name_lc == title_lc {
                score += 10;
            } else if name_lc.contains(&title_lc) || title_lc.contains(&name_lc) {
                score += 5;
            }
        }
        if !artist_lc.is_empty() {
            if let Some(artists) = song.get("artists").and_then(Value::as_array) {
                for a in artists {
                    if let Some(a_name) = a.get("name").and_then(Value::as_str) {
                        let a_lc = a_name.trim().to_lowercase();
                        if a_lc == artist_lc
                            || a_lc.contains(&artist_lc)
                            || artist_lc.contains(&a_lc)
                        {
                            score += 8;
                            break;
                        }
                    }
                }
            }
        }

        if best.is_none_or(|(best_score, _)| score > best_score) {
            best = Some((score, id));
        }
    }

    best.map(|(_, id)| id)
}

/// Cleans raw desktop / web media titles and artists into normalized search queries.
pub fn clean_track_query(raw_title: &str, raw_artist: &str) -> CleanedTrack {
    let mut title = strip_web_suffixes(raw_title.trim());
    let mut artist = strip_web_suffixes(raw_artist.trim());

    title = strip_noise_brackets(&title);
    artist = strip_noise_brackets(&artist);

    let mut alt_swapped = None;

    if artist.is_empty() {
        if let Some((left, right)) = split_title_artist(&title) {
            let clean_left = strip_noise_brackets(left);
            let clean_right = strip_noise_brackets(right);
            if !clean_left.is_empty() && !clean_right.is_empty() {
                alt_swapped = Some((clean_right.clone(), clean_left.clone()));
                title = clean_left;
                artist = clean_right;
            }
        }
    }

    let title = collapse_spaces(&title);
    let artist = collapse_spaces(&artist);

    let track_key = if title.is_empty() && artist.is_empty() {
        String::new()
    } else {
        format!("{}||{}", title.to_lowercase(), artist.to_lowercase())
    };

    CleanedTrack {
        title,
        artist,
        alt_swapped,
        track_key,
    }
}

fn strip_web_suffixes(input: &str) -> String {
    let mut current = input.trim().to_string();
    loop {
        let lower = current.to_lowercase();
        let mut stripped = false;
        for suffix in WEB_SUFFIXES {
            if lower.ends_with(suffix) {
                let new_len = current.len().saturating_sub(suffix.len());
                if current.is_char_boundary(new_len) {
                    current = current[..new_len].trim().to_string();
                    stripped = true;
                    break;
                }
            }
        }
        if !stripped {
            break;
        }
    }
    current
}

fn strip_noise_brackets(input: &str) -> String {
    let pairs = [('(', ')'), ('[', ']'), ('【', '】'), ('（', '）')];
    let mut text = input.to_string();

    for (open, close) in pairs {
        let mut out = String::with_capacity(text.len());
        let mut rest = text.as_str();
        while let Some(start) = rest.find(open) {
            out.push_str(&rest[..start]);
            let after_open = &rest[start + open.len_utf8()..];
            if let Some(end_rel) = after_open.find(close) {
                let inside = &after_open[..end_rel];
                let inside_lc = inside.trim().to_lowercase();
                let is_noise = NOISE_BRACKET_KEYWORDS
                    .iter()
                    .any(|kw| inside_lc.contains(kw));
                if !is_noise {
                    out.push(open);
                    out.push_str(inside);
                    out.push(close);
                }
                rest = &after_open[end_rel + close.len_utf8()..];
            } else {
                out.push(open);
                rest = after_open;
            }
        }
        out.push_str(rest);
        text = out;
    }

    collapse_spaces(&text)
}

fn split_title_artist(input: &str) -> Option<(&str, &str)> {
    for sep in [" - ", " – ", " — "] {
        if let Some((left, right)) = input.split_once(sep) {
            let l = left.trim();
            let r = right.trim();
            if !l.is_empty() && !r.is_empty() {
                return Some((l, r));
            }
        }
    }
    None
}

fn collapse_spaces(input: &str) -> String {
    input.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Parses standard & multi-timestamp LRC text into time-sorted lines.
/// Supports `[mm:ss.xx]`, `[mm:ss.xxx]`, `[mm:ss:xx]`, `[mm:ss]`, and `[offset:ms]`.
pub fn parse_lrc(lrc: &str) -> Vec<LrcLine> {
    let mut offset_sec = 0.0_f64;
    let mut lines: Vec<LrcLine> = Vec::new();

    for raw_line in lrc.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }

        if let Some(rest) = trimmed
            .strip_prefix("[offset:")
            .and_then(|s| s.strip_suffix(']'))
        {
            if let Ok(ms) = rest.trim().parse::<f64>() {
                offset_sec = ms / 1000.0;
            }
            continue;
        }

        let mut timestamps: Vec<f64> = Vec::new();
        let mut cursor = trimmed;

        while cursor.starts_with('[') {
            let Some(close_idx) = cursor.find(']') else {
                break;
            };
            let tag = &cursor[1..close_idx];
            if let Some(sec) = parse_lrc_timestamp(tag) {
                timestamps.push(sec);
                cursor = &cursor[close_idx + 1..];
            } else {
                // Metadata tag like [ti:...] or [ar:...]
                timestamps.clear();
                cursor = "";
                break;
            }
        }

        if timestamps.is_empty() {
            continue;
        }

        let lyric_text = cursor.trim().to_string();
        for ts in timestamps {
            let adjusted = (ts - offset_sec).max(0.0);
            lines.push(LrcLine {
                time_sec: adjusted,
                text: lyric_text.clone(),
            });
        }
    }

    lines.sort_by(|a, b| {
        a.time_sec
            .partial_cmp(&b.time_sec)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    lines
}

fn parse_lrc_timestamp(tag: &str) -> Option<f64> {
    let trimmed = tag.trim();
    let (min_str, sec_part) = trimmed.split_once(':')?;
    let mins: f64 = min_str.parse::<u32>().ok()? as f64;

    let (secs_str, frac_str) = if let Some((s, f)) = sec_part.split_once('.') {
        (s, Some(f))
    } else if let Some((s, f)) = sec_part.split_once(':') {
        (s, Some(f))
    } else {
        (sec_part, None)
    };

    let secs: f64 = secs_str.parse::<u32>().ok()? as f64;
    if secs >= 60.0 {
        return None;
    }

    let frac: f64 = match frac_str {
        None => 0.0,
        Some(f) if f.is_empty() => 0.0,
        Some(f) => {
            let val = f.parse::<u32>().ok()? as f64;
            match f.len() {
                1 => val / 10.0,
                2 => val / 100.0,
                3 => val / 1000.0,
                n => val / 10_f64.powi(n as i32),
            }
        }
    };

    Some(mins * 60.0 + secs + frac)
}

/// Binary searches for the active lyric line at `position_sec`.
pub fn find_lyric_at(lines: &[LrcLine], position_sec: f64) -> Option<String> {
    if lines.is_empty() || !position_sec.is_finite() {
        return None;
    }
    let query = (position_sec + LYRIC_LOOKAHEAD_SEC).max(0.0);
    let idx = lines.partition_point(|line| line.time_sec <= query);
    if idx == 0 {
        return None;
    }
    let text = lines[idx - 1].text.trim();
    if text.is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_track_query_strips_web_noise_and_splits_artist() {
        let c1 = clean_track_query("晴天 - 周杰伦 (Official MV) - 网易云音乐", "");
        assert_eq!(c1.title, "晴天");
        assert_eq!(c1.artist, "周杰伦");
        assert_eq!(c1.alt_swapped, Some(("周杰伦".to_string(), "晴天".to_string())));

        let c2 = clean_track_query("Blinding Lights (Official Video) - YouTube", "The Weeknd");
        assert_eq!(c2.title, "Blinding Lights");
        assert_eq!(c2.artist, "The Weeknd");
        assert!(c2.alt_swapped.is_none());

        let c3 = clean_track_query("稻香【纯享】 (Live) - 哔哩哔哩", "周杰伦");
        assert_eq!(c3.title, "稻香");
        assert_eq!(c3.artist, "周杰伦");
    }

    #[test]
    fn parse_lrc_handles_multi_timestamps_milliseconds_and_offset() {
        let raw = "\
[ti:晴天]
[ar:周杰伦]
[offset:500]
[00:10.50][01:02.250]故事的小黄花
[00:15.00]从出生那年就飘着
[00:20:50]
";
        let lines = parse_lrc(raw);
        assert_eq!(lines.len(), 4);
        assert!((lines[0].time_sec - 10.0).abs() < 1e-6);
        assert_eq!(lines[0].text, "故事的小黄花");
        assert!((lines[1].time_sec - 14.5).abs() < 1e-6);
        assert_eq!(lines[1].text, "从出生那年就飘着");
        assert!((lines[2].time_sec - 20.0).abs() < 1e-6);
        assert_eq!(lines[2].text, "");
        assert!((lines[3].time_sec - 61.75).abs() < 1e-6);
        assert_eq!(lines[3].text, "故事的小黄花");
    }

    #[test]
    fn find_lyric_at_binary_searches_and_handles_instrumental_breaks() {
        let lines = parse_lrc(
            "[00:05.00]第一句\n[00:10.00]第二句\n[00:15.00]\n[00:20.00]第三句\n",
        );

        assert_eq!(find_lyric_at(&lines, 2.0), None);
        assert_eq!(find_lyric_at(&lines, 4.8).as_deref(), Some("第一句"));
        assert_eq!(find_lyric_at(&lines, 9.0).as_deref(), Some("第一句"));
        assert_eq!(find_lyric_at(&lines, 10.1).as_deref(), Some("第二句"));
        assert_eq!(find_lyric_at(&lines, 15.5), None);
        assert_eq!(find_lyric_at(&lines, 25.0).as_deref(), Some("第三句"));
    }

    #[test]
    fn virtual_clock_advances_when_stalled_pauses_and_resyncs_on_seek() {
        let mut clock = PlaybackClockTracker::default();
        let t0 = Instant::now();

        // Start playing at stalled raw position 0
        let p0 = clock.resolve_at("song_a||artist", true, 0.0, 240.0, t0);
        assert!((p0 - 0.0).abs() < 1e-6);

        // 2 seconds later, raw SMTC is still stuck at 0.0 -> virtual clock advances to 2.0
        let p1 = clock.resolve_at("song_a||artist", true, 0.0, 240.0, t0 + Duration::from_secs(2));
        assert!((p1 - 2.0).abs() < 1e-3);

        // Paused for 3 seconds -> virtual position stays frozen at 2.0
        let p2 = clock.resolve_at("song_a||artist", false, 0.0, 240.0, t0 + Duration::from_secs(5));
        assert!((p2 - 2.0).abs() < 1e-3);

        // Real player jumps to 80.0 (seek) -> immediately aligns
        let p3 = clock.resolve_at("song_a||artist", true, 80.0, 240.0, t0 + Duration::from_secs(6));
        assert!((p3 - 80.0).abs() < 1e-3);

        // Track switches -> resets to new track's raw position
        let p4 = clock.resolve_at("song_b||artist", true, 0.0, 200.0, t0 + Duration::from_secs(7));
        assert!((p4 - 0.0).abs() < 1e-6);
    }
}
