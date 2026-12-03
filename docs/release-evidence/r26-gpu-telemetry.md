# R26 — GPU telemetry and process memory contract

## Inputs

- Frozen R26 excerpt b2a911b4783f2f15 covers L32, L34, L12 and L23. L32's monitor is stage 1, run peak is stage 2, and picture details are stage 3.
- The review traces [hardware sampling](../../crates/art-server/src/engines/hw.rs), [GET /hw/snapshot](../../crates/art-server/src/app/studio_settings.rs), [PeakWatch](../../crates/art-server/src/engines/host.rs), [failure advice](../../crates/art-server/src/engines/advice.rs), the [monitor](../../frontend/src/components/ResourceMonitor.tsx), and [run-peak rendering](../../frontend/src/lib/runPeak.ts). The engine memory brief and [placement contract](r26-engine-memory-placement.md) cover budgets and ownership.
- Values below are proposed stub inputs. No driver counters or GPU workloads were sampled for this review.

## Scenario

Inject each scenario at the hardware sampling boundary. Exercise GET /hw/snapshot while a deterministic engine completes a run. Compare GET /timings and the journal entry with the samples accumulated by that run's PeakWatch. All example values are MiB. Convert to bytes before aggregation.

| Stub provider input | Current source path | Expected behavior after provider work |
| --- | --- | --- |
| Discrete NVIDIA PCI 0000:01:00.0, matched Windows LUID. Device dedicated 6144 of 12288, shared 640. Studio dedicated 4608, shared 320. Also simulate unavailable NVML per-PID readings. | NVML maps the CUDA device from PCI and reports its used, free and total memory. Under WDDM, NVML may lack per-PID usage. No separate shared memory value is returned. | Show both adapter segment readings. Use adapter-matched OS per-PID counters where available. With no process source, show unknown. A peak derived from an adapter baseline remains an estimate. |
| AMD Vulkan PCI 0000:03:00.0, 8192 discrete capacity. Windows stub dedicated used 3584, shared 256. Linux variant exposes only DRM device-wide dedicated total and used. | Registry or DRM sysfs may supply identity and capacity for setup/budget. The monitor has no live usage from those paths. Capacity alone produces no measured peak. | Use the applicable OS counters. Show the Linux dedicated device reading with shared and per-process readings unknown. Keep reporting the engine's actual adapter when a second card has more capacity. |
| Intel iGPU PCI 0000:00:02.0. OS dedicated 96 of 128 reserved, shared 1408, Studio shared 768. | Setup can infer low own memory from capacity. Host RAM may be known. Neither supplies GPU shared usage. | Show OS segments separately. Keep the system RAM reserve independent of the meter, and avoid counting shared GPU use twice in system memory. |
| Missing driver, unmatched device, or capacity only. Host RAM sample may be available. Separate case for failed HTTP transport. | The legacy snapshot has an empty GPU name and default numeric values when probing fails. The monitor can show RAM only, unknown, or disconnected. No live card sample means no measured peak. | Keep known capacity and identity and return null for unavailable usage. Display host RAM independently. Clear failed readings and display fresh matching readings after reconnection. |

## Result

### Identity, providers and scopes

Inventory physical adapters by PCI domain, bus, device and function where available. Use an adapter LUID within the current Windows boot. Join OS, CUDA and Vulkan samples only through an explicit device mapping. Preserve node identifiers where accounting distinguishes multiple nodes. Adapter names, Vulkan ordinals, NVML indexes and Task Manager labels are display metadata. With conflicting identities, retain inventory entries separately and leave selected-engine attribution unknown.

Validate a Windows WDDM provider against the Task Manager dedicated and shared segment views. Use adapter-scoped counters for device totals and adapter/PID-scoped counters for process rows. NVML can report adapter-wide dedicated memory for a matched NVIDIA device. Fall back to OS process segment readings when NVML process memory is unavailable. Validate Linux DRM device counters for AMD and other supported drivers. Consider process-scoped DRM values only when the driver supplies documented adapter/client accounting and the provider can deduplicate clients. Vulkan heap budgets, registry capacity, and sysfs totals belong to planning rather than used-memory readings.

