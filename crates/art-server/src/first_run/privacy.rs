//! What leaves the computer, where to, whether it is on now and how to turn it off, as the table of Settings →
//! Privacy; and the ids of the consents a person may give and take back.

use serde::Serialize;

/// The consents: a question the window stops asking once the person said "do not ask again".
pub(crate) fn consent_ids() -> [&'static str; 1] {
    ["download"]
}

/// What the table needs to know about the computer now.
pub(crate) struct Inputs {
    pub(crate) statistics: bool,
    pub(crate) offline: bool,
    pub(crate) mode: &'static str,
    pub(crate) cloud_key: bool,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct Row {
    pub(crate) id: &'static str,
    pub(crate) what: String,
    pub(crate) to: String,
    pub(crate) on: bool,
    pub(crate) how_off: String,
}

pub(crate) fn privacy_table(now: &Inputs) -> Vec<Row> {
    let fetches = !now.offline;
    vec![
        Row { id: "statistics", what: t!("privacy-statistics-what"), to: t!("privacy-statistics-to"), on: now.statistics, how_off: t!("privacy-statistics-off") },
        Row { id: "news", what: t!("privacy-news-what"), to: t!("privacy-news-to"), on: fetches && now.statistics, how_off: t!("privacy-news-off") },
        Row { id: "models", what: t!("privacy-models-what"), to: t!("privacy-models-to"), on: fetches, how_off: t!("privacy-offline-off") },
        Row { id: "catalogue", what: t!("privacy-catalogue-what"), to: t!("privacy-catalogue-to"), on: fetches, how_off: t!("privacy-offline-off") },
        Row { id: "cloud", what: t!("privacy-cloud-what"), to: t!("privacy-cloud-to"), on: now.mode != "local" && now.cloud_key, how_off: t!("privacy-cloud-off") },
    ]
}
