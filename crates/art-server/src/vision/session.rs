use std::{
    collections::HashMap,
    fs::File,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use ort::{session::Session, value::{DynTensor, Tensor}};
use sha2::{Digest, Sha256};

use super::{DataFile, Graph, TensorInput, TensorOutput, TensorValues, VettedGraphs, VisionBackend, VisionError};

impl VettedGraphs {
    pub(super) fn bind(self) -> Box<dyn VisionBackend> {
        let sessions = Sessions::default();
        (self.adapter)(Box::new(move |role, inputs, outputs| {
            let mut matches = self.graphs.iter().filter(|graph| graph.role == role);
            let graph = matches.next().ok_or_else(VisionError::unavailable)?;
            if matches.next().is_some() {
                return Err(VisionError::failed("graph role"));
            }
            validate_inputs(&inputs)?;
            let session = sessions.acquire(graph, open)?;
            run_outputs(&session, inputs, outputs)
        }))
    }
}

type GraphKey = (&'static str, &'static str);
type Slot<T> = Arc<Mutex<Option<Arc<Mutex<T>>>>>;

struct Entry<T> {
    path: PathBuf,
    byte_len: u64,
    sha256: [u8; 32],
    data: Vec<DataFile>,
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
    fn acquire(&self, graph: &Graph, initialize: impl FnOnce(&[u8], &Graph) -> Result<T, VisionError>) -> Result<Arc<Mutex<T>>, VisionError> {
        let slot = {
            let mut table = self.table.lock().map_err(|_| VisionError::failed("session table"))?;
            let entry = table.entry((graph.role, graph.revision)).or_insert_with(|| Entry {
                path: graph.path.clone(),
                byte_len: graph.byte_len,
                sha256: graph.sha256,
                data: graph.data.clone(),
                slot: Arc::new(Mutex::new(None)),
            });
            if entry.path != graph.path {
                return Err(VisionError::failed("graph path changed"));
            }
            if entry.byte_len != graph.byte_len || entry.sha256 != graph.sha256 || entry.data != graph.data {
                return Err(VisionError::failed("graph approval changed"));
            }
            entry.slot.clone()
        };
        let mut session = slot.lock().map_err(|_| VisionError::failed("session initialization"))?;
        if let Some(acquired) = &*session {
            return Ok(acquired.clone());
        }
        let bytes = verified_bytes(graph)?;
        if !graph.data.is_empty() {
            verify_external_data(graph)?;
        }
        let acquired = Arc::new(Mutex::new(initialize(&bytes, graph)?));
        *session = Some(acquired.clone());
        Ok(acquired)
    }
}

pub(super) fn verified_bytes(graph: &Graph) -> Result<Vec<u8>, VisionError> {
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

fn verify_external_data(graph: &Graph) -> Result<(), VisionError> {
    let directory = graph.path.parent().ok_or_else(|| VisionError::failed("graph data path"))?;
    for data in &graph.data {
        let mut components = Path::new(data.name).components();
        if !matches!((components.next(), components.next()), (Some(std::path::Component::Normal(_)), None)) {
            return Err(VisionError::failed("graph data path"));
        }
        let path = directory.join(data.name);
        let file = File::open(&path).map_err(|error| match error.kind() {
            ErrorKind::NotFound => VisionError::unavailable(),
            _ => VisionError::failed("graph data file"),
        })?;
        let metadata = file.metadata().map_err(|_| VisionError::failed("graph data file"))?;
        if !metadata.is_file() {
            return Err(VisionError::failed("graph data file"));
        }
        if data.byte_len == 0 || metadata.len() != data.byte_len {
            return Err(VisionError::failed("graph data length"));
        }
        let limit = data.byte_len.checked_add(1).ok_or_else(|| VisionError::failed("graph data length"))?;
        let mut reader = file.take(limit);
        let mut hasher = Sha256::new();
        let mut buffer = [0_u8; 64 * 1024];
        let mut total = 0_u64;
        loop {
            let read = reader.read(&mut buffer).map_err(|_| VisionError::failed("graph data read"))?;
            if read == 0 {
                break;
            }
            total += read as u64;
            if total > data.byte_len {
                return Err(VisionError::failed("graph data length"));
            }
            hasher.update(&buffer[..read]);
        }
        if total != data.byte_len {
            return Err(VisionError::failed("graph data length"));
        }
        let digest: [u8; 32] = hasher.finalize().into();
        if digest != data.sha256 {
            return Err(VisionError::failed("graph data SHA-256"));
        }
    }
    Ok(())
}

fn require_file(path: &Path) -> Result<(), VisionError> {
    match std::fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Err(VisionError::unavailable()),
        _ => Err(VisionError::failed("graph or runtime file")),
    }
}

fn open(bytes: &[u8], graph: &Graph) -> Result<Session, VisionError> {
    let runtime = std::env::var_os("ORT_DYLIB_PATH").map(PathBuf::from);
    open_with_runtime(bytes, graph, runtime.as_deref())
}

fn open_with_runtime(bytes: &[u8], graph: &Graph, runtime: Option<&Path>) -> Result<Session, VisionError> {
    require_file(runtime.ok_or_else(VisionError::unavailable)?)?;
    // Dynamic ORT initialization can panic before the builder can return an error.
    let builder = std::panic::catch_unwind(|| {
        let environment = dub_core::runtime::ort_env()
            .map_err(|_| VisionError::failed("ONNX Runtime initialization"))?;
        Session::builder(&environment).map_err(|_| VisionError::failed("ONNX session builder"))
    })
    .map_err(|_| VisionError::failed("ONNX Runtime initialization"))??;
    let mut builder = builder
        .with_no_environment_execution_providers()
        .map_err(|_| VisionError::failed("ONNX CPU session options"))?
        .with_execution_providers([ort::ep::CPU::default().build().error_on_failure()])
        .map_err(|_| VisionError::failed("ONNX CPU provider"))?;
    let session = if graph.data.is_empty() {
        builder.commit_from_memory(bytes)
    } else {
        builder.commit_from_file(&graph.path)
    };
    session.map_err(|_| VisionError::failed("ONNX graph"))
}

fn element_count(shape: &[usize]) -> Option<usize> {
    shape.iter().try_fold(1_usize, |count, &axis| {
        if i64::try_from(axis).is_err() {
            return None;
        }
        count.checked_mul(axis)
    })
}

fn validate_inputs(inputs: &[TensorInput]) -> Result<(), VisionError> {
    if inputs.is_empty() || inputs.iter().any(|input| {
        let count = match &input.values {
            TensorValues::F32(values) => values.len(),
            TensorValues::I64(values) => values.len(),
        };
        element_count(&input.shape) != Some(count)
            || matches!(&input.values, TensorValues::F32(values) if values.iter().any(|value| !value.is_finite()))
    }) {
        return Err(VisionError::failed("ONNX input tensor"));
    }
    Ok(())
}

fn run_outputs(session: &Mutex<Session>, inputs: Vec<TensorInput>, output_names: &[&str]) -> Result<Vec<TensorOutput>, VisionError> {
    let tensors = inputs.into_iter().map(|input| {
        let tensor: DynTensor = match input.values {
            TensorValues::F32(values) => Tensor::from_array((input.shape, values)).map_err(|_| VisionError::failed("ONNX input tensor"))?.upcast(),
            TensorValues::I64(values) => Tensor::from_array((input.shape, values)).map_err(|_| VisionError::failed("ONNX input tensor"))?.upcast(),
        };
        Ok((input.name.to_owned(), tensor))
    }).collect::<Result<Vec<(String, DynTensor)>, VisionError>>()?;
    let mut session = session.lock().map_err(|_| VisionError::failed("ONNX session lock"))?;
    let outputs = session.run(tensors).map_err(|_| VisionError::failed("ONNX inference"))?;
    let mut results = Vec::with_capacity(output_names.len());
    for name in output_names {
        let (shape, values) = outputs.get(*name).ok_or_else(|| VisionError::failed("ONNX output name"))?
            .try_extract_tensor::<f32>().map_err(|_| VisionError::failed("ONNX output tensor"))?;
        let shape = shape.iter().copied().map(usize::try_from).collect::<Result<Vec<_>, _>>()
            .map_err(|_| VisionError::failed("ONNX output shape"))?;
        if element_count(&shape) != Some(values.len()) || values.iter().any(|value| !value.is_finite()) {
            return Err(VisionError::failed("ONNX output tensor"));
        }
        results.push((shape, values.to_vec()));
    }
    Ok(results)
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
            data: Vec::new(),
        };

        for unexpected in [replacement.as_slice(), b"short", b"approved graph with extra bytes"] {
            std::fs::write(&graph.path, unexpected).unwrap();
            let error = sessions.acquire(&graph, |_, _| panic!("unapproved bytes reached initialization")).unwrap_err();
            assert_eq!(error.code, "vision_failed");
            assert_eq!(error.detail, if unexpected.len() == approved.len() { "graph SHA-256" } else { "graph length" });
        }

        std::fs::write(&graph.path, approved).unwrap();
        let failure = sessions.acquire(&graph, |_, _| Err(VisionError::unavailable()));
        assert_eq!(failure.unwrap_err().code, "vision_unavailable");

        let calls = AtomicUsize::new(0);
        let start = Barrier::new(2);
        let initialize = |bytes: &[u8], _: &Graph| {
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
        let reused = sessions.acquire(&graph, |_, _| panic!("cached session must not reinitialize")).unwrap();
        assert!(Arc::ptr_eq(&cached, &reused));
        for changed in [
            Graph { path: root.path().join("other.onnx"), data: Vec::new(), ..graph },
            Graph { path: graph.path.clone(), byte_len: graph.byte_len + 1, data: Vec::new(), ..graph },
            Graph { path: graph.path.clone(), sha256: Sha256::digest(replacement).into(), data: Vec::new(), ..graph },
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
            data: Vec::new(),
        };
        std::fs::write(&graph.path, malformed).unwrap();
        let sessions = Sessions::<()>::default();
        let attempts = AtomicUsize::new(0);

        for _ in 0..2 {
            let error = sessions.acquire(&graph, |bytes, _| {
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
            data: Vec::new(),
        };
        assert!(matches!(verified_bytes(&graph), Err(error) if error.code == "vision_unavailable"));
        let missing_runtime = root.path().join("missing-runtime");
        assert!(matches!(open_with_runtime(b"graph", &graph, Some(&missing_runtime)), Err(error) if error.code == "vision_unavailable"));
        let input = TensorInput { name: "pixels", shape: vec![1, 3, 2, 2], values: vec![0.0; 11].into() };
        assert_eq!(validate_inputs(&[input]).unwrap_err().code, "vision_failed");
        assert_eq!(element_count(&[usize::MAX, 2]), None);
    }

    #[test]
    fn external_graph_data_must_match_pinned_length_and_sha256() {
        let root = tempfile::tempdir().unwrap();
        let graph_path = root.path().join("graph.onnx");
        std::fs::write(&graph_path, b"graph").unwrap();
        let content = b"tensor data";
        std::fs::write(root.path().join("tensor.onnx_data"), content).unwrap();
        let digest = |bytes: &[u8]| -> [u8; 32] { Sha256::digest(bytes).into() };
        let graph = |byte_len: u64, sha256: [u8; 32]| Graph {
            path: graph_path.clone(),
            role: "prompt",
            revision: "one",
            byte_len: 5,
            sha256: digest(b"graph"),
            data: vec![DataFile { name: "tensor.onnx_data", byte_len, sha256 }],
        };
        assert!(verify_external_data(&graph(content.len() as u64, digest(content))).is_ok());
        let error = verify_external_data(&graph(content.len() as u64 + 1, digest(content))).unwrap_err();
        assert_eq!(error.detail, "graph data length");
        let error = verify_external_data(&graph(content.len() as u64, digest(b"other data"))).unwrap_err();
        assert_eq!(error.detail, "graph data SHA-256");
        let escape = Graph {
            data: vec![DataFile { name: "../tensor.onnx_data", byte_len: content.len() as u64, sha256: digest(content) }],
            ..graph(content.len() as u64, digest(content))
        };
        assert_eq!(verify_external_data(&escape).unwrap_err().detail, "graph data path");
        std::fs::remove_file(root.path().join("tensor.onnx_data")).unwrap();
        assert_eq!(verify_external_data(&graph(content.len() as u64, digest(content))).unwrap_err().code, "vision_unavailable");
    }
}
