//! Disposable storage and deterministic ranking for validated local semantic vectors.

use std::{
    cmp::Ordering,
    collections::{BinaryHeap, HashMap, HashSet},
    error, fmt,
    num::NonZeroU32,
    path::Path,
    time::Duration,
};

use rusqlite::{params, types::ValueRef, Connection, OptionalExtension, Row, TransactionBehavior};

const CACHE_APPLICATION_ID: i32 = 0x4153_454d; // ASEM
const CACHE_VERSION: i32 = 1;
const MAX_DIMENSIONS: usize = 4096;
pub const MAX_BATCH_VECTORS: usize = 256;
const UNIT_NORM_TOLERANCE: f64 = 1e-5;
pub type SemanticDigest = [u8; 32];

/// The fingerprint comes from the caller's verified model bundle and tokenizer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EmbeddingNamespace {
    model_fingerprint: SemanticDigest,
    preprocessing_version: u32,
    dimensions: usize,
}

impl EmbeddingNamespace {
    pub fn new(
        model_fingerprint: SemanticDigest,
        preprocessing_version: u32,
        dimensions: usize,
    ) -> Result<Self, VectorError> {
        if !(1..=MAX_DIMENSIONS).contains(&dimensions) {
            return Err(VectorError::DimensionOutOfBounds);
        }
        Ok(Self {
            model_fingerprint,
            preprocessing_version,
            dimensions,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VectorError {
    DimensionOutOfBounds,
    WrongDimension,
    NonFinite,
    ZeroNorm,
    NamespaceMismatch,
}

impl fmt::Display for VectorError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::DimensionOutOfBounds => "vector dimensions are outside 1 to 4096",
            Self::WrongDimension => "vector dimensions do not match its namespace",
            Self::NonFinite => "vector contains a non-finite value",
            Self::ZeroNorm => "vector has no nonzero components",
            Self::NamespaceMismatch => "vectors come from different embedding namespaces",
        })
    }
}

impl error::Error for VectorError {}

#[derive(Clone, Debug, PartialEq)]
pub struct SemanticVector {
    namespace: EmbeddingNamespace,
    components: Vec<f32>,
}

impl SemanticVector {
    pub fn new(namespace: EmbeddingNamespace, values: &[f32]) -> Result<Self, VectorError> {
        if values.len() != namespace.dimensions {
            return Err(VectorError::WrongDimension);
        }
        if values.iter().any(|value| !value.is_finite()) {
            return Err(VectorError::NonFinite);
        }
        // Widen before squaring so every finite f32, including subnormal values, can be normalized.
        let norm = squared_norm(values).sqrt();
        if norm == 0.0 {
            return Err(VectorError::ZeroNorm);
        }
        let components = values
            .iter()
            .map(|&value| (f64::from(value) / norm) as f32)
            .collect();
        Ok(Self {
            namespace,
            components,
        })
    }

    pub fn cosine(&self, candidate: &Self) -> Result<f64, VectorError> {
        if self.namespace != candidate.namespace {
            return Err(VectorError::NamespaceMismatch);
        }
        Ok(self.cosine_in_namespace(candidate))
    }

    fn cosine_in_namespace(&self, candidate: &Self) -> f64 {
        let dot: f64 = self
            .components
            .iter()
            .zip(&candidate.components)
            .map(|(&left, &right)| f64::from(left) * f64::from(right))
            .sum();
        // Canonicalize signed zero so zero scores all use the work id as their tie break.
        dot.clamp(-1.0, 1.0) + 0.0
    }
}

fn squared_norm(values: &[f32]) -> f64 {
    values
        .iter()
        .map(|&value| {
            let wide = f64::from(value);
            wide * wide
        })
        .sum()
}

#[derive(Debug)]
pub struct RankedWork<'a> {
    pub work_id: &'a str,
    pub score: f64,
}

impl Ord for RankedWork<'_> {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .score
            .total_cmp(&self.score)
            .then_with(|| self.work_id.cmp(other.work_id))
    }
}

impl PartialOrd for RankedWork<'_> {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl PartialEq for RankedWork<'_> {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other).is_eq()
    }
}

impl Eq for RankedWork<'_> {}

/// Scores candidates as they arrive and retains at most `take` works.
pub struct TopRankedWorks<'query, 'work> {
    query: &'query SemanticVector,
    take: usize,
    ranked: BinaryHeap<RankedWork<'work>>,
}

impl<'query, 'work> TopRankedWorks<'query, 'work> {
    pub fn new(query: &'query SemanticVector, take: usize) -> Self {
        Self {
            query,
            take,
            ranked: BinaryHeap::new(),
        }
    }

    pub fn push(
        &mut self,
        work_id: &'work str,
        vector: &SemanticVector,
    ) -> Result<(), VectorError> {
        self.push_score(work_id, self.query.cosine(vector)?);
        Ok(())
    }

    fn push_score(&mut self, work_id: &'work str, score: f64) {
        let work = RankedWork { work_id, score };
        if self.ranked.len() < self.take {
            self.ranked.push(work);
        } else if let Some(mut worst) = self.ranked.peek_mut() {
            // The greatest item in the heap comes last in the output order.
            if work < *worst {
                *worst = work;
            }
        }
    }

