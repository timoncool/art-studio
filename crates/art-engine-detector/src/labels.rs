//! Label matrices from the owner's image-moderation `labels.json`: child / person+animal /
//! zoo signals, linear levels, categories and facet tags. Ported from
//! `D:\Projects\TEMP\image-moderation\src\moderation\tags.rs` (labels logic only, no policy).

use serde::{Deserialize, Serialize};

#[derive(Debug)]
pub enum LabelsError {
    Parse(serde_json::Error),
    Invalid(String),
}

#[derive(Debug, Deserialize)]
struct RawLabels {
    version: String,
    dim: usize,
    child: RawSoftmax,
    person_animal: RawMargin,
    zoo: RawMargin,
    levels: RawLevels,
    moderation: Vec<RawCategory>,
    facets: Vec<RawFacet>,
}

#[derive(Debug, Deserialize)]
struct RawSoftmax {
    vectors: Vec<Vec<f32>>,
    positive: Vec<usize>,
    scale: f32,
}

#[derive(Debug, Deserialize)]
struct RawMargin {
    positive: Vec<Vec<f32>>,
    negative: Vec<Vec<f32>>,
}

#[derive(Debug, Deserialize)]
struct RawLevels {
    nsfw: RawHead,
    nudity: RawHead,
    explicit: RawHead,
}

#[derive(Debug, Deserialize)]
struct RawHead {
    weights: Vec<f32>,
    bias: f32,
}

