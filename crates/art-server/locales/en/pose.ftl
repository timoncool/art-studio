pose-preset-standing = Standing
pose-preset-t-pose = T-pose
pose-preset-walking = Walking
pose-preset-seated = Seated
pose-invalid = The pose data is invalid. Check the joint values, the canvas size (1–2048 pixels per side), and the JSON size (at most 1 MiB). The scene must contain 1–4 people.
pose-unsupported = This pose cannot be converted. Use OpenPose 1.3 COCO-18 with 2D body and hand points only, or a VRM 1.0 humanoid rig with translation, rotation, and uniform scale. VRM export requires one person with a pelvis, head, and complete limbs.
    OpenPose export requires at least one visible COCO-18 body joint per person.
pose-missing = This pose preset does not exist. Choose an ID from the preset list.
pose-render-failed = The pose preview could not be rendered. Try rendering it again.
pose-busy = Another pose preview is rendering. Try again shortly.
pose-keypoint-scale-unsupported = Set keypoint_scale to 0, 1, or 2 for OpenPose pixels, 3 for coordinates from 0 to 1, or 4 for coordinates from −1 to 1. Omit it for VRM.
pose-finger-chain-unsupported = VRM export requires contiguous finger joints from the wrist. Add the missing joints or remove any visible joints beyond a gap.
