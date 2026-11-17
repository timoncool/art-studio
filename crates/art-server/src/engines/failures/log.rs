//! The crash the log of the run before this one ends with. A crash writes its line with its code and the module it
//! came from (`diagnostics::crash`) and the process is gone; the next start reads that line.

use serde::Serialize;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Crash {
    /// `crash` for an exception of the system, `panic` for a panic of the program's own code.
    pub(crate) kind: &'static str,
    pub(crate) when: String,
    /// The exception code, `0xC0000005`; none for a panic.
    pub(crate) code: Option<String>,
    pub(crate) module: Option<String>,
    pub(crate) detail: String,
}

fn is_start(line: &str) -> bool {
    line.starts_with("==== Art Studio ")
}

fn parse(line: &str) -> Option<Crash> {
    // a panic is not here: the queue catches the panics of a job and the run goes on, so a [PANIC] line does not
    // say the run ended badly
    let (kind, marker) = if line.contains(" [CRASH] ") { ("crash", " [CRASH] ") } else { return None };
    let (when, rest) = line.split_once(marker)?;
    let code = rest.strip_prefix("exception ").and_then(|tail| tail.split_whitespace().next()).map(|code| format!("0x{}", code.trim_start_matches("0x").to_ascii_uppercase()));
    let module = rest.split(" in ").nth(1).and_then(|tail| tail.split(" at offset ").next()).map(str::to_string);
    Some(Crash { kind, when: when.trim().to_string(), code: code.filter(|_| kind == "crash"), module, detail: rest.to_string() })
}

/// The last crash of the run before the latest start in `log`; none when that run ended without one or there was
/// no run before. The latest start's own lines are of the run that reads this.
pub(crate) fn previous_run_crash(log: &str) -> Option<Crash> {
    let mut runs: Vec<Vec<&str>> = Vec::new();
    for line in log.lines() {
        if is_start(line) {
            runs.push(Vec::new());
        } else if let Some(run) = runs.last_mut() {
            run.push(line);
        }
    }
    let before = runs.len().checked_sub(2)?;
    runs[before].iter().rev().find_map(|line| parse(line))
}
