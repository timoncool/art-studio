//! A name resolver that fails while the mode without the network is on. The Studio Hub client runs its own
//! background turns that the program cannot stop from outside, so its HTTP client is given this resolver: a
//! turn that falls in the mode finds no address and sends nothing.

use std::sync::atomic::{AtomicBool, Ordering};

use reqwest::dns::{Addrs, Name, Resolve, Resolving};

static OFFLINE: AtomicBool = AtomicBool::new(false);

/// Takes the mode of the settings for the clients built with [`Offline`].
pub(crate) fn follow(models_root: &std::path::Path) {
    OFFLINE.store(super::offline(models_root), Ordering::SeqCst);
}

/// Whether the clients built with [`Offline`] are told to find no address now.
#[cfg(test)]
pub(crate) fn following() -> bool {
    OFFLINE.load(Ordering::SeqCst)
}

pub(crate) struct Offline;

impl Resolve for Offline {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            if OFFLINE.load(Ordering::SeqCst) {
                return Err(format!("{}: the mode without the network is on", name.as_str()).into());
            }
            let addrs: Addrs = Box::new(tokio::net::lookup_host((name.as_str(), 0)).await?.collect::<Vec<_>>().into_iter());
            Ok(addrs)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn a_name_is_not_resolved_in_the_mode_without_the_network() {
        let _held = crate::netpolicy::TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let root = tempfile::tempdir().unwrap();
        let name = || -> Name { "localhost".parse().expect("a name") };
        crate::engines::selection::set_selection(root.path(), super::super::OFFLINE_KEY, "on").unwrap();
        follow(root.path());
        let refused = match Offline.resolve(name()).await {
            Err(e) => e.to_string(),
            Ok(_) => panic!("resolved while offline"),
        };
        assert!(refused.contains("mode without the network"), "{refused}");
        crate::engines::selection::set_selection(root.path(), super::super::OFFLINE_KEY, "off").unwrap();
        follow(root.path());
        assert!(Offline.resolve(name()).await.is_ok());
    }
}
