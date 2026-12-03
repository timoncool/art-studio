use std::{
    collections::HashMap,
    fs::File,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use ort::{session::Session, value::Tensor};
use sha2::{Digest, Sha256};

use super::{Graph, TensorInput, TensorOutput, VettedGraphs, VisionBackend, VisionError};

impl VettedGraphs {
    pub(super) fn bind(self) -> Box<dyn VisionBackend> {
        let sessions = Sessions::default();
        (self.adapter)(Box::new(move |role, inputs, output| {
            let mut matches = self.graphs.iter().filter(|graph| graph.role == role);
            let graph = matches.next().ok_or_else(VisionError::unavailable)?;
            if matches.next().is_some() {
                return Err(VisionError::failed("graph role"));
            }
            validate_inputs(&inputs)?;
            let session = sessions.acquire(graph, open)?;
            run_f32(&session, inputs, output)
        }))
    }
}

type GraphKey = (&'static str, &'static str);
type Slot<T> = Arc<Mutex<Option<Arc<Mutex<T>>>>>;

struct Entry<T> {
    path: PathBuf,
    byte_len: u64,
    sha256: [u8; 32],
    slot: Slot<T>,
}

struct Sessions<T> {
    table: Mutex<HashMap<GraphKey, Entry<T>>>,
}

impl<T> Default for Sessions<T> {
    fn default() -> Self {
        Self { table: Mutex::new(HashMap::new()) }
    }
}

impl<T> Sessions<T> {
    fn acquire(&self, graph: &Graph, initialize: impl FnOnce(&[u8]) -> Result<T, VisionError>) -> Result<Arc<Mutex<T>>, VisionError> {
        let slot = {
            let mut table = self.table.lock().map_err(|_| VisionError::failed("session table"))?;
            let entry = table.entry((graph.role, graph.revision)).or_insert_with(|| Entry {
                path: graph.path.clone(),
                byte_len: graph.byte_len,
                sha256: graph.sha256,
                slot: Arc::new(Mutex::new(None)),
            });
            if entry.path != graph.path {
                return Err(VisionError::failed("graph path changed"));
            }
            if entry.byte_len != graph.byte_len || entry.sha256 != graph.sha256 {
                return Err(VisionError::failed("graph approval changed"));
            }
            entry.slot.clone()
        };
        let mut session = slot.lock().map_err(|_| VisionError::failed("session initialization"))?;
        if let Some(acquired) = &*session {
            return Ok(acquired.clone());
        }
        let bytes = verified_bytes(graph)?;
        let acquired = Arc::new(Mutex::new(initialize(&bytes)?));
        *session = Some(acquired.clone());
        Ok(acquired)
    }
}

fn verified_bytes(graph: &Graph) -> Result<Vec<u8>, VisionError> {
    let file = File::open(&graph.path).map_err(|error| match error.kind() {
        ErrorKind::NotFound => VisionError::unavailable(),
        _ => VisionError::failed("graph file"),
    })?;
    let metadata = file.metadata().map_err(|_| VisionError::failed("graph file"))?;
    if !metadata.is_file() {
        return Err(VisionError::failed("graph file"));
    }
    if graph.byte_len == 0 || metadata.len() != graph.byte_len {
        return Err(VisionError::failed("graph length"));
    }
    let limit = graph.byte_len.checked_add(1).ok_or_else(|| VisionError::failed("graph length"))?;
    let mut bytes = Vec::new();
    let capacity = usize::try_from(limit).map_err(|_| VisionError::failed("graph length"))?;
    bytes.try_reserve_exact(capacity).map_err(|_| VisionError::failed("graph buffer"))?;
    file.take(limit).read_to_end(&mut bytes).map_err(|_| VisionError::failed("graph read"))?;
    if bytes.len() as u64 != graph.byte_len {
        return Err(VisionError::failed("graph length"));
    }
    let digest: [u8; 32] = Sha256::digest(&bytes).into();
    if digest != graph.sha256 {
        return Err(VisionError::failed("graph SHA-256"));
    }
    Ok(bytes)
}

fn require_file(path: &Path) -> Result<(), VisionError> {
    match std::fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Err(VisionError::unavailable()),
        _ => Err(VisionError::failed("graph or runtime file")),
    }
}