#[derive(Debug, Deserialize)]
struct RawCategory {
    id: String,
    threshold: f32,
    method: RawMethod,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum RawMethod {
    Margin(RawMargin),
    Head { weights: Vec<f32>, bias: f32 },
}

#[derive(Debug, Deserialize)]
struct RawFacet {
    id: String,
    mode: FacetMode,
    #[serde(default)]
    sites: Vec<String>,
    tags: Vec<RawTag>,
}

#[derive(Debug, Deserialize)]
struct RawTag {
    id: String,
    threshold: f32,
    #[serde(default = "unit_scale")]
    scale: f32,
    method: RawMethod,
}

fn unit_scale() -> f32 {
    1.0
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum FacetMode {
    One,
    Multi,
}

#[derive(Clone, Debug)]
struct Matrix {
    data: Vec<f32>,
    dim: usize,
}

impl Matrix {
    fn new(rows: &[Vec<f32>], dim: usize, what: &str) -> Result<Self, LabelsError> {
        let mut data = Vec::with_capacity(rows.len() * dim);
        for row in rows {
            if row.len() != dim {
                return Err(LabelsError::Invalid(format!("{what}: vector of {} instead of {dim}", row.len())));
            }
            data.extend_from_slice(row);
        }
        if data.is_empty() {
            return Err(LabelsError::Invalid(format!("{what}: no vectors")));
        }
        Ok(Self { data, dim })
    }

    fn rows(&self) -> impl Iterator<Item = &[f32]> {
        self.data.chunks_exact(self.dim)
    }

    fn max_dot(&self, v: &[f32]) -> f32 {
        self.rows().map(|r| dot(r, v)).fold(f32::NEG_INFINITY, f32::max)
    }
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

#[derive(Clone, Debug)]
struct Margin {
    positive: Matrix,
    negative: Matrix,
}

impl Margin {
    fn from_raw(raw: &RawMargin, dim: usize, what: &str) -> Result<Self, LabelsError> {
        Ok(Self {
            positive: Matrix::new(&raw.positive, dim, what)?,
            negative: Matrix::new(&raw.negative, dim, what)?,
        })
    }

    fn score(&self, v: &[f32]) -> f32 {
        self.positive.max_dot(v) - self.negative.max_dot(v)
    }
}

#[derive(Clone, Debug)]
enum Method {
    Margin(Margin),
    Head { weights: Vec<f32>, bias: f32 },
}

impl Method {
    fn from_raw(raw: &RawMethod, dim: usize, what: &str) -> Result<Self, LabelsError> {
        match raw {
            RawMethod::Margin(margin) => Ok(Method::Margin(Margin::from_raw(margin, dim, what)?)),
            RawMethod::Head { weights, bias } => {
                if weights.len() != dim {
                    return Err(LabelsError::Invalid(format!("{what}: layer of {} instead of {dim}", weights.len())));
                }
                Ok(Method::Head { weights: weights.clone(), bias: *bias })
            }
        }
    }

    fn score(&self, v: &[f32]) -> f32 {
        match self {
            Method::Margin(margin) => margin.score(v),
            Method::Head { weights, bias } => dot(weights, v) + bias,
        }
    }
}

#[derive(Clone, Debug)]
struct Tag {
    id: String,
    threshold: f32,
    scale: f32,
    method: Method,
}

#[derive(Clone, Debug)]
struct Category {
    id: String,
    threshold: f32,
    method: Method,
}

#[derive(Clone, Debug)]
struct Facet {
    id: String,
    mode: FacetMode,
    tags: Vec<Tag>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct TagHit {
    pub facet: String,
    pub tag: String,
    pub score: f32,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CategoryScore {
    pub category: String,
    pub score: f32,
    pub detected: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct LevelSignals {
    pub nsfw: f32,
    pub nudity: f32,
    pub explicit: f32,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Signals {
    pub child: f32,
    pub person_animal: f32,
    pub zoo: f32,
    pub levels: LevelSignals,
}

#[derive(Clone, Debug)]
pub struct Labels {
    pub version: String,
    pub dim: usize,
    child_vectors: Matrix,
    child_positive: Vec<bool>,
    child_scale: f32,
    person_animal: Margin,
    zoo: Margin,
    levels: [Method; 3],
    moderation: Vec<Category>,
    facets: Vec<Facet>,
}

#[cfg(test)]
#[test]
fn studio_vocabulary_excludes_unrelated_heads_before_thresholding() {
    let labels = Labels::parse(include_str!("../../../distribution/detector/labels.json")).unwrap();
    let vocabulary = labels.facets.iter().flat_map(|facet|
        facet.tags.iter().map(move |hit| (facet.id.as_str(), hit.id.as_str()))
    ).collect::<Vec<_>>();
    assert!(vocabulary.contains(&("content","landscape")));
    assert!(vocabulary.contains(&("quality","weird")));
    assert!(vocabulary.contains(&("style","anime")));
    assert!(vocabulary.iter().all(|(facet, _)| matches!(*facet, "quality" | "style" | "content" | "genre")));
    assert!(!labels.moderation.is_empty());
}

impl Labels {
    pub fn parse(text: &str) -> Result<Self, LabelsError> {
        let raw: RawLabels = serde_json::from_str(text).map_err(LabelsError::Parse)?;
        let dim = raw.dim;
        let child_vectors = Matrix::new(&raw.child.vectors, dim, "child")?;
        let mut child_positive = vec![false; child_vectors.data.len() / dim];
        for &index in &raw.child.positive {
            let slot = child_positive.get_mut(index).ok_or_else(|| LabelsError::Invalid("child positive".into()))?;
            *slot = true;
        }
        let head = |h: &RawHead, what: &str| -> Result<Method, LabelsError> {
            Method::from_raw(&RawMethod::Head { weights: h.weights.clone(), bias: h.bias }, dim, what)
        };
        let moderation = raw
            .moderation
            .iter()
            .map(|c| Ok(Category { id: c.id.clone(), threshold: c.threshold, method: Method::from_raw(&c.method, dim, &c.id)? }))
            .collect::<Result<Vec<_>, LabelsError>>()?;
        let facets = raw
            .facets
            .iter()
            // Shared weights include unrelated application vocabularies. Only build
            // the general Studio heads, never a union over every vocabulary.
            .filter(|f| f.sites.is_empty() || f.sites.iter().any(|id| id == "sfw"))
            .map(|f| {
                let tags = f
                    .tags
                    .iter()
                    .map(|t| {
                        Ok(Tag {
                            id: t.id.clone(),
                            threshold: t.threshold,
                            scale: t.scale,
                            method: Method::from_raw(&t.method, dim, &format!("{}/{}", f.id, t.id))?,
                        })
                    })
                    .collect::<Result<Vec<_>, LabelsError>>()?;
                Ok(Facet { id: f.id.clone(), mode: f.mode, tags })
            })
            .collect::<Result<Vec<_>, LabelsError>>()?;
        Ok(Self {
            version: raw.version,
            dim,
            child_vectors,
            child_positive,
            child_scale: raw.child.scale,
            person_animal: Margin::from_raw(&raw.person_animal, dim, "person_animal")?,
            zoo: Margin::from_raw(&raw.zoo, dim, "zoo")?,
            levels: [head(&raw.levels.nsfw, "nsfw")?, head(&raw.levels.nudity, "nudity")?, head(&raw.levels.explicit, "explicit")?],
            moderation,
            facets,
        })
    }

    pub fn signals(&self, embedding: &[f32]) -> Signals {
        let logits: Vec<f32> = self.child_vectors.rows().map(|r| self.child_scale * dot(r, embedding)).collect();
        let max = logits.iter().copied().fold(f32::NEG_INFINITY, f32::max);
        let (mut positive, mut total) = (0.0f32, 0.0f32);
        for (logit, is_positive) in logits.iter().zip(self.child_positive.iter()) {
            let p = (logit - max).exp();
            total += p;
            if *is_positive {
                positive += p;
            }
        }
        Signals {
            child: positive / total,
            person_animal: self.person_animal.score(embedding),
            zoo: self.zoo.score(embedding),
            levels: LevelSignals {
                nsfw: self.levels[0].score(embedding),
                nudity: self.levels[1].score(embedding),
                explicit: self.levels[2].score(embedding),
            },
        }
    }

    pub fn categories(&self, embedding: &[f32]) -> Vec<CategoryScore> {
        self.moderation
            .iter()
            .map(|c| {
                let score = c.method.score(embedding);
                CategoryScore { category: c.id.clone(), score, detected: score >= c.threshold }
            })
            .collect()
    }

    /// `threshold_scale` below 1 loosens the calibrated thresholds to surface more facets.
    pub fn tags(&self, embedding: &[f32], threshold_scale: f32) -> Vec<TagHit> {
        let mut out = Vec::new();
        for facet in &self.facets {
            let threshold = |t: &Tag| t.threshold * threshold_scale;
            let scored = facet.tags.iter().map(|t| (t, t.method.score(embedding)));
            match facet.mode {
                FacetMode::Multi => {
                    for (tag, score) in scored {
                        if score >= threshold(tag) {
                            out.push(TagHit { facet: facet.id.clone(), tag: tag.id.clone(), score });
                        }
                    }
                }
                FacetMode::One => {
                    let best = scored.filter(|(tag, score)| *score >= threshold(tag)).max_by(|a, b| {
                        ((a.1 - threshold(a.0)) / a.0.scale).total_cmp(&((b.1 - threshold(b.0)) / b.0.scale))
                    });
                    if let Some((tag, score)) = best {
                        out.push(TagHit { facet: facet.id.clone(), tag: tag.id.clone(), score });
                    }
                }
            }
        }
        out
    }
}
