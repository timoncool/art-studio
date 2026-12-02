use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use ort::{session::Session, value::Tensor};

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
    fn acquire(&self, graph: &Graph, initialize: impl FnOnce(&Path) -> Result<T, VisionError>) -> Result<Arc<Mutex<T>>, VisionError> {
        let slot = {
            let mut table = self.table.lock().map_err(|_| VisionError::failed("session table"))?;
            let entry = table.entry((graph.role, graph.revision)).or_insert_with(|| Entry {
                path: graph.path.clone(),
                slot: Arc::new(Mutex::new(None)),
            });
            if entry.path != graph.path {
                return Err(VisionError::failed("graph path changed"));
            }
            entry.slot.clone()
        };
        let mut session = slot.lock().map_err(|_| VisionError::failed("session initialization"))?;
        if let Some(acquired) = &*session {
            return Ok(acquired.clone());
        }
        let acquired = Arc::new(Mutex::new(initialize(&graph.path)?));
        *session = Some(acquired.clone());
        Ok(acquired)
    }
}

fn require_file(path: &Path) -> Result<(), VisionError> {
    match std::fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Err(VisionError::unavailable()),
        _ => Err(VisionError::failed("graph or runtime file")),
    }
}

fn open(path: &Path) -> Result<Session, VisionError> {
    let runtime = std::env::var_os("ORT_DYLIB_PATH").map(PathBuf::from);
    open_with_runtime(path, runtime.as_deref())
}

fn open_with_runtime(path: &Path, runtime: Option<&Path>) -> Result<Session, VisionError> {
    require_file(path)?;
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
        .commit_from_file(path)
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
    use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

    use super::*;

    #[test]
    fn failed_initialization_retries_and_concurrent_acquires_share_one_success() {
        let sessions = Sessions::default();
        let graph = Graph { path: "graph.onnx".into(), role: "encode", revision: "one" };
        let attempts = AtomicUsize::new(0);
        let failure = sessions.acquire(&graph, |_| {
            attempts.fetch_add(1, Relaxed);
            Err(VisionError::unavailable())
        });
        assert_eq!(failure.unwrap_err().code, "vision_unavailable");
        let initialize = |_: &Path| Ok(attempts.fetch_add(1, Relaxed));
        std::thread::scope(|scope| {
            let first = scope.spawn(|| sessions.acquire(&graph, initialize).unwrap());
            let second = sessions.acquire(&graph, initialize).unwrap();
            assert!(Arc::ptr_eq(&first.join().unwrap(), &second));
        });
        assert_eq!(attempts.load(Relaxed), 2);
        let changed = Graph { path: "other.onnx".into(), ..graph };
        assert_eq!(sessions.acquire(&changed, initialize).unwrap_err().code, "vision_failed");
    }

    #[test]
    fn missing_graph_and_malformed_input_do_not_need_native_runtime() {
        let root = tempfile::tempdir().unwrap();
        assert!(matches!(open(&root.path().join("missing.onnx")), Err(error) if error.code == "vision_unavailable"));
        let graph = root.path().join("test.onnx");
        std::fs::write(&graph, b"native code must not open this graph").unwrap();
        let missing_runtime = root.path().join("missing-runtime");
        assert!(matches!(open_with_runtime(&graph, Some(&missing_runtime)), Err(error) if error.code == "vision_unavailable"));
        let input = TensorInput { name: "pixels", shape: vec![1, 3, 2, 2], values: vec![0.0; 11] };
        assert_eq!(validate_inputs(&[input]).unwrap_err().code, "vision_failed");
        assert_eq!(element_count(&[usize::MAX, 2]), None);
    }
}
