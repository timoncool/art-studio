pose-preset-standing = 站姿
pose-preset-t-pose = T 字姿势
pose-preset-walking = 行走
pose-preset-seated = 坐姿
pose-invalid = 姿势数据无效。请检查关节数值、画布尺寸（每边 1–2048 像素）和 JSON 大小（不超过 1 MiB）。场景中必须有 1 至 4 人。
pose-unsupported = 无法转换此姿势。请使用仅含身体和手部二维关键点的 OpenPose 1.3 COCO-18，或使用支持平移、旋转和等比缩放的 VRM 1.0 人形骨架。导出 VRM 时只能包含一人，且骨盆、头部和四肢关节必须齐全。
    导出 OpenPose 时，每个人都必须至少有一个可见的 COCO-18 身体关节。
pose-missing = 此姿势预设不存在。请从预设列表中选择一个 ID。
pose-render-failed = 无法渲染姿势预览。请重试。
pose-busy = 正在渲染另一个姿势预览。请稍后重试。
pose-keypoint-scale-unsupported = 对于 OpenPose，像素坐标请将 keypoint_scale 设为 0、1 或 2，0 到 1 的坐标设为 3，−1 到 1 的坐标设为 4。对于 VRM，请省略此参数。
pose-finger-chain-unsupported = 导出 VRM 时，手指关节必须从手腕开始连续排列。请补齐缺失的关节，或移除断点之后的可见关节。
