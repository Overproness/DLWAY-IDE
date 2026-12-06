//! Schedules run without the Studio (docs/native-port/17 step J5). While the Studio frame runs its scheduler, it
//! decides what is due and runs it (plan 07 step 3). When it does not (no Studio module has been opened since DLWAY
//! started), Rust runs the plans whose schedule comes due, with the Studio's rules: a time counts as due 2 seconds
//! early; the times that passed while nothing ran make one run, or none when the schedule skips missed times and the
//! last of them is more than 5 minutes old.
//!
//! What Rust did is kept beside the plan (`native-clock.json`: the due time it handled, when, and how it went), and the
//! frame adopts it when its scheduler starts (`src/studio/desktop/host/pipelineClock.ts`), so a time run here is not
//! run again there.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::plan::{self, CatchUp, Schedule};

/// As `DUE_SLACK_MS` and `MISSED_GRACE_MS` in `lib/pipelines/runtime/scheduler.ts`.
pub const DUE_SLACK_MS: i64 = 2_000;
pub const MISSED_GRACE_MS: i64 = 5 * 60_000;
pub const FILE: &str = "native-clock.json";

/// What the native clock last did for a pipeline.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ClockState {
    /// The due time it handled (ran or skipped), epoch milliseconds.
    pub last_due_at: i64,
    /// When it handled it.
    pub last_run_at: i64,
    /// `succeeded`, `failed` or `skipped`.
    pub last_status: String,
    pub last_message: String,
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Due {
    /// Run now, for this due time (the latest that has passed).
    Run(i64),
    /// Its times passed long ago and the schedule skips missed times: note this one as handled.
    Skip(i64),
    /// Nothing is due; the next time, if it has one.
    Wait(Option<i64>),
}

/// What a schedule asks for at `now`, given the due time handled last.
pub fn due(schedule: &Schedule, handled: Option<i64>, now: i64) -> Due {
    let after = handled.unwrap_or(i64::MIN);
    let limit = now + DUE_SLACK_MS;
    let mut missed: Option<i64> = None;
    let mut next: Option<i64> = None;
    for &time in &schedule.due_times {
        if time <= after {
            continue;
        }
        if time <= limit {
            missed = Some(time);
        } else {
            next = Some(time);
            break;
        }
    }
    // Past the list, a plain interval goes on by itself.
    if next.is_none() {
        if let (Some(every), Some(&last)) = (schedule.every_ms.filter(|e| *e > 0), schedule.due_times.last()) {
            if limit > last {
                let latest = last + (limit - last) / every * every;
                if latest > last && latest > after {
                    missed = Some(missed.map_or(latest, |m| m.max(latest)));
                }
            }
            let mut following = if limit >= last { last + ((limit - last) / every + 1) * every } else { last + every };
            while following <= after {
                following += every;
            }
            next = Some(following);
        }
    }
    match missed {
        None => Due::Wait(next),
        Some(time) if schedule.catch_up == CatchUp::Skip && now - time > MISSED_GRACE_MS => Due::Skip(time),
        Some(time) => Due::Run(time),
    }
}

/// The latest due time already dealt with: the one the native clock handled last, or one the Studio ran. The Studio
/// runs a time once it is within 2 seconds, so every time up to the trigger's `lastTriggeredAt` plus that slack was
/// run there (its missed times make one run). This keeps a plan written before the Studio's last run from running
/// that time again.
pub fn handled(plan: &plan::Plan, state: Option<&ClockState>) -> Option<i64> {
    let studio = plan.trigger.as_ref().and_then(|t| t.get("lastTriggeredAt")).and_then(|v| v.as_f64()).map(|at| at as i64 + DUE_SLACK_MS);
    match (state.map(|s| s.last_due_at), studio) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (a, b) => a.or(b),
    }
}