    pub fn finish(self) -> Vec<RankedWork<'work>> {
        self.ranked.into_sorted_vec()
    }
}

pub fn rank<'a>(
    query: &SemanticVector,
    candidates: impl IntoIterator<Item = (&'a str, &'a SemanticVector)>,
) -> Result<Vec<RankedWork<'a>>, VectorError> {
    let mut ranked: Vec<_> = candidates
        .into_iter()
        .map(|(work_id, vector)| {
            Ok(RankedWork {
                work_id,
                score: query.cosine(vector)?,
            })
        })
        .collect::<Result<_, _>>()?;
    ranked.sort_unstable();
    Ok(ranked)
}

#[derive(Debug)]
pub enum CacheError {
    Database(rusqlite::Error),
    Incompatible,
    CorruptRecord,
    BatchTooLarge,
    BatchNamespaceMismatch,
    DuplicateBatchDigest,
    DuplicateWorkId,
}

impl fmt::Display for CacheError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Database(error) => write!(f, "semantic cache database: {error}"),
            Self::Incompatible => f.write_str("semantic cache uses a different database format"),
            Self::CorruptRecord => f.write_str("semantic cache record is corrupt"),
            Self::BatchTooLarge => write!(
                f,
                "semantic cache batch exceeds {MAX_BATCH_VECTORS} vectors"
            ),
            Self::BatchNamespaceMismatch => {
                f.write_str("semantic cache batch vector belongs to a different namespace")
            }
            Self::DuplicateBatchDigest => {
                f.write_str("semantic cache batch repeats an image digest")
            }
            Self::DuplicateWorkId => f.write_str("semantic cache ranking repeats a work ID"),
        }
    }
}

impl error::Error for CacheError {
    fn source(&self) -> Option<&(dyn error::Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
            _ => None,
        }
    }
}

impl From<rusqlite::Error> for CacheError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Database(error)
    }
}

/// A dedicated SQLite cache file, independent of the Library index and the source images.
pub struct SemanticCache {
    connection: Connection,
}

impl SemanticCache {
    pub fn open(path: &Path) -> Result<Self, CacheError> {
        Self::initialize(Connection::open(path)?)
    }

