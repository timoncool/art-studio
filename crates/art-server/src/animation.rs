mod motion;

#[allow(unused_imports, reason = "the frame renderer is not wired yet")]
pub(crate) use motion::{
    prepare_frame, CameraMode, CameraPose, ColourMode, FrameInputs, MotionError, ReferenceKey,
    ZoomMode,
};