/// What the native clock last did for a pipeline, if anything.
pub fn load_state(root: &Path, pipeline_id: &str) -> Option<ClockState> {
    let path = plan::pipeline_folder(root, pipeline_id).ok()?.join(FILE);
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

pub fn save_state(root: &Path, pipeline_id: &str, state: &ClockState) -> Result<(), String> {
    let folder = plan::pipeline_folder(root, pipeline_id)?;
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(state).map_err(|e| e.to_string())? + "\n";
    let partial = folder.join(format!("{FILE}.partial"));
    fs::write(&partial, text).map_err(|e| e.to_string())?;
    fs::rename(&partial, folder.join(FILE)).map_err(|e| e.to_string())
}

/// What the native clock did for every pipeline of the project, by pipeline id.
pub fn states(root: &Path) -> HashMap<String, ClockState> {
    let Ok(entries) = fs::read_dir(root.join(".dlway").join("pipelines")) else { return HashMap::new() };
    entries
        .flatten()
        .filter_map(|e| {
            let id = e.file_name().to_string_lossy().into_owned();
            load_state(root, &id).map(|state| (id, state))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINUTE: i64 = 60_000;

    fn every(times: &[i64], every_ms: Option<i64>, catch_up: CatchUp) -> Schedule {
        Schedule { due_times: times.to_vec(), every_ms, catch_up }
    }

    #[test]
    fn a_time_is_due_when_it_comes_and_two_seconds_early() {
        let s = every(&[10 * MINUTE, 11 * MINUTE, 12 * MINUTE], None, CatchUp::Once);
        assert_eq!(due(&s, None, 9 * MINUTE), Due::Wait(Some(10 * MINUTE)));
        assert_eq!(due(&s, None, 10 * MINUTE - 1_500), Due::Run(10 * MINUTE));
        // Handled: the next one is waited for.
        assert_eq!(due(&s, Some(10 * MINUTE), 10 * MINUTE + 5), Due::Wait(Some(11 * MINUTE)));
        // The list has run out and nothing goes on from it.
        assert_eq!(due(&s, Some(12 * MINUTE), 20 * MINUTE), Due::Wait(None));
    }

    #[test]
    fn times_missed_while_nothing_ran_make_one_run_or_are_skipped() {
        let once = every(&[10 * MINUTE, 11 * MINUTE, 12 * MINUTE, 60 * MINUTE], None, CatchUp::Once);
        assert_eq!(due(&once, None, 30 * MINUTE), Due::Run(12 * MINUTE));
        assert_eq!(due(&once, Some(12 * MINUTE), 30 * MINUTE), Due::Wait(Some(60 * MINUTE)));
        let skip = Schedule { catch_up: CatchUp::Skip, ..once.clone() };
        assert_eq!(due(&skip, None, 30 * MINUTE), Due::Skip(12 * MINUTE));
        // Within five minutes it is still on time.
        assert_eq!(due(&skip, None, 15 * MINUTE), Due::Run(12 * MINUTE));
    }

    #[test]
    fn an_interval_goes_on_past_its_list() {
        let s = every(&[10 * MINUTE, 15 * MINUTE], Some(5 * MINUTE), CatchUp::Once);
        assert_eq!(due(&s, Some(15 * MINUTE), 17 * MINUTE), Due::Wait(Some(20 * MINUTE)));
        assert_eq!(due(&s, Some(15 * MINUTE), 20 * MINUTE), Due::Run(20 * MINUTE));
        assert_eq!(due(&s, Some(20 * MINUTE), 21 * MINUTE), Due::Wait(Some(25 * MINUTE)));
        // A day later: one run, for the latest time.
        assert_eq!(due(&s, Some(20 * MINUTE), 1_440 * MINUTE + 3 * MINUTE), Due::Run(1_440 * MINUTE));
        assert_eq!(due(&s, Some(1_440 * MINUTE), 1_440 * MINUTE + 3 * MINUTE), Due::Wait(Some(1_445 * MINUTE)));
    }

    #[test]
    fn a_time_the_studio_ran_counts_as_handled() {
        let plan = |trigger: serde_json::Value| -> plan::Plan {
            serde_json::from_value(serde_json::json!({ "format": 1, "pipelineId": "p", "name": "P", "revisionId": "r", "revisionNumber": 1, "loweredAt": 0, "trigger": trigger })).unwrap()
        };
        let state = ClockState { last_due_at: 10 * MINUTE, ..Default::default() };
        assert_eq!(handled(&plan(serde_json::json!(null)), None), None);
        assert_eq!(handled(&plan(serde_json::json!(null)), Some(&state)), Some(10 * MINUTE));
        // The Studio ran its 12-minute time 1.5 s early.
        let ran = plan(serde_json::json!({ "kind": "interval", "everyMinutes": 1, "lastTriggeredAt": 12 * MINUTE - 1_500 }));
        assert_eq!(handled(&ran, Some(&state)), Some(12 * MINUTE + 500));
        let s = every(&[11 * MINUTE, 12 * MINUTE, 13 * MINUTE], None, CatchUp::Once);
        assert_eq!(due(&s, handled(&ran, Some(&state)), 12 * MINUTE + 30_000), Due::Wait(Some(13 * MINUTE)));
    }

    #[test]
    fn what_the_clock_did_is_kept_beside_the_plan() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(load_state(root.path(), "p1"), None);
        let state = ClockState { last_due_at: 5, last_run_at: 6, last_status: "succeeded".into(), last_message: "Saved out/x.csv.".into() };
        save_state(root.path(), "p1", &state).unwrap();
        assert_eq!(load_state(root.path(), "p1"), Some(state.clone()));
        assert_eq!(states(root.path()).get("p1"), Some(&state));
        assert!(save_state(root.path(), "../x", &state).is_err());
    }
}