    fn initialize(mut connection: Connection) -> Result<Self, CacheError> {
        connection.busy_timeout(Duration::from_secs(5))?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let app_id =
            transaction.pragma_query_value(None, "application_id", |row| row.get::<_, i32>(0))?;
        let version =
            transaction.pragma_query_value(None, "user_version", |row| row.get::<_, i32>(0))?;
        match (app_id, version) {
            (CACHE_APPLICATION_ID, CACHE_VERSION) => {}
            (0, 0) => {
                let occupied: bool = transaction.query_row(
                    "SELECT EXISTS (SELECT 1 FROM sqlite_schema)",
                    [],
                    |row| row.get(0),
                )?;
                if occupied {
                    return Err(CacheError::Incompatible);
                }
                transaction.execute_batch(
                    "CREATE TABLE semantic_vectors (
                         model_fingerprint BLOB NOT NULL,
                         preprocessing_version INTEGER NOT NULL,
                         dimensions INTEGER NOT NULL,
                         image_digest BLOB NOT NULL,
                         components BLOB NOT NULL,
                         checksum BLOB NOT NULL,
                         PRIMARY KEY (model_fingerprint, preprocessing_version, dimensions, image_digest)
                     ) STRICT, WITHOUT ROWID;",
                )?;
                transaction.pragma_update(None, "application_id", CACHE_APPLICATION_ID)?;
                transaction.pragma_update(None, "user_version", CACHE_VERSION)?;
            }
            _ => return Err(CacheError::Incompatible),
        }
        transaction.commit()?;
        Ok(Self { connection })
    }

    /// Missing image content or model/preprocessing namespace is a cache miss.
    pub fn get(
        &self,
        namespace: EmbeddingNamespace,
        image_digest: &SemanticDigest,
    ) -> Result<Option<SemanticVector>, CacheError> {
        let found = self.connection.prepare_cached(
            "SELECT components, checksum FROM semantic_vectors
             WHERE model_fingerprint = ?1 AND preprocessing_version = ?2 AND dimensions = ?3 AND image_digest = ?4",
        )?.query_row(params![
            namespace.model_fingerprint.as_slice(), i64::from(namespace.preprocessing_version),
            namespace.dimensions as i64, image_digest.as_slice(),
        ], |row| {
            Ok(decode_row(row, namespace, image_digest))
        }).optional()?;
        found.transpose()
    }

    /// Returns one result per digest in input order. Missing digests remain `None`
    /// and repeated digests share one lookup in the requested namespace.
    pub fn fetch_many(
        &self,
        namespace: EmbeddingNamespace,
        digests: &[SemanticDigest],
    ) -> Result<Vec<Option<SemanticVector>>, CacheError> {
        if digests.len() > MAX_BATCH_VECTORS {
            return Err(CacheError::BatchTooLarge);
        }
        let mut vectors = HashMap::with_capacity(digests.len());
        digests
            .iter()
            .map(|digest| {
                use std::collections::hash_map::Entry;
                let vector = match vectors.entry(digest) {
                    Entry::Occupied(entry) => entry.into_mut(),
                    Entry::Vacant(entry) => entry.insert(self.get(namespace, digest)?),
                };
                Ok(vector.clone())
            })
            .collect()
    }

    /// Visits eligible vectors from one namespace without retaining decoded rows.
    pub fn visit_namespace(
        &self,
        namespace: EmbeddingNamespace,
        mut eligible: impl FnMut(&SemanticDigest) -> bool,
        mut visit: impl FnMut(&SemanticDigest, &SemanticVector),
    ) -> Result<(), CacheError> {
        // The namespace is the prefix of the WITHOUT ROWID table's primary key.
        let mut statement = self.connection.prepare_cached(
            "SELECT components, checksum, image_digest FROM semantic_vectors
             WHERE model_fingerprint = ?1 AND preprocessing_version = ?2 AND dimensions = ?3",
        )?;
        let mut rows = statement.query(params![
            namespace.model_fingerprint.as_slice(),
            i64::from(namespace.preprocessing_version),
            namespace.dimensions as i64,
        ])?;
        while let Some(row) = rows.next()? {
            let digest = row_digest(row, 2)?;
            if eligible(digest) {
                let vector = decode_row(row, namespace, digest)?;
                visit(digest, &vector);
            }
        }
        Ok(())
    }

    /// Ranks cached vectors for works already filtered by the caller to one authorized
    /// project or Library scope. Missing vectors are omitted. Each work ID must be unique.
    /// A shared image digest is decoded and scored once and contributes every associated work.
    pub fn rank_eligible<'work>(
        &self,
        query: &SemanticVector,
        eligible: &[(&'work str, SemanticDigest)],
        take: usize,
    ) -> Result<Vec<RankedWork<'work>>, CacheError> {
        let mut work_ids = HashSet::with_capacity(eligible.len());
        let mut works_by_digest = HashMap::<_, Vec<_>>::new();
        for (work_id, digest) in eligible {
            if !work_ids.insert(*work_id) {
                return Err(CacheError::DuplicateWorkId);
            }
            works_by_digest.entry(digest).or_default().push(*work_id);
        }

        let mut top = TopRankedWorks::new(query, take);
        if take != 0 && !works_by_digest.is_empty() {
            self.visit_namespace(
                query.namespace,
                |digest| works_by_digest.contains_key(digest),
                |digest, vector| {
                    let score = query.cosine_in_namespace(vector);
                    for work_id in &works_by_digest[digest] {
                        top.push_score(work_id, score);
                    }
                },
            )?;
        }
        Ok(top.finish())
    }

    /// Scans at most one page and returns the deletion count and continuation digest.
    /// Start with no cursor and use the same namespace and authoritative set for each page.
    /// An explicitly empty set allows deletion of every scanned digest in that namespace.
    pub fn prune_stale_page(
        &mut self,
        namespace: EmbeddingNamespace,
        current: &HashSet<SemanticDigest>,
        after: Option<&SemanticDigest>,
        page_size: NonZeroU32,
    ) -> Result<(usize, Option<SemanticDigest>), CacheError> {
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut stale = Vec::new();
        let mut scanned = 0;
        let mut last = None;
        {
            let mut scan = transaction.prepare_cached(
                "SELECT image_digest FROM semantic_vectors
                 WHERE model_fingerprint = ?1 AND preprocessing_version = ?2 AND dimensions = ?3
                   AND image_digest > ?4
                 ORDER BY image_digest LIMIT ?5",
            )?;
            // An empty blob sorts before every valid 32-byte digest.
            let lower_bound = after.map_or(&[][..], |digest| digest.as_slice());
            let mut rows = scan.query(params![
                namespace.model_fingerprint.as_slice(),
                i64::from(namespace.preprocessing_version),
                namespace.dimensions as i64,
                lower_bound,
                i64::from(page_size.get()),
            ])?;
            while let Some(row) = rows.next()? {
                let digest = *row_digest(row, 0)?;
                scanned += 1;
                last = Some(digest);
                if !current.contains(&digest) {
                    stale.push(digest);
                }
            }
        }
        let mut deleted = 0;
        if !stale.is_empty() {
            let mut delete = transaction.prepare_cached(
                "DELETE FROM semantic_vectors
                 WHERE model_fingerprint = ?1 AND preprocessing_version = ?2 AND dimensions = ?3
                   AND image_digest = ?4",
            )?;
            for digest in stale {
                deleted += delete.execute(params![
                    namespace.model_fingerprint.as_slice(),
                    i64::from(namespace.preprocessing_version),
                    namespace.dimensions as i64,
                    digest.as_slice(),
                ])?;
            }
        }
        transaction.commit()?;
        let next = last.filter(|_| scanned == page_size.get());
        Ok((deleted, next))
    }

    pub fn put(
        &self,
        image_digest: &SemanticDigest,
        vector: &SemanticVector,
    ) -> Result<(), CacheError> {
        Self::put_vector(&self.connection, image_digest, vector)
    }

    /// Upserts up to `MAX_BATCH_VECTORS` verified vectors atomically in one namespace.
    /// An empty batch succeeds without opening a transaction. Repeated input digests
    /// reject the entire batch, while entries already in the cache are replaced.
    pub fn put_batch(
        &mut self,
        namespace: EmbeddingNamespace,
        entries: &[(SemanticDigest, &SemanticVector)],
    ) -> Result<(), CacheError> {
        if entries.len() > MAX_BATCH_VECTORS {
            return Err(CacheError::BatchTooLarge);
        }
        if entries.is_empty() {
            return Ok(());
        }
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut seen = HashSet::with_capacity(entries.len());
        for (digest, vector) in entries {
            if vector.namespace != namespace {
                return Err(CacheError::BatchNamespaceMismatch);
            }
            if !seen.insert(digest) {
                return Err(CacheError::DuplicateBatchDigest);
            }
            Self::put_vector(&transaction, digest, vector)?;
        }
        transaction.commit()?;
        Ok(())
    }

    fn put_vector(
        connection: &Connection,
        image_digest: &SemanticDigest,
        vector: &SemanticVector,
    ) -> Result<(), CacheError> {
        let namespace = vector.namespace;
        let payload: Vec<_> = vector
            .components
            .iter()
            .flat_map(|value| value.to_le_bytes())
            .collect();
        let checksum = record_checksum(namespace, image_digest, &payload);
        connection.prepare_cached(
            "INSERT INTO semantic_vectors
                (model_fingerprint, preprocessing_version, dimensions, image_digest, components, checksum)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT (model_fingerprint, preprocessing_version, dimensions, image_digest)
             DO UPDATE SET components = excluded.components, checksum = excluded.checksum",
        )?.execute(params![
            namespace.model_fingerprint.as_slice(), i64::from(namespace.preprocessing_version),
            namespace.dimensions as i64, image_digest.as_slice(), payload, checksum.as_bytes().as_slice(),
        ])?;
        Ok(())
    }
}