fn open(bytes: &[u8]) -> Result<Session, VisionError> {
    let runtime = std::env::var_os("ORT_DYLIB_PATH").map(PathBuf::from);
    open_with_runtime(bytes, runtime.as_deref())
}

fn open_with_runtime(bytes: &[u8], runtime: Option<&Path>) -> Result<Session, VisionError> {
    require_file(runtime.ok_or_else(VisionError::unavailable)?)?;
    // Dynamic ORT initialization can panic before the builder can return an error.
    let builder = std::panic::catch_unwind(|| {
        let environment = dub_core::runtime::ort_env()
            .map_err(|_| VisionError::failed("ONNX Runtime initialization"))?;
        Session::builder(&environment).map_err(|_| VisionError::failed("ONNX session builder"))
    })
    .map_err(|_| VisionError::failed("ONNX Runtime initialization"))??;
    builder
        .with_no_environment_execution_providers()
        .map_err(|_| VisionError::failed("ONNX CPU session options"))?
        .with_execution_providers([ort::ep::CPU::default().build().error_on_failure()])
        .map_err(|_| VisionError::failed("ONNX CPU provider"))?
        .commit_from_memory(bytes)
        .map_err(|_| VisionError::failed("ONNX graph"))
}

fn element_count(shape: &[usize]) -> Option<usize> {
    shape.iter().try_fold(1_usize, |count, &axis| {
        if axis == 0 || i64::try_from(axis).is_err() {
            return None;
        }
        count.checked_mul(axis)
    })
}

fn validate_inputs(inputs: &[TensorInput]) -> Result<(), VisionError> {
    if inputs.is_empty() || inputs.iter().any(|input| {
        element_count(&input.shape) != Some(input.values.len()) || input.values.iter().any(|value| !value.is_finite())
    }) {
        return Err(VisionError::failed("ONNX input tensor"));
    }
    Ok(())
}

fn run_f32(session: &Mutex<Session>, inputs: Vec<TensorInput>, output: &str) -> Result<TensorOutput, VisionError> {
    let tensors = inputs.into_iter().map(|input| {
        let tensor = Tensor::from_array((input.shape, input.values)).map_err(|_| VisionError::failed("ONNX input tensor"))?;
        Ok((input.name, tensor))
    }).collect::<Result<Vec<_>, VisionError>>()?;
    let mut session = session.lock().map_err(|_| VisionError::failed("ONNX session lock"))?;
    let outputs = session.run(tensors).map_err(|_| VisionError::failed("ONNX inference"))?;
    let (shape, values) = outputs.get(output).ok_or_else(|| VisionError::failed("ONNX output name"))?
        .try_extract_tensor::<f32>().map_err(|_| VisionError::failed("ONNX output tensor"))?;
    let shape = shape.iter().copied().map(usize::try_from).collect::<Result<Vec<_>, _>>()
        .map_err(|_| VisionError::failed("ONNX output shape"))?;
    if element_count(&shape) != Some(values.len()) || values.iter().any(|value| !value.is_finite()) {
        return Err(VisionError::failed("ONNX output tensor"));
    }
    Ok((shape, values.to_vec()))
}

#[cfg(test)]
mod tests {
    use std::sync::{atomic::{AtomicUsize, Ordering::Relaxed}, Barrier};

    use super::*;

