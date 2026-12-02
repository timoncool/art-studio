//! The index of the library: one row per work, rebuilt from the sidecars when lost. What a person marked lives
//! only here and a rescan never rewrites it.

use std::path::Path;
use std::time::Duration;

use rusqlite::types::{FromSql, Value};
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;

use super::files;
use super::work::{LibraryError, Summary, Work};

const SCHEMA: i32 = 4;
pub(super) const FILE: &str = "library.db";

fn failed(error: rusqlite::Error) -> LibraryError {
    LibraryError::Index(error.to_string())
}

fn version(conn: &Connection) -> Result<i32, LibraryError> {
    conn.pragma_query_value(None, "user_version", |row| row.get(0)).map_err(failed)
}

fn connect(path: &Path) -> Result<Connection, LibraryError> {
    let conn = Connection::open(path).map_err(failed)?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(failed)?;
    conn.pragma_update(None, "journal_mode", "WAL").map_err(failed)?;
    Ok(conn)
}

fn migrate(conn: &Connection, works: &Path) -> Result<(), LibraryError> {
    let conn = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate).map_err(failed)?;
    let from = version(&conn)?;
    if from < 1 {
        conn.execute_batch(
            "CREATE TABLE works (
                n INTEGER PRIMARY KEY AUTOINCREMENT,
                id TEXT NOT NULL UNIQUE,
                created_at INTEGER NOT NULL,
                file TEXT NOT NULL,
                width INTEGER NOT NULL,
                height INTEGER NOT NULL,
                prompt TEXT NOT NULL,
                operation TEXT NOT NULL,
                model TEXT NOT NULL,
                seed INTEGER NOT NULL,
                parent TEXT,
                task TEXT,
                project TEXT,
                favorite INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX works_task ON works(task);
            CREATE INDEX works_project ON works(project);",
        )
        .map_err(failed)?;
    }
    if from < 2 {
        conn.execute_batch("ALTER TABLE works ADD COLUMN disliked INTEGER NOT NULL DEFAULT 0;").map_err(failed)?;
    }
    if from < 3 {
        conn.execute_batch("ALTER TABLE works ADD COLUMN purpose TEXT;").map_err(failed)?;
    }
    if from < 4 {
        add_text_index(&conn, works)?;
        conn.pragma_update(None, "user_version", SCHEMA).map_err(failed)?;
    }
    conn.commit().map_err(failed)
}

/// The contentless index stores only search terms: the original text lives in the works row and recipe.
/// Contentless-delete lets us replace or remove a document without loading its old recipe.
fn add_text_index(conn: &Connection, works: &Path) -> Result<(), LibraryError> {
    conn.execute_batch(
        "CREATE VIRTUAL TABLE works_text USING fts5(prompt, negative, content='', contentless_delete=1, prefix='2 3');
         CREATE INDEX works_model ON works(model);
         CREATE INDEX works_operation ON works(operation);
         CREATE INDEX works_parent ON works(parent);
         CREATE INDEX works_created_at ON works(created_at);
         CREATE INDEX works_width ON works(width);
         CREATE INDEX works_height ON works(height);
         CREATE INDEX works_favorite ON works(favorite);
         CREATE INDEX works_disliked ON works(disliked);",
    )
    .map_err(failed)?;
    let mut select = conn.prepare("SELECT n, file, prompt FROM works").map_err(failed)?;
    let mut insert = conn.prepare("INSERT INTO works_text (rowid, prompt, negative) VALUES (?1, ?2, ?3)").map_err(failed)?;
    let mut rows = select.query([]).map_err(failed)?;
    while let Some(row) = rows.next().map_err(failed)? {
        let n: i64 = row.get(0).map_err(failed)?;
        let file: String = row.get(1).map_err(failed)?;
        let prompt: String = row.get(2).map_err(failed)?;
        let sidecar = files::sidecar_of(&works.join(file));
        let work = if sidecar.try_exists().map_err(|error| super::io(&sidecar, error))? {
            Some(files::read_sidecar(&sidecar)?)
        } else {
            tracing::warn!("[ERROR] {}: missing recipe; only the indexed prompt is searchable", sidecar.display());
            None
        };
        let negative = work.as_ref().map(Work::negative_prompt).transpose()?.flatten();
        insert.execute(params![n, prompt, negative]).map_err(failed)?;
    }
    Ok(())
}

