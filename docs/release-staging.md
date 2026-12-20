# Stage an Art Studio release candidate

Use one fresh local staging directory for the candidate. Record the version, source commit and actual output paths for each platform. The [README](../README.md) documents Windows 10/11 x64 as the build-from-source platform and lists Linux and macOS builds as work in progress. The checked-in staging and verifier tests use synthetic files, including a combined cross-platform fixture. Native builds, installs, updates and signer verification need evidence from the actual candidate.

## 1. Collect each platform’s build outputs

- [ ] **Windows x64.** Run [`scripts/build-release.ps1`](../scripts/build-release.ps1) with PowerShell from the candidate checkout. Supply `-ModelsSource` if the checkout lacks the bundled runtime and `-ReleaseNotes` for the updater. `-DryRun` checks inputs and prints the plan. `-StopAfterStaging` stops before the Tauri build. The full build writes to `release/<version>/`. Copy the NSIS `*_<version>_x64-setup.exe` with its builder-produced dotted basename, the matching `.exe.sig`, `Art-Studio-<version>-portable-windows-x64.zip` and `latest.json` directly into the candidate staging directory. Keep the original Windows output separately. The optional Windows-only `SHA256SUMS.txt` can also be copied if it is the unmodified file from this build.
- [ ] **Linux x86-64.** Run `bash scripts/build-release-linux.sh --stage "/absolute/path/to/candidate staging"` on Linux x86-64.
- [ ] **macOS Apple Silicon.** Run `bash scripts/build-release-macos.sh --stage "/absolute/path/to/candidate staging"` on Apple Silicon. The builder targets `aarch64-apple-darwin` and signs the DMG ad hoc.

Create the destination directory before running the builder. With `--stage`, each builder assigns Tauri a fresh Cargo target directory and hands that run's versioned packages directly to the staging helper. Record the printed target directory with the source commit and version. The builder keeps that directory available for inspection. Run without arguments to build into the usual target directory and print the paths as before.

The Unix builders use the host Rust stable toolchain through `RUSTUP_TOOLCHAIN` unless a
toolchain is supplied explicitly. Install it for the build host first. Both the workspace
tests and the Tauri build require their checked-in Cargo lockfiles.

## 2. Stage the Unix artifacts and select the release contents

- [ ] If the Unix packages came from separate build exports, invoke [`stage-unix-release-assets.mjs`](../scripts/stage-unix-release-assets.mjs) with the recorded paths and version. Use an existing staging directory on a filesystem that supports hard links. These commands use example paths and a fixture version.

  ```sh
  node scripts/stage-unix-release-assets.mjs --staging "./candidate staging" --version 1.2.3-rc.1+build --deb "./build outputs/Linux xxx.deb" --appimage "./build outputs/Linux xxx.AppImage"
  node scripts/stage-unix-release-assets.mjs --staging "./candidate staging" --version 1.2.3-rc.1+build --dmg "./build outputs/macOS xxx.dmg"
  ```

  The script copies the inputs as `Art-Studio-<version>-linux-amd64-experimental.deb`, `Art-Studio-<version>-linux-x86_64-experimental.AppImage`, and `Art-Studio_<version>_aarch64.dmg`. Stage one file per format. Keep any other copy of the same build outside the directory.

For **Art Studio 1.0.0**, training, plug-ins and animation are previews of future sections.
They are not installable components of this release. Stage exactly the four Windows files, both
Linux packages and the DMG. The only other file allowed is `SHA256SUMS.txt`. The SDCPP engines
are distributed separately through the signed catalogue.

For a release **with trainer and Animation archives**, place them directly in staging. Create a JSON object with the following nine keys. Each value is the exact basename of its corresponding `.zip` or `.tar.gz` archive. Use a different file for every key.

  | Component | Inventory keys |
  | --- | --- |
  | CPU trainer | `art-trainer-cpu/windows-x86_64`, `art-trainer-cpu/linux-x86_64`, `art-trainer-cpu/macos-aarch64` |
  | CUDA trainer | `art-trainer-cuda/windows-x86_64`, `art-trainer-cuda/linux-x86_64` |
  | MLX trainer | `art-trainer-mlx/macos-aarch64` |
  | Animation plugin | `art-plugin-animation/windows-x86_64`, `art-plugin-animation/linux-x86_64`, `art-plugin-animation/macos-aarch64` |

## 3. Verify the contents and record native evidence

For the desktop release, run both checks on the same directory:

```sh
node scripts/verify-release-assets.mjs --write-checksums --staging "./candidate staging" --version 1.0.0 --studio-only
node scripts/verify-release-assets.mjs --check --staging "./candidate staging" --version 1.0.0 --studio-only
```

For releases with the nine separate archives:

- [ ] Run [`verify-release-assets.mjs`](../scripts/verify-release-assets.mjs) first to write the checksum file and then in read-only mode. Pass the same inventory and version to both commands. The examples use the fixture version.

  ```sh
  node scripts/verify-release-assets.mjs --write-checksums --staging "./candidate staging" --version 1.2.3-rc.1+build --component-inventory "./candidate staging/components.json"
  node scripts/verify-release-assets.mjs --check --staging "./candidate staging" --version 1.2.3-rc.1+build --component-inventory "./candidate staging/components.json"
  ```

  `SHA256SUMS.txt` covers the selected packages, `latest.json` and the NSIS sidecar. The inventory and unrelated files are outside the checksum list when the inventory is kept as `components.json`. `--write-checksums` can expand the Windows-only file after verifying its two original entries. The verifier checks that the Windows updater entries identify the staged installer and contain the same signature text as the sidecar.

- [ ] Verify the Windows updater signature against the exact staged installer bytes and the Tauri public key in [`desktop/src-tauri/tauri.conf.json`](../desktop/src-tauri/tauri.conf.json). Keep the private signing key and password out of staging and the repository. Record independent platform-signing evidence where required. Record the macOS build’s ad hoc signing status as such.
- [ ] Record install and launch results for the actual platform packages and the Windows updater result for the actual installer. Track any pending platform separately.
- [ ] On a staging conflict, confirm the existing files still have their previous contents. The Unix staging helper rolls back only files created by the failed invocation. If the checksum write is refused, retain the previous checksum file and diagnose the input mismatch. Use a fresh staging directory for rebuilt artifacts, then repeat both verifier commands and the signer check on the corrected candidate.
