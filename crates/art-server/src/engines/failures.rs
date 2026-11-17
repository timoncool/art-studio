//! The engine's failures in words with an action: why it did not start (no library, a library the system does not
//! have, a build for another processor, a processor below the floor) and what a crash code of the log means.
//! The engine runs in the program's own process, so a crash is seen only afterwards, in the log of the run that
//! ended; a failure to load comes back as an error of the engine and is told here.

mod floor;
mod log;
mod table;

pub(crate) use floor::floor;
#[cfg(test)]
pub(crate) use floor::{floor_of, Floor, FLOOR};
pub(crate) use log::{previous_run_crash, Crash};
pub(crate) use table::{crash_table, explain_engine, explain_exception, Distro};
#[cfg(test)]
pub(crate) use table::linux_command;

#[cfg(test)]
mod tests;