fn row_digest<'a>(row: &'a Row<'_>, column: usize) -> Result<&'a SemanticDigest, CacheError> {
    let ValueRef::Blob(bytes) = row.get_ref(column)? else {
        return Err(CacheError::CorruptRecord);
    };
    <&SemanticDigest>::try_from(bytes).map_err(|_| CacheError::CorruptRecord)
}

fn decode_row(
    row: &Row<'_>,
    namespace: EmbeddingNamespace,
    digest: &SemanticDigest,
) -> Result<SemanticVector, CacheError> {
    let (ValueRef::Blob(payload), ValueRef::Blob(checksum)) = (row.get_ref(0)?, row.get_ref(1)?)
    else {
        return Err(CacheError::CorruptRecord);
    };
    decode_vector(namespace, digest, payload, checksum)
}

fn record_checksum(
    namespace: EmbeddingNamespace,
    image_digest: &SemanticDigest,
    payload: &[u8],
) -> blake3::Hash {
    let mut hasher = blake3::Hasher::new();
    hasher.update(b"art-studio/semantic-vector-cache/v1\0");
    hasher.update(&namespace.model_fingerprint);
    hasher.update(&namespace.preprocessing_version.to_le_bytes());
    hasher.update(&(namespace.dimensions as u32).to_le_bytes());
    hasher.update(image_digest);
    hasher.update(payload);
    hasher.finalize()
}

