//! The log files beside `server.log`: `operations.log` (how long things took) and `input.log` (what
//! was typed, while the viewer records it). One JSON object per line; see [`crate::log_report`] for
//! what they may hold.

use std::io::Write as _;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tracing_appender::non_blocking::NonBlocking;

use crate::protocol::LogFileMaxMb;

/// The size a log file may reach, in bytes, shared by every open file so a change applies at once.
#[derive(Clone)]
pub struct LogSizeLimit(Arc<AtomicU64>);

impl LogSizeLimit {
    pub fn bytes(bytes: u64) -> Self {
        Self(Arc::new(AtomicU64::new(bytes)))
    }

    pub fn get(&self) -> u64 {
        self.0.load(Ordering::Relaxed)
    }

    pub fn set(&self, max: LogFileMaxMb) {
        self.0.store(max.bytes(), Ordering::Relaxed);
    }
}

impl From<LogFileMaxMb> for LogSizeLimit {
    fn from(max: LogFileMaxMb) -> Self {
        Self::bytes(max.bytes())
    }
}

impl Default for LogSizeLimit {
    fn default() -> Self {
        LogFileMaxMb::default().into()
    }
}

/// Whether a log file takes new lines, shared with its writer so a change applies at the next line.
/// The file itself is kept either way.
#[derive(Clone)]
pub struct LogSwitch(Arc<AtomicBool>);

impl LogSwitch {
    pub fn new(on: bool) -> Self {
        Self(Arc::new(AtomicBool::new(on)))
    }

    pub fn is_on(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }

    pub fn set(&self, on: bool) {
        self.0.store(on, Ordering::Relaxed);
    }
}

impl From<bool> for LogSwitch {
    fn from(on: bool) -> Self {
        Self::new(on)
    }
}

impl Default for LogSwitch {
    fn default() -> Self {
        Self::new(true)
    }
}

/// Without files (the default) every line is dropped.
#[derive(Default)]
pub struct Logs {
    pub(crate) limit: LogSizeLimit,
    pub(crate) version: Option<String>,
    pub(crate) server_log: LogSwitch,
    pub(crate) operations_log: LogSwitch,
    pub(crate) operations: Option<Mutex<NonBlocking>>,
    pub(crate) input: Option<Mutex<NonBlocking>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OperationLine<'a, T> {
    at: String,
    version: Option<&'a str>,
    side: Side,
    /// The machine's one-minute load average when the line was written, so timings taken under
    /// different loads are not compared as if they were alike.
    #[serde(skip_serializing_if = "Option::is_none")]
    load_avg: Option<f64>,
    #[serde(flatten)]
    operation: &'a T,
}

#[derive(Serialize)]
struct InputLine<'a, T> {
    version: Option<&'a str>,
    #[serde(flatten)]
    entry: &'a T,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Client,
    Server,
}

impl Logs {
    pub fn set_max(&self, max: LogFileMaxMb) {
        self.limit.set(max);
    }

    pub fn set_server_log_enabled(&self, on: bool) {
        self.server_log.set(on);
    }

    pub fn set_operations_log_enabled(&self, on: bool) {
        self.operations_log.set(on);
    }

    /// Appends one operation to `operations.log`, as having ended `ago` before now.
    pub fn operation<T: Serialize>(&self, side: Side, ago: Duration, operation: &T) {
        if !self.operations_log.is_on() {
            return;
        }
        let ended = SystemTime::now().checked_sub(ago).unwrap_or(UNIX_EPOCH);
        append(
            &self.operations,
            &OperationLine {
                at: utc_timestamp(ended),
                version: self.version.as_deref(),
                side,
                load_avg: one_minute_load_average(),
                operation,
            },
        );
    }

    pub fn input<T: Serialize>(&self, entry: &T) {
        append(
            &self.input,
            &InputLine {
                version: self.version.as_deref(),
                entry,
            },
        );
    }
}

/// Rounded to one decimal; `None` where the OS does not report it.
fn one_minute_load_average() -> Option<f64> {
    let mut loads = [0.0_f64; 1];
    // SAFETY: the buffer holds as many samples as are asked for.
    let filled = unsafe { libc::getloadavg(loads.as_mut_ptr(), 1) };
    (filled == 1).then(|| (loads[0] * 10.0).round() / 10.0)
}

fn append<T: Serialize>(file: &Option<Mutex<NonBlocking>>, line: &T) {
    let Some(file) = file else { return };
    let Ok(mut bytes) = serde_json::to_vec(line) else {
        return;
    };
    bytes.push(b'\n');
    if let Ok(mut file) = file.lock() {
        let _ = file.write_all(&bytes);
    }
}

/// `time` as UTC ISO-8601 to the millisecond.
fn utc_timestamp(time: SystemTime) -> String {
    let since = time.duration_since(UNIX_EPOCH).unwrap_or_default();
    let secs = since.as_secs();
    let (year, month, day) = civil_from_days((secs / 86_400) as i64);
    let time = secs % 86_400;
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        time / 3_600,
        time % 3_600 / 60,
        time % 60,
        since.subsec_millis()
    )
}

/// The proleptic-Gregorian date of a day counted from the Unix epoch (Howard Hinnant's
/// `civil_from_days`).
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(month <= 2), month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamps_are_utc_to_the_millisecond() {
        let at = |ms| utc_timestamp(UNIX_EPOCH + Duration::from_millis(ms));
        assert_eq!(at(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(at(1_709_164_800_007), "2024-02-29T00:00:00.007Z");
        assert_eq!(at(1_704_067_199_999), "2023-12-31T23:59:59.999Z");
    }

    #[test]
    fn both_switchable_logs_are_on_by_default() {
        let logs = Logs::default();
        assert!(logs.server_log.is_on() && logs.operations_log.is_on());
    }

    #[test]
    fn without_files_a_line_goes_nowhere() {
        Logs::default().operation(
            Side::Server,
            Duration::ZERO,
            &serde_json::json!({"op": "x"}),
        );
    }
}