    #[test]
    fn session_initialization_uses_only_approved_graph_bytes() {
        let root = tempfile::tempdir().unwrap();
        let approved = b"approved graph";
        let replacement = b"replaced graph";
        assert_eq!(approved.len(), replacement.len());
        let sessions = Sessions::default();
        let graph = Graph {
            path: root.path().join("graph.onnx"),
            role: "encode",
            revision: "one",
            byte_len: approved.len() as u64,
            sha256: Sha256::digest(approved).into(),
        };

        for unexpected in [replacement.as_slice(), b"short", b"approved graph with extra bytes"] {
            std::fs::write(&graph.path, unexpected).unwrap();
            let error = sessions.acquire(&graph, |_| panic!("unapproved bytes reached initialization")).unwrap_err();
            assert_eq!(error.code, "vision_failed");
            assert_eq!(error.detail, if unexpected.len() == approved.len() { "graph SHA-256" } else { "graph length" });
        }

        std::fs::write(&graph.path, approved).unwrap();
        let failure = sessions.acquire(&graph, |_| Err(VisionError::unavailable()));
        assert_eq!(failure.unwrap_err().code, "vision_unavailable");

        let calls = AtomicUsize::new(0);
        let start = Barrier::new(2);
        let initialize = |bytes: &[u8]| {
            assert_eq!(bytes, approved);
            calls.fetch_add(1, Relaxed);
            Ok(bytes.to_vec())
        };
        let fetch = || {
            start.wait();
            sessions.acquire(&graph, initialize).unwrap()
        };
        let cached = std::thread::scope(|scope| {
            let first = scope.spawn(fetch);
            let second = fetch();
            assert!(Arc::ptr_eq(&first.join().unwrap(), &second));
            second
        });
        assert_eq!(calls.load(Relaxed), 1);

        std::fs::write(&graph.path, replacement).unwrap();
        let reused = sessions.acquire(&graph, |_| panic!("cached session must not reinitialize")).unwrap();
        assert!(Arc::ptr_eq(&cached, &reused));
        for changed in [
            Graph { path: root.path().join("other.onnx"), ..graph },
            Graph { path: graph.path.clone(), byte_len: graph.byte_len + 1, ..graph },
            Graph { sha256: Sha256::digest(replacement).into(), ..graph },
        ] {
            assert_eq!(sessions.acquire(&changed, initialize).unwrap_err().code, "vision_failed");
        }
    }

    #[test]
    fn malformed_approved_graph_does_not_cache_a_session() {
        let root = tempfile::tempdir().unwrap();
        let malformed = b"\x08"; // ONNX ir_version field tag without its value.
        let graph = Graph {
            path: root.path().join("malformed.onnx"),
            role: "encode",
            revision: "one",
            byte_len: malformed.len() as u64,
            sha256: Sha256::digest(malformed).into(),
        };
        std::fs::write(&graph.path, malformed).unwrap();
        let sessions = Sessions::<()>::default();
        let attempts = AtomicUsize::new(0);

        for _ in 0..2 {
            let error = sessions.acquire(&graph, |bytes| {
                assert_eq!(bytes, malformed);
                attempts.fetch_add(1, Relaxed);
                Err(VisionError::failed("ONNX graph"))
            }).unwrap_err();
            assert_eq!(error.code, "vision_failed");
            assert_eq!(error.detail, "ONNX graph");
        }
        assert_eq!(attempts.load(Relaxed), 2);
    }

    #[test]
    fn missing_graph_and_malformed_input_do_not_need_native_runtime() {
        let root = tempfile::tempdir().unwrap();
        let graph = Graph {
            path: root.path().join("missing.onnx"),
            role: "encode",
            revision: "one",
            byte_len: 5,
            sha256: Sha256::digest(b"graph").into(),
        };
        assert!(matches!(verified_bytes(&graph), Err(error) if error.code == "vision_unavailable"));
        let missing_runtime = root.path().join("missing-runtime");
        assert!(matches!(open_with_runtime(b"graph", Some(&missing_runtime)), Err(error) if error.code == "vision_unavailable"));
        let input = TensorInput { name: "pixels", shape: vec![1, 3, 2, 2], values: vec![0.0; 11] };
        assert_eq!(validate_inputs(&[input]).unwrap_err().code, "vision_failed");
        assert_eq!(element_count(&[usize::MAX, 2]), None);
    }
}