fn decode_vector(
    namespace: EmbeddingNamespace,
    image_digest: &SemanticDigest,
    payload: &[u8],
    checksum: &[u8],
) -> Result<SemanticVector, CacheError> {
    if payload.len() != namespace.dimensions * std::mem::size_of::<f32>()
        || checksum != record_checksum(namespace, image_digest, payload).as_bytes()
    {
        return Err(CacheError::CorruptRecord);
    }
    let components: Vec<_> = payload
        .chunks_exact(4)
        .map(|chunk| f32::from_le_bytes(chunk.try_into().expect("four-byte f32 chunk")))
        .collect();
    if components.iter().any(|value| !value.is_finite())
        || (squared_norm(&components) - 1.0).abs() > UNIT_NORM_TOLERANCE
    {
        return Err(CacheError::CorruptRecord);
    }
    // A cache hit already contains normalized values from the encoder boundary.
    Ok(SemanticVector {
        namespace,
        components,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn namespace() -> EmbeddingNamespace {
        EmbeddingNamespace::new([1; 32], 1, 2).unwrap()
    }

    fn cache() -> SemanticCache {
        SemanticCache::initialize(Connection::open_in_memory().unwrap()).unwrap()
    }

    #[test]
    fn semantic_cache_normalizes_finite_nonzero_values_at_the_encoder_boundary() {
        let namespace = namespace();
        let new = |values: &[f32]| SemanticVector::new(namespace, values);
        assert_eq!(new(&[3.0, 4.0]).unwrap().components, [0.6, 0.8]);
        assert_eq!(
            new(&[f32::MAX, f32::MAX]).unwrap().components,
            [std::f32::consts::FRAC_1_SQRT_2; 2]
        );
        assert_eq!(
            new(&[f32::from_bits(1), 0.0]).unwrap().components,
            [1.0, 0.0]
        );
        assert_eq!(new(&[]), Err(VectorError::WrongDimension));
        assert_eq!(new(&[0.0, -0.0]), Err(VectorError::ZeroNorm));
        assert_eq!(new(&[f32::INFINITY, 1.0]), Err(VectorError::NonFinite));
        assert_eq!(new(&[1.0, f32::NAN]), Err(VectorError::NonFinite));
        assert_eq!(
            EmbeddingNamespace::new([1; 32], 1, 0),
            Err(VectorError::DimensionOutOfBounds)
        );
        assert_eq!(
            EmbeddingNamespace::new([1; 32], 1, MAX_DIMENSIONS + 1),
            Err(VectorError::DimensionOutOfBounds)
        );
    }

    #[test]
    fn semantic_cache_distinguishes_unknown_content_model_preprocessing_and_dimension() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("semantic.sqlite");
        let cache = SemanticCache::open(&path).unwrap();
        let namespace = namespace();
        let image = [2; 32];
        let vector = SemanticVector::new(namespace, &[3.0, 4.0]).unwrap();
        assert_eq!(cache.get(namespace, &image).unwrap(), None);
        cache.put(&image, &vector).unwrap();
        assert_eq!(cache.get(namespace, &image).unwrap(), Some(vector));
        assert_eq!(cache.get(namespace, &[3; 32]).unwrap(), None);
        for changed in [
            EmbeddingNamespace::new([4; 32], 1, 2).unwrap(),
            EmbeddingNamespace::new([1; 32], 2, 2).unwrap(),
            EmbeddingNamespace::new([1; 32], 1, 3).unwrap(),
        ] {
            assert_eq!(cache.get(changed, &image).unwrap(), None);
        }

        let replacement = SemanticVector::new(namespace, &[1.0, 2.0]).unwrap();
        cache.put(&image, &replacement).unwrap();
        assert_eq!(cache.get(namespace, &image).unwrap(), Some(replacement));
        drop(cache);
        let reopened = SemanticCache::open(&path).unwrap();
        assert!(reopened.get(namespace, &image).unwrap().is_some());
    }

    #[test]
    fn semantic_cache_fetch_many_preserves_order_and_misses() {
        let mut cache = cache();
        let namespace = namespace();
        let first = SemanticVector::new(namespace, &[1.0, 0.0]).unwrap();
        let second = SemanticVector::new(namespace, &[0.0, 1.0]).unwrap();
        let other = EmbeddingNamespace::new([1; 32], 2, 2).unwrap();
        let foreign = SemanticVector::new(other, &[1.0, 0.0]).unwrap();
        cache
            .put_batch(namespace, &[([1; 32], &first), ([2; 32], &second)])
            .unwrap();
        cache.put(&[3; 32], &foreign).unwrap();
        assert_eq!(
            cache
                .fetch_many(namespace, &[[2; 32], [3; 32], [1; 32], [2; 32]])
                .unwrap(),
            [Some(second.clone()), None, Some(first), Some(second)]
        );
        assert!(cache.fetch_many(namespace, &[]).unwrap().is_empty());
        assert_eq!(
            cache
                .fetch_many(namespace, &[[3; 32]; MAX_BATCH_VECTORS])
                .unwrap(),
            vec![None; MAX_BATCH_VECTORS]
        );
        assert!(matches!(
            cache.fetch_many(namespace, &[[3; 32]; MAX_BATCH_VECTORS + 1]),
            Err(CacheError::BatchTooLarge)
        ));
    }

    #[test]
    fn semantic_cache_rank_eligible_breaks_ties_and_keeps_works_with_shared_images() {
        let cache = cache();
        let namespace = namespace();
        let query = SemanticVector::new(namespace, &[1.0, 0.0]).unwrap();
        let opposite = SemanticVector::new(namespace, &[-1.0, 0.0]).unwrap();
        let foreign = EmbeddingNamespace::new([1; 32], 2, 2).unwrap();
        let foreign_vector = SemanticVector::new(foreign, &[1.0, 0.0]).unwrap();
        cache.put(&[1; 32], &query).unwrap();
        cache.put(&[2; 32], &opposite).unwrap();
        cache.put(&[4; 32], &foreign_vector).unwrap();

        let mut eligible = [
            ("z", [1; 32]),
            ("negative", [2; 32]),
            ("missing", [3; 32]),
            ("foreign", [4; 32]),
            ("a", [1; 32]),
        ];
        let expected = rank(
            &query,
            [("a", &query), ("z", &query), ("negative", &opposite)],
        )
        .unwrap();
        for take in 0..=eligible.len() {
            assert_eq!(
                cache.rank_eligible(&query, &eligible, take).unwrap(),
                expected[..take.min(expected.len())]
            );
            eligible.reverse();
        }
        assert!(matches!(
            cache.rank_eligible(&query, &[("a", [1; 32]), ("a", [2; 32])], 2),
            Err(CacheError::DuplicateWorkId)
        ));
    }

    #[test]
    fn semantic_cache_rank_eligible_rejects_only_corrupt_eligible_records() {
        let cache = cache();
        let query = SemanticVector::new(namespace(), &[1.0, 0.0]).unwrap();
        cache.put(&[1; 32], &query).unwrap();
        cache.put(&[2; 32], &query).unwrap();
        cache
            .connection
            .execute(
                "UPDATE semantic_vectors SET checksum = x'' WHERE image_digest = ?1",
                [[2_u8; 32].as_slice()],
            )
            .unwrap();
        assert_eq!(
            cache
                .rank_eligible(&query, &[("good", [1; 32])], 1)
                .unwrap(),
            rank(&query, [("good", &query)]).unwrap()
        );
        assert!(matches!(
            cache.rank_eligible(&query, &[("good", [1; 32]), ("bad", [2; 32])], 1),
            Err(CacheError::CorruptRecord)
        ));
    }

    #[test]
    fn semantic_cache_ranks_fetched_vectors_across_dimension_sets() {
        let mut cache = cache();
        for (dimensions, first, second) in [(2, [1; 32], [2; 32]), (5, [4; 32], [5; 32])] {
            let namespace = EmbeddingNamespace::new([1; 32], 1, dimensions).unwrap();
            let positive = SemanticVector::new(namespace, &vec![1.0; dimensions]).unwrap();
            let negative = SemanticVector::new(namespace, &vec![-1.0; dimensions]).unwrap();
            cache
                .put_batch(namespace, &[(first, &positive), (second, &negative)])
                .unwrap();

            let fetched = cache
                .fetch_many(namespace, &[second, [0; 32], first, first])
                .unwrap();
            let mut top = TopRankedWorks::new(&positive, 2);
            for (id, vector) in ["negative", "missing", "z", "a"].into_iter().zip(&fetched) {
                if let Some(vector) = vector {
                    top.push(id, vector).unwrap();
                }
            }
            let ranked = top.finish();
            assert_eq!(
                ranked.iter().map(|work| work.work_id).collect::<Vec<_>>(),
                ["a", "z"]
            );
            assert!(ranked.iter().all(|work| (work.score - 1.0).abs() < 1e-6));
        }
    }

    #[test]
    fn semantic_cache_fetch_many_detects_corruption_and_preserves_other_namespaces() {
        let mut cache = cache();
        let namespace = namespace();
        let other = EmbeddingNamespace::new([1; 32], 2, 2).unwrap();
        let vector = SemanticVector::new(namespace, &[1.0, 0.0]).unwrap();
        let other_vector = SemanticVector::new(other, &[0.0, 1.0]).unwrap();
        let first = [1; 32];
        let second = [2; 32];
        cache
            .put_batch(namespace, &[(first, &vector), (second, &vector)])
            .unwrap();
        cache.put(&second, &other_vector).unwrap();
        cache.connection.execute(
            "UPDATE semantic_vectors SET checksum = x'' WHERE preprocessing_version = ?1 AND image_digest = ?2",
            params![i64::from(namespace.preprocessing_version), second.as_slice()],
        ).unwrap();
        assert!(matches!(
            cache.fetch_many(namespace, &[first, second]),
            Err(CacheError::CorruptRecord)
        ));
        assert_eq!(
            cache.fetch_many(namespace, &[first]).unwrap(),
            [Some(vector)]
        );
        assert_eq!(
            cache.fetch_many(other, &[first, second]).unwrap(),
            [None, Some(other_vector)]
        );
    }

    #[test]
    fn semantic_cache_upserts_a_batch_in_one_namespace() {
        let mut cache = cache();
        let namespace = namespace();
        let first = SemanticVector::new(namespace, &[1.0, 0.0]).unwrap();
        let second = SemanticVector::new(namespace, &[0.0, 1.0]).unwrap();
        cache.put(&[1; 32], &second).unwrap();
        cache.put_batch(namespace, &[]).unwrap();
        assert_eq!(
            cache.get(namespace, &[1; 32]).unwrap(),
            Some(second.clone())
        );
        cache
            .put_batch(namespace, &[([1; 32], &first), ([2; 32], &second)])
            .unwrap();
        assert_eq!(cache.get(namespace, &[1; 32]).unwrap(), Some(first));
        assert_eq!(cache.get(namespace, &[2; 32]).unwrap(), Some(second));
    }

    #[test]
    fn semantic_cache_rolls_back_a_batch_with_invalid_entries() {
        let mut cache = cache();
        let namespace = namespace();
        let original = SemanticVector::new(namespace, &[1.0, 0.0]).unwrap();
        let replacement = SemanticVector::new(namespace, &[0.0, 1.0]).unwrap();
        let other = EmbeddingNamespace::new([1; 32], 1, 1).unwrap();
        let wrong_dimension = SemanticVector::new(other, &[1.0]).unwrap();
        cache.put(&[1; 32], &original).unwrap();
        assert!(matches!(
            cache.put_batch(
                namespace,
                &[([1; 32], &replacement), ([2; 32], &wrong_dimension)]
            ),
            Err(CacheError::BatchNamespaceMismatch)
        ));
        assert_eq!(cache.get(namespace, &[1; 32]).unwrap(), Some(original));
        assert_eq!(cache.get(other, &[2; 32]).unwrap(), None);
        assert!(matches!(
            cache.put_batch(
                namespace,
                &[([2; 32], &replacement), ([2; 32], &replacement)]
            ),
            Err(CacheError::DuplicateBatchDigest)
        ));
        assert_eq!(cache.get(namespace, &[2; 32]).unwrap(), None);
        assert!(matches!(
            cache.put_batch(namespace, &[([2; 32], &replacement); MAX_BATCH_VECTORS + 1]),
            Err(CacheError::BatchTooLarge)
        ));
    }

    #[test]
    fn semantic_cache_rejects_corrupt_bytes_even_when_shape_or_checksum_looks_valid() {
        let cache = cache();
        let namespace = namespace();
        let image = [2; 32];
        let original = SemanticVector::new(namespace, &[1.0, 0.0]).unwrap();
        cache.put(&image, &original).unwrap();

        // A different normalized vector has the same byte length and norm.
        let changed: Vec<_> = [0.0_f32, 1.0]
            .iter()
            .flat_map(|value| value.to_le_bytes())
            .collect();
        cache
            .connection
            .execute("UPDATE semantic_vectors SET components = ?1", [changed])
            .unwrap();
        assert!(matches!(
            cache.get(namespace, &image),
            Err(CacheError::CorruptRecord)
        ));

        for invalid in [
            vec![1.0_f32],
            vec![f32::NAN, 0.0],
            vec![0.0_f32, 0.0],
            vec![1.0_f32, 1.0],
        ] {
            let payload: Vec<_> = invalid
                .iter()
                .flat_map(|value| value.to_le_bytes())
                .collect();
            let checksum = record_checksum(namespace, &image, &payload);
            cache
                .connection
                .execute(
                    "UPDATE semantic_vectors SET components = ?1, checksum = ?2",
                    params![payload, checksum.as_bytes().as_slice()],
                )
                .unwrap();
            assert!(matches!(
                cache.get(namespace, &image),
                Err(CacheError::CorruptRecord)
            ));
        }
    }

    #[test]
    fn semantic_cache_ranks_cosine_scores_and_breaks_ties_by_work_id() {
        let namespace = namespace();
        let aligned = SemanticVector::new(namespace, &[1.0, 0.0]).unwrap();
        let diagonal = SemanticVector::new(namespace, &[1.0, 1.0]).unwrap();
        let opposite = SemanticVector::new(namespace, &[-1.0, 0.0]).unwrap();
        let zero = SemanticVector::new(namespace, &[-0.0, 1.0]).unwrap();
        let candidates = [
            ("last", &opposite),
            ("b", &aligned),
            ("zero", &zero),
            ("diagonal", &diagonal),
            ("A", &aligned),
        ];
        let ranked = rank(&aligned, candidates).unwrap();
        assert_eq!(
            ranked.iter().map(|work| work.work_id).collect::<Vec<_>>(),
            ["A", "b", "diagonal", "zero", "last"]
        );
        assert_eq!(ranked[0].score, 1.0);
        assert!((ranked[2].score - std::f64::consts::FRAC_1_SQRT_2).abs() < 1e-6);
        assert_eq!(ranked[3].score, 0.0);
        assert_eq!(ranked[4].score, -1.0);
        assert!(rank(&aligned, []).unwrap().is_empty());

        let changed = EmbeddingNamespace::new([3; 32], 1, 2).unwrap();
        let wrong = SemanticVector::new(changed, &[1.0, 0.0]).unwrap();
        assert_eq!(
            rank(&aligned, [("other model", &wrong)]),
            Err(VectorError::NamespaceMismatch)
        );
    }

    #[test]
    fn semantic_cache_streaming_top_k_matches_full_sort() {
        let namespace = namespace();
        let query = SemanticVector::new(namespace, &[1.0, 0.0]).unwrap();
        let candidates = [
            ("negative", [-1.0, 0.0]),
            ("z", [1.0, 0.0]),
            ("zero-z", [0.0, 1.0]),
            ("A", [1.0, 0.0]),
            ("diagonal", [1.0, 1.0]),
            ("zero-a", [-0.0, -1.0]),
        ];
        let reference_vectors =
            candidates.map(|(id, values)| (id, SemanticVector::new(namespace, &values).unwrap()));
        let reference = rank(
            &query,
            reference_vectors.iter().map(|(id, vector)| (*id, vector)),
        )
        .unwrap();
        for take in 0..=candidates.len() + 1 {
            let mut top = TopRankedWorks::new(&query, take);
            for (id, values) in candidates {
                let vector = SemanticVector::new(namespace, &values).unwrap();
                top.push(id, &vector).unwrap();
                assert!(top.ranked.len() <= take);
            }
            assert_eq!(top.finish(), reference[..take.min(reference.len())]);
        }
    }

    #[test]
    fn semantic_cache_streaming_top_k_rejects_invalid_candidates() {
        let namespace = namespace();
        let query = SemanticVector::new(namespace, &[1.0, 0.0]).unwrap();
        assert_eq!(
            SemanticVector::new(namespace, &[1.0]),
            Err(VectorError::WrongDimension)
        );
        let wrong_namespace = EmbeddingNamespace::new([1; 32], 1, 1).unwrap();
        let wrong_vector = SemanticVector::new(wrong_namespace, &[1.0]).unwrap();
        let mut top = TopRankedWorks::new(&query, 1);
        top.push("valid", &query).unwrap();
        assert_eq!(
            top.push("wrong", &wrong_vector),
            Err(VectorError::NamespaceMismatch)
        );
        assert_eq!(top.finish(), rank(&query, [("valid", &query)]).unwrap());
    }

    #[test]
    fn semantic_cache_streams_one_namespace_and_decodes_only_current_digests() {
        let cache = cache();
        let namespace = namespace();
        let other = EmbeddingNamespace::new([1; 32], 2, 2).unwrap();
        let aligned = SemanticVector::new(namespace, &[1.0, 0.0]).unwrap();
        let opposite = SemanticVector::new(namespace, &[-1.0, 0.0]).unwrap();
        let other_aligned = SemanticVector::new(other, &[1.0, 0.0]).unwrap();
        let a = [1; 32];
        let b = [2; 32];
        let stale = [3; 32];
        let foreign_only = [4; 32];
        cache.put(&a, &opposite).unwrap();
        cache.put(&b, &aligned).unwrap();
        cache.put(&stale, &aligned).unwrap();
        cache.put(&a, &other_aligned).unwrap();
        cache.put(&foreign_only, &other_aligned).unwrap();
        cache
            .connection
            .execute(
                "UPDATE semantic_vectors SET checksum = x'' WHERE image_digest = ?1",
                [stale.as_slice()],
            )
            .unwrap();

        let current = [(a, "A"), (b, "b")];
        let mut top = TopRankedWorks::new(&aligned, 1);
        let mut seen = Vec::new();
        cache
            .visit_namespace(
                namespace,
                |digest| {
                    seen.push(*digest);
                    current.iter().any(|(candidate, _)| candidate == digest)
                },
                |digest, vector| {
                    let (_, id) = current
                        .iter()
                        .find(|(candidate, _)| candidate == digest)
                        .unwrap();
                    top.push(id, vector).unwrap();
                },
            )
            .unwrap();
        seen.sort_unstable();
        assert_eq!(seen, [a, b, stale]);

        let point_a = cache.get(namespace, &a).unwrap().unwrap();
        let point_b = cache.get(namespace, &b).unwrap().unwrap();
        let ranked = rank(&aligned, [("A", &point_a), ("b", &point_b)]).unwrap();
        assert_eq!(top.finish(), ranked[..1]);
        assert!(matches!(
            cache.visit_namespace(namespace, |digest| *digest == stale, |_, _| unreachable!()),
            Err(CacheError::CorruptRecord)
        ));
    }

    #[test]
    fn semantic_cache_prunes_bounded_pages_in_only_the_requested_namespace() {
        let mut cache = cache();
        let namespace = namespace();
        let other = EmbeddingNamespace::new([1; 32], 2, 2).unwrap();
        let vector = SemanticVector::new(namespace, &[1.0, 0.0]).unwrap();
        let other_vector = SemanticVector::new(other, &[1.0, 0.0]).unwrap();
        let retained = [0; 32];
        let stale = [1; 32];
        cache.put(&retained, &vector).unwrap();
        cache.put(&stale, &vector).unwrap();
        cache.put(&stale, &other_vector).unwrap();
        let current = HashSet::from([retained]);
        let one = NonZeroU32::new(1).unwrap();

        let (removed, cursor) = cache
            .prune_stale_page(namespace, &current, None, one)
            .unwrap();
        assert_eq!((removed, cursor), (0, Some(retained)));
        assert!(cache.get(namespace, &stale).unwrap().is_some());
        let (removed, cursor) = cache
            .prune_stale_page(namespace, &current, cursor.as_ref(), one)
            .unwrap();
        assert_eq!((removed, cursor), (1, Some(stale)));
        assert_eq!(
            cache
                .prune_stale_page(namespace, &current, cursor.as_ref(), one)
                .unwrap(),
            (0, None)
        );
        assert!(cache.get(namespace, &retained).unwrap().is_some());
        assert!(cache.get(namespace, &stale).unwrap().is_none());
        assert!(cache.get(other, &stale).unwrap().is_some());
    }

    #[test]
    fn semantic_cache_prune_rolls_back_the_page_if_a_delete_fails() {
        let mut cache = cache();
        let namespace = namespace();
        let vector = SemanticVector::new(namespace, &[1.0, 0.0]).unwrap();
        let first = [1; 32];
        let last = [2; 32];
        cache.put(&first, &vector).unwrap();
        cache.put(&last, &vector).unwrap();
        cache
            .connection
            .execute_batch(
                "CREATE TEMP TRIGGER reject_second_delete BEFORE DELETE ON semantic_vectors
             WHEN substr(OLD.image_digest, 1, 1) = x'02'
             BEGIN SELECT RAISE(ABORT, 'injected delete failure'); END;",
            )
            .unwrap();
        let page_size = NonZeroU32::new(2).unwrap();
        assert!(matches!(
            cache.prune_stale_page(namespace, &HashSet::new(), None, page_size),
            Err(CacheError::Database(_))
        ));
        assert!(cache.get(namespace, &first).unwrap().is_some());
        assert!(cache.get(namespace, &last).unwrap().is_some());
        cache
            .connection
            .execute_batch("DROP TRIGGER reject_second_delete")
            .unwrap();
        assert_eq!(
            cache
                .prune_stale_page(namespace, &HashSet::new(), None, page_size)
                .unwrap(),
            (2, Some(last))
        );
    }

    #[test]
    fn semantic_cache_refuses_to_initialize_an_unrelated_database() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch("CREATE TABLE other (value INTEGER);")
            .unwrap();
        assert!(matches!(
            SemanticCache::initialize(connection),
            Err(CacheError::Incompatible)
        ));
    }
}