Dedicated usage is bytes charged to the adapter's dedicated segment. Shared usage is system memory charged to that adapter's GPU shared segment. Publish the source and scope with each value. Shared allocations can be visible to multiple processes, so process rows cannot reconstruct adapter totals. Keep GPU shared and system RAM readings independent to preserve the arbiter's separate reserve.

### Sampling, wire fields and window

The monitor polls once a second with one in-flight sample. PeakWatch reads every 250 ms during ordinary runs and 100 ms in calibration, with extra phase readings. The current peak prefers the maximum process sample if one exists. Otherwise it estimates this run's peak from the maximum adapter usage above the captured baseline, with peak_source distinguishing process and card. Concurrent allocations affect the adapter estimate. The UI run meter takes the highest peak of finished pictures and reads three more times after the engine reports idle.

For the new provider, carry adapter identity, timestamp, source, scope, dedicatedUsedBytes, dedicatedTotalBytes, sharedUsedBytes and sharedLimitBytes. A process row carries the adapter identity, PID, display name and nullable dedicated/shared used bytes. An unavailable process list is null. For example, a stub adapter row uses source wddm, scope adapter, dedicatedUsedBytes 6442450944 and sharedUsedBytes 671088640. Its process row for PID 1234 uses dedicatedUsedBytes 4831838208 and sharedUsedBytes 335544320. Display the basename or established process display name. Use null when inaccessible. Keep process rows transient and local to diagnostics without paths, command lines or usernames.

Track separate maxima by adapter, segment and source along with sample coverage. Do not combine maxima taken at different instants into one usage value. Preserve existing DTO and journal fields during additive migration, and keep historical peak_vram_bytes in its original scope. Unknown, stale, unmatched and denied counters render with the localized unavailable state. A measured zero stays zero. Percentages require a valid numerator and a known positive limit. Distinguish working-service unknown readings from disconnection.

### Sysmem advice

The existing slow-run rule uses NVIDIA, measured time over twice the positive planned time and dedicated free memory at or below 256 MiB. The independent NVIDIA stall route can show the hint with no peak. Treat these as possible causes. For a telemetry-supported hint, require dedicated pressure plus rising Studio process shared GPU bytes on the same adapter during the slow or stalled window. Adapter-wide shared growth alone cannot establish attribution. Keep the possible-cause label with missing or unmatched readings. Do not change driver settings automatically. Other providers and host RAM failures keep their own advice paths.

## Open checks

1. Native owns provider choice and counter parity. Record OS, driver, complete adapter mapping, and engine selection for discrete NVIDIA WDDM, AMD Vulkan, and Intel integrated configurations. Include hybrid orderings and a missing driver/provider. Compare the same adapter, PID, segment, units and time window in Task Manager under idle and sustained load. Freeze tolerances for displayed rounding and sampling cadence before capture.
2. Replay stubs for measured zero, one missing segment, unavailable process metrics, repeated process/client rows, PID reuse, inaccessible names, mismatched identity and reconnection. Verify missing GPU measurements stay unknown in both the window and the run journal. Exercise calibration phase coverage separately.
3. Evaluate the Sysmem hint with matched process shared growth and unrelated GPU activity. Record the unavailable counter columns explicitly before enabling each new presentation.

| PCI/LUID and backend | Capture window | Task Manager device dedicated/shared | Studio device dedicated/shared | Task Manager PID and dedicated/shared | Studio PID and dedicated/shared | Peak scope/source | Difference or unknown reason |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Per adapter | Idle | Pending | Pending | Pending | Pending | Pending | Pending |
| Per adapter | Sustained load | Pending | Pending | Pending | Pending | Pending | Pending |
| Per adapter | Driver/counter unavailable | Pending | Pending | Pending | Pending | Pending | Pending |