/// Opens the index of a data folder. A database of an older schema is copied beside itself before it is
/// migrated; a missing one is built from the sidecars; one of a newer program is refused.
pub(super) fn open(data: &Path, works: &Path) -> Result<Connection, LibraryError> {
    std::fs::create_dir_all(data).map_err(|error| LibraryError::Io(format!("{}: {error}", data.display())))?;
    let path = data.join(FILE);
    let existed = path.is_file();
    let mut conn = connect(&path)?;
    let found = version(&conn)?;
    if found > SCHEMA {
        return Err(LibraryError::Index(format!("{}: written by a newer version of the program (schema {found})", path.display())));
    }
    if found < SCHEMA {
        if existed && found > 0 {
            let busy: i32 = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0)).map_err(failed)?;
            if busy != 0 {
                return Err(LibraryError::Index(format!("{}: could not checkpoint the database for the schema backup", path.display())));
            }
            drop(conn);
            let copy = data.join(format!("{FILE}.schema-{found}.bak"));
            std::fs::copy(&path, &copy).map_err(|error| LibraryError::Io(format!("{}: {error}", copy.display())))?;
            conn = connect(&path)?;
        }
        migrate(&conn, works)?;
    }
    if !existed {
        let rebuilt = rescan(&conn, works)?;
        if rebuilt > 0 {
            tracing::info!("the library index was rebuilt from {rebuilt} works on disk");
        }
    }
    Ok(conn)
}

/// Writes a work's row, keeping what the person marked on a row that is already there.
pub(super) fn upsert(conn: &Connection, work: &Work) -> Result<(), LibraryError> {
    let negative = work.negative_prompt()?;
    let transaction = conn.unchecked_transaction().map_err(failed)?;
    let n: i64 = transaction.query_row(
        "INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed, parent, task, project, purpose)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
         ON CONFLICT(id) DO UPDATE SET created_at = ?2, file = ?3, width = ?4, height = ?5, prompt = ?6, operation = ?7,
            model = ?8, seed = ?9, parent = ?10, task = ?11, project = ?12, purpose = ?13
         RETURNING n",
        params![
            work.id,
            work.created_at as i64,
            work.file,
            work.width,
            work.height,
            work.prompt,
            work.operation,
            work.origin.model,
            work.origin.seed as i64,
            work.parent.as_ref().map(|parent| parent.work.as_str()),
            work.task,
            work.project,
            work.purpose,
        ],
        |row| row.get(0),
    )
    .map_err(failed)?;
    transaction.execute("INSERT OR REPLACE INTO works_text (rowid, prompt, negative) VALUES (?1, ?2, ?3)", params![n, work.prompt, negative]).map_err(failed)?;
    transaction.commit().map_err(failed)
}

/// Reads every sidecar under the works folder into the index. A sidecar that does not read is named in the log
/// and left as it is.
pub(super) fn rescan(conn: &Connection, works: &Path) -> Result<usize, LibraryError> {
    let mut read = Vec::new();
    for path in files::sidecars(works)? {
        match files::read_sidecar(&path) {
            Ok(work) => read.push(work),
            Err(error) => tracing::warn!("[ERROR] a work is not in the index: {error}"),
        }
    }
    read.sort_by(|a, b| (a.created_at, &a.file).cmp(&(b.created_at, &b.file)));
    for work in &read {
        upsert(conn, work)?;
    }
    Ok(read.len())
}

