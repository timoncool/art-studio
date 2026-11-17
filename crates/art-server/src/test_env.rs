//! Tests that change the process environment take this lock first: the tests of a binary run in parallel and the
//! environment is shared. What a guard changed is put back when it is dropped, a panic included.

use std::ffi::OsString;

static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(crate) struct EnvGuard {
    _held: tokio::sync::MutexGuard<'static, ()>,
    before: Vec<(String, Option<OsString>)>,
}

impl EnvGuard {
    pub(crate) async fn take() -> EnvGuard {
        EnvGuard { _held: LOCK.lock().await, before: Vec::new() }
    }

    /// For tests that are not async.
    pub(crate) fn take_blocking() -> EnvGuard {
        EnvGuard { _held: LOCK.blocking_lock(), before: Vec::new() }
    }

    fn remember(&mut self, name: &str) {
        if !self.before.iter().any(|(known, _)| known == name) {
            self.before.push((name.to_string(), std::env::var_os(name)));
        }
    }

    pub(crate) fn set(&mut self, name: &str, value: impl AsRef<std::ffi::OsStr>) {
        self.remember(name);
        std::env::set_var(name, value);
    }

    pub(crate) fn remove(&mut self, name: &str) {
        self.remember(name);
        std::env::remove_var(name);
    }
}

impl Drop for EnvGuard {
    fn drop(&mut self) {
        for (name, value) in self.before.drain(..).rev() {
            match value {
                Some(value) => std::env::set_var(&name, value),
                None => std::env::remove_var(&name),
            }
        }
    }
}