pub(super) fn file_of(conn: &Connection, id: &str) -> Result<Option<String>, LibraryError> {
    conn.query_row("SELECT file FROM works WHERE id = ?1", [id], |row| row.get(0)).optional().map_err(failed)
}

/// What the person marked a work with: (liked, disliked).
pub(super) fn marks(conn: &Connection, id: &str) -> Result<(bool, bool), LibraryError> {
    conn.query_row("SELECT favorite, disliked FROM works WHERE id = ?1", [id], |row| Ok((row.get(0)?, row.get(1)?))).map_err(failed)
}

/// Sets the marks that are given and leaves the others. Liking takes a dislike away and the other way round.
pub(super) fn set_marks(conn: &Connection, id: &str, favorite: Option<bool>, disliked: Option<bool>) -> Result<(), LibraryError> {
    if let Some(favorite) = favorite {
        conn.execute("UPDATE works SET favorite = ?2, disliked = CASE WHEN ?2 THEN 0 ELSE disliked END WHERE id = ?1", params![id, favorite]).map_err(failed)?;
    }
    if let Some(disliked) = disliked {
        conn.execute("UPDATE works SET disliked = ?2, favorite = CASE WHEN ?2 THEN 0 ELSE favorite END WHERE id = ?1", params![id, disliked]).map_err(failed)?;
    }
    Ok(())
}

pub(super) fn remove(conn: &Connection, id: &str) -> Result<(), LibraryError> {
    let transaction = conn.unchecked_transaction().map_err(failed)?;
    transaction.execute("DELETE FROM works_text WHERE rowid = (SELECT n FROM works WHERE id = ?1)", [id]).map_err(failed)?;
    transaction.execute("DELETE FROM works WHERE id = ?1", [id]).map_err(failed)?;
    transaction.commit().map_err(failed)
}

/// Which works a list shows.
#[derive(Clone, Debug, Default)]
pub(crate) struct Query {
    /// At most this many, newest first.
    pub(crate) limit: u32,
    /// Only works older than this cursor: the `next` of the page before.
    pub(crate) before: Option<i64>,
    pub(crate) task: Option<String>,
    pub(crate) project: Option<String>,
    pub(crate) text: Option<String>,
    pub(crate) model: Vec<String>,
    pub(crate) operation: Vec<String>,
    pub(crate) favorite: Option<bool>,
    pub(crate) disliked: Option<bool>,
    pub(crate) since: Option<i64>,
    pub(crate) until: Option<i64>,
    pub(crate) min_width: Option<u32>,
    pub(crate) min_height: Option<u32>,
    pub(crate) parent: Option<String>,
    pub(crate) purpose: Option<String>,
    /// Also the works the program made for its own sake (style previews).
    pub(crate) with_purposes: bool,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Facets {
    pub(crate) total: u64,
    pub(crate) model: Vec<Count<String>>,
    pub(crate) operation: Vec<Count<String>>,
    pub(crate) project: Vec<Count<Option<String>>>,
    pub(crate) favorite: Vec<Count<bool>>,
    pub(crate) disliked: Vec<Count<bool>>,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Count<T> {
    pub(crate) value: T,
    pub(crate) count: u64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Facet {
    Model,
    Operation,
    Project,
    Favorite,
    Disliked,
}

impl Facet {
    fn column(self) -> &'static str {
        match self {
            Self::Model => "model",
            Self::Operation => "operation",
            Self::Project => "project",
            Self::Favorite => "favorite",
            Self::Disliked => "disliked",
        }
    }
}

fn conditions(query: &Query, except: Option<Facet>, before: Option<i64>) -> Result<(String, Vec<Value>), LibraryError> {
    let mut clauses = Vec::new();
    let mut values = Vec::new();
    if let Some(purpose) = &query.purpose {
        clauses.push("purpose = ?");
        values.push(purpose.clone().into());
    } else if !query.with_purposes {
        clauses.push("purpose IS NULL");
    }
    if let Some(text) = query.text.as_deref().filter(|text| !text.trim().is_empty()) {
        let mut words: Vec<_> = text.split(|character: char| !character.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .map(|word| format!("\"{word}\""))
            .collect();
        if let Some(last) = words.last_mut() {
            last.push('*');
            clauses.push("n IN (SELECT rowid FROM works_text WHERE works_text MATCH ?)");
            values.push(words.join(" AND ").into());
        } else {
            clauses.push("0");
        }
    }
    for (facet, clause, selected) in [
        (Facet::Model, "model IN (SELECT value FROM json_each(?))", &query.model),
        (Facet::Operation, "operation IN (SELECT value FROM json_each(?))", &query.operation),
    ] {
        if except != Some(facet) && !selected.is_empty() {
            clauses.push(clause);
            values.push(serde_json::to_string(selected).map_err(|error| LibraryError::Index(error.to_string()))?.into());
        }
    }
    for (facet, clause, value) in [
        (Some(Facet::Project), "project = ?", query.project.clone().map(Value::from)),
        (Some(Facet::Favorite), "favorite = ?", query.favorite.map(Value::from)),
        (Some(Facet::Disliked), "disliked = ?", query.disliked.map(Value::from)),
        (None, "n < ?", before.map(Value::from)),
        (None, "task = ?", query.task.clone().map(Value::from)),
        (None, "parent = ?", query.parent.clone().map(Value::from)),
        (None, "created_at >= ?", query.since.map(Value::from)),
        (None, "created_at <= ?", query.until.map(Value::from)),
        (None, "width >= ?", query.min_width.map(Value::from)),
        (None, "height >= ?", query.min_height.map(Value::from)),
    ] {
        if let Some(value) = value.filter(|_| facet.is_none() || facet != except) {
            clauses.push(clause);
            values.push(value);
        }
    }
    let where_clause = if clauses.is_empty() { String::new() } else { format!(" WHERE {}", clauses.join(" AND ")) };
    Ok((where_clause, values))
}

fn counts<T: FromSql>(conn: &Connection, query: &Query, facet: Facet) -> Result<Vec<Count<T>>, LibraryError> {
    let (conditions, values) = conditions(query, Some(facet), None)?;
    let column = facet.column();
    let mut statement = conn
        .prepare_cached(&format!("SELECT {column}, COUNT(*) FROM works{conditions} GROUP BY {column} ORDER BY {column}"))
        .map_err(failed)?;
    let rows = statement.query_map(params_from_iter(values), |row| Ok(Count { value: row.get(0)?, count: row.get(1)? })).map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}

pub(crate) fn facets(conn: &Connection, query: &Query) -> Result<Facets, LibraryError> {
    let (conditions, values) = conditions(query, None, None)?;
    let total = conn
        .prepare_cached(&format!("SELECT COUNT(*) FROM works{conditions}"))
        .map_err(failed)?
        .query_row(params_from_iter(values), |row| row.get(0))
        .map_err(failed)?;
    Ok(Facets {
        total,
        model: counts(conn, query, Facet::Model)?,
        operation: counts(conn, query, Facet::Operation)?,
        project: counts(conn, query, Facet::Project)?,
        favorite: counts(conn, query, Facet::Favorite)?,
        disliked: counts(conn, query, Facet::Disliked)?,
    })
}

pub(super) fn list(conn: &Connection, query: &Query) -> Result<(Vec<Summary>, Option<i64>), LibraryError> {
    let (conditions, mut values) = conditions(query, None, query.before)?;
    values.push((i64::from(query.limit) + 1).into());
    let mut statement = conn
        .prepare_cached(&format!(
            "SELECT n, id, created_at, width, height, prompt, operation, model, seed, parent, task, project, favorite, disliked, purpose
             FROM works{conditions} ORDER BY n DESC LIMIT ?"
        ))
        .map_err(failed)?;
    let rows = statement
        .query_map(params_from_iter(values), |row| {
            Ok(Summary {
                n: row.get(0)?,
                id: row.get(1)?,
                created_at: row.get::<_, i64>(2)? as u64,
                width: row.get(3)?,
                height: row.get(4)?,
                prompt: row.get(5)?,
                operation: row.get(6)?,
                model: row.get(7)?,
                seed: row.get::<_, i64>(8)? as u64,
                parent: row.get(9)?,
                task: row.get(10)?,
                project: row.get(11)?,
                favorite: row.get(12)?,
                disliked: row.get(13)?,
                purpose: row.get(14)?,
            })
        })
        .map_err(failed)?;
    let mut found = rows.collect::<Result<Vec<_>, _>>().map_err(failed)?;
    let more = found.len() > query.limit as usize;
    found.truncate(query.limit as usize);
    let next = if more { found.last().map(|summary| summary.n) } else { None };
    Ok((found, next))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn indexed_page_cursors_serialize_and_survive_boundary_deletion() {
        let root = tempfile::tempdir().unwrap();
        let conn = open(root.path(), &root.path().join("works")).unwrap();
        conn.execute_batch(
            "INSERT INTO works (n, id, created_at, file, width, height, prompt, operation, model, seed)
             VALUES (3, 'a', 500, 'a.png', 640, 480, 'cat', 'edit', 'alpha', 1),
                    (8, 'b', 300, 'b.png', 640, 480, 'cat', 'edit', 'alpha', 2),
                    (12, 'c', 100, 'c.png', 640, 480, 'cat', 'edit', 'alpha', 3),
                    (19, 'd', 100, 'd.png', 640, 480, 'cat', 'edit', 'alpha', 4);",
        ).unwrap();
        let mut query = Query { limit: 2, ..Default::default() };
        let cursors = |rows: &[Summary]| rows.iter().map(|row| row.n).collect::<Vec<_>>();
        let (head, next) = list(&conn, &query).unwrap();
        assert_eq!(cursors(&head), [19, 12]);
        assert_eq!(serde_json::to_value(&head).unwrap()[1]["n"], json!(12));
        assert_eq!(next, Some(12));

        remove(&conn, "c").unwrap();
        let (refreshed, refreshed_next) = list(&conn, &query).unwrap();
        assert_eq!(cursors(&refreshed), [19, 8]);
        assert_eq!(refreshed_next, Some(8));
        query.before = next;
        let (tail, next) = list(&conn, &query).unwrap();
        assert_eq!(cursors(&tail), [8, 3]);
        assert_eq!(next, None);
    }

    #[test]
    fn library_search_filters_and_pages() {
        let root = tempfile::tempdir().unwrap();
        let conn = open(root.path(), &root.path().join("works")).unwrap();
        conn.execute_batch(
            "INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed, parent, task, project, favorite, disliked, purpose)
             VALUES ('a', 100, 'a.png', 640, 480, 'cat dog', 'edit', 'alpha', 1, 'p1', 't1', 'x', 1, 0, NULL),
                    ('b', 200, 'b.png', 800, 640, 'cat', 'create', 'alpha', 2, 'p2', 't1', 'y', 0, 1, NULL),
                    ('c', 300, 'c.png', 1024, 384, 'dog', 'edit', 'beta', 3, 'p1', 't2', 'x', 0, 0, NULL),
                    ('d', 400, 'd.png', 320, 1024, 'cat OR', 'create', 'beta', 4, NULL, 't2', NULL, 0, 0, NULL),
                    ('e', 500, 'e.png', 2048, 2048, 'cat dog', 'create', 'alpha', 5, 'p1', 't1', 'x', 0, 0, NULL),
                    ('f', 600, 'f.png', 2048, 2048, 'cat dog', 'create', 'alpha', 6, 'p1', 't1', 'x', 0, 0, 'style_preview');
             INSERT INTO works_text (rowid, prompt, negative)
             SELECT n, prompt, CASE id WHEN 'b' THEN 'dog' WHEN 'c' THEN 'kitten' END FROM works;",
        )
        .unwrap();
        let seeds = |query: &Query| list(&conn, query).unwrap().0.into_iter().map(|work| work.seed).collect::<Vec<_>>();
        let base = Query { limit: 60, ..Default::default() };
        for (text, expected) in [
            ("cat dog", vec![5, 2, 1]),
            ("cat", vec![5, 4, 2, 1]),
            ("kit", vec![3]),
            ("\"(cat) dog\"", vec![5, 2, 1]),
            ("cat OR", vec![4]),
            ("cat OR dog", vec![]),
            ("\"(", vec![]),
        ] {
            assert_eq!(seeds(&Query { text: Some(text.into()), ..base.clone() }), expected, "{text}");
        }
        for (query, expected) in [
            (Query { model: vec!["beta".into(), "unused".into()], ..base.clone() }, vec![4, 3]),
            (Query { operation: vec!["edit".into(), "unused".into()], ..base.clone() }, vec![3, 1]),
            (Query { favorite: Some(true), ..base.clone() }, vec![1]),
            (Query { favorite: Some(false), ..base.clone() }, vec![5, 4, 3, 2]),
            (Query { disliked: Some(true), ..base.clone() }, vec![2]),
            (Query { disliked: Some(false), ..base.clone() }, vec![5, 4, 3, 1]),
            (Query { since: Some(300), ..base.clone() }, vec![5, 4, 3]),
            (Query { until: Some(300), ..base.clone() }, vec![3, 2, 1]),
            (Query { min_width: Some(800), ..base.clone() }, vec![5, 3, 2]),
            (Query { min_height: Some(640), ..base.clone() }, vec![5, 4, 2]),
            (Query { parent: Some("p1".into()), ..base.clone() }, vec![5, 3, 1]),
            (Query { project: Some("x".into()), ..base.clone() }, vec![5, 3, 1]),
            (Query { task: Some("t1".into()), ..base.clone() }, vec![5, 2, 1]),
        ] {
            assert_eq!(seeds(&query), expected, "{query:?}");
        }
        let mut query = Query {
            limit: 1,
            text: Some("cat dog".into()),
            model: vec!["alpha".into(), "beta".into()],
            operation: vec!["create".into(), "edit".into()],
            disliked: Some(false),
            since: Some(100),
            until: Some(500),
            min_width: Some(640),
            min_height: Some(480),
            project: Some("x".into()),
            parent: Some("p1".into()),
            task: Some("t1".into()),
            ..Default::default()
        };
        let (first, next) = list(&conn, &query).unwrap();
        assert_eq!(first[0].seed, 5);
        query.before = Some(next.unwrap());
        let (last, next) = list(&conn, &query).unwrap();
        assert_eq!(last.iter().map(|work| work.seed).collect::<Vec<_>>(), [1]);
        assert_eq!(next, None);
    }

    #[test]
    fn library_facets_omit_only_their_own_filter() {
        let root = tempfile::tempdir().unwrap();
        let conn = open(root.path(), &root.path().join("works")).unwrap();
        conn.execute_batch(
            "INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed, project, favorite, disliked, task, purpose)
             VALUES ('a', 100, 'a.png', 640, 480, 'cat', 'edit', 'alpha', 1, 'x', 0, 0, 't1', NULL),
                    ('b', 100, 'b.png', 640, 480, 'cat', 'edit', 'alpha', 2, 'x', 0, 0, 't1', NULL),
                    ('c', 100, 'c.png', 640, 480, 'cat', 'edit', 'beta', 3, 'x', 0, 0, 't1', NULL),
                    ('d', 100, 'd.png', 640, 480, 'cat', 'refine', 'alpha', 4, 'x', 0, 0, 't1', NULL),
                    ('e', 100, 'e.png', 640, 480, 'cat', 'edit', 'alpha', 5, NULL, 0, 0, 't1', NULL),
                    ('f', 100, 'f.png', 640, 480, 'cat', 'edit', 'alpha', 6, 'x', 1, 0, 't1', NULL),
                    ('g', 100, 'g.png', 640, 480, 'cat', 'edit', 'alpha', 7, 'x', 0, 1, 't1', NULL),
                    ('h', 100, 'h.png', 640, 480, 'cat', 'edit', 'alpha', 8, 'x', 0, 0, 't2', NULL),
                    ('i', 100, 'i.png', 640, 480, 'dog', 'edit', 'alpha', 9, 'x', 0, 0, 't1', NULL),
                    ('j', 100, 'j.png', 640, 480, 'cat', 'edit', 'alpha', 10, 'x', 0, 0, 't1', 'style_preview');
             INSERT INTO works_text (rowid, prompt) SELECT n, prompt FROM works;",
        )
        .unwrap();
        let query = Query {
            limit: 1,
            before: Some(1),
            text: Some("cat".into()),
            model: vec!["alpha".into()],
            operation: vec!["edit".into()],
            project: Some("x".into()),
            favorite: Some(false),
            disliked: Some(false),
            task: Some("t1".into()),
            ..Default::default()
        };
        assert!(list(&conn, &query).unwrap().0.is_empty());
        assert_eq!(
            serde_json::to_value(facets(&conn, &query).unwrap()).unwrap(),
            json!({
                "total": 2,
                "model": [{ "value": "alpha", "count": 2 }, { "value": "beta", "count": 1 }],
                "operation": [{ "value": "edit", "count": 2 }, { "value": "refine", "count": 1 }],
                "project": [{ "value": null, "count": 1 }, { "value": "x", "count": 2 }],
                "favorite": [{ "value": false, "count": 2 }, { "value": true, "count": 1 }],
                "disliked": [{ "value": false, "count": 2 }, { "value": true, "count": 1 }],
            })
        );
    }

    fn assert_fast_search(size: u32) {
        let root = tempfile::tempdir().unwrap();
        let conn = open(root.path(), &root.path().join("works")).unwrap();
        conn.execute(
            "WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < ?1)
             INSERT INTO works (id, created_at, file, width, height, prompt, operation, model, seed, project, favorite)
             SELECT n, n, n || '.png', 640, 480,
                    CASE WHEN n % 5 = 0 THEN 'storm lantern' ELSE 'blue sky' END,
                    CASE WHEN n % 2 = 0 THEN 'create' ELSE 'edit' END,
                    CASE WHEN n % 3 = 0 THEN 'alpha' ELSE 'beta' END, n, 'project-' || (n % 7), n % 4 = 0
             FROM numbers",
            [size],
        )
        .unwrap();
        conn.execute("INSERT INTO works_text (rowid, prompt) SELECT n, prompt FROM works", []).unwrap();
        let query = Query { limit: 60, text: Some("storm lan".into()), model: vec!["alpha".into()], favorite: Some(true), ..Default::default() };
        let start = std::time::Instant::now();
        let (works, _) = list(&conn, &query).unwrap();
        let facets = facets(&conn, &query).unwrap();
        let elapsed = start.elapsed();
        assert_eq!(works.len(), (size / 60).min(query.limit) as usize);
        assert_eq!(facets.total, u64::from(size / 60));
        assert!(elapsed < Duration::from_millis(100), "{size} works: {elapsed:?}");
    }

    #[test]
    fn library_search_and_facets_on_5000_works() {
        assert_fast_search(5_000);
    }

    #[test]
    #[ignore = "run with the release profile on an idle machine for stable large-library timings"]
    fn library_search_and_facets_on_50000_works() {
        assert_fast_search(50_000);
    }
}
