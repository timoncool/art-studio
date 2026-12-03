# Signed manual application updates

## Inputs

L39 requires update offers and signature verification. The installed Studio pins its updater public key in `desktop/src-tauri/tauri.conf.json` at `plugins.updater.pubkey`. `scripts/build-release.ps1` currently emits `latest.json` with `version`, `notes`, `pub_date`, and two Windows NSIS aliases in `platforms`. Each alias contains the same installer URL and detached signature text.

`desktop/src-tauri/src/lib.rs` derives the in-place flag from NSIS bundle type and the portable marker. `check_once` obtains the updater offer. `install_found` checks offline mode and the stored offer, then verifies and installs through Tauri for NSIS or opens a release page for other profiles. `scripts/verify-release-assets.mjs` checks the staged signature text against both Windows entries and hashes the release assets. The checksum list and portable ZIP metadata checks provide staging integrity.

## Scenario

The following labels and states are proposed for the manual path. Each label maps to a localized message through the existing program update notice.

| Running profile | Matching signed package | Package changed or signed with another key | No signed record for this profile |
| --- | --- | --- | --- |
| Windows portable x64 | Offer “Download verified update”. On download and verification, show “Open download folder” for the portable ZIP. Keep the current copy running. | Show “Update signature could not be verified” and “Check again”. Discard candidate bytes before revealing a local path. | Show “No signed update for this installation”. Offer “Release information” as a separate information link. |
| Linux packaged | Use the same states and reveal the matching Debian package or AppImage only for the detected profile and architecture. Installation remains a separate manual action. | Show the verification error and recheck action; keep the installed files. | Show the missing-record state for the detected format and architecture. Unknown packaging also uses this state until the user obtains a supported build. |
| macOS packaged | Use the same states for the matching architecture's DMG and reveal it after verification. Opening and installing it remain manual actions subject to macOS checks. | Show the verification error and recheck action with no disk-image handoff. | Show the missing-record state and the release information link. |

Offline mode keeps the existing refusal and Network settings action. A successful manual download leaves the version and “What's new” state unchanged until the new copy starts.

## Result

Keep the NSIS feed and installer path compatible. Add a versioned manual release manifest available from the same release distribution with a detached signature over its exact bytes. Verify that signature with the pinned public key before trusting parsed entries. Bind each record to release version, packaging format, OS, architecture, exact asset filename and release URL, byte length, SHA-256, and a detached signature for the package bytes. Select only the record for the running profile and accept only a newer version. Keep the release information action available while clearly identifying the signed-artifact state.

The native shell fetches the signed manifest and candidate under the same network policy used for NSIS, with bounded metadata reads and package download capped by the signed length. It checks the target and release URL, then validates the length, digest and pinned-key signature on the staged file before making it available to the user. Keep partial downloads private, commit only verified staged files, and preserve the current installation on every manual outcome. Attach the manifest identity to the active offer so a fresh check cannot redirect an older pending download. OS-native notarization or package-manager trust still applies to installation where the platform requires it.

Release packaging owns manifest assembly and signatures. The desktop updater owns profile detection, signature validation and local file handoff. `crates/art-server/src/app/updates_api.rs` owns the typed state sent to the window. `frontend/src/components/shell/ShellNotices.tsx` owns the status text and actions. The release maintainer supplies the matching private signing capability to the release job. Current stage metadata supplies no signed manual manifest or per-artifact signatures for the portable ZIP, Debian package, AppImage or DMG. Platform packaging owners supply any separate OS signing or notarization evidence.

## Open checks

- Native fixture tests use an ephemeral key and inert payload for every shipped profile. A matching record verifies and exposes just the staged file; a changed byte or wrong key refuses it; a missing record offers release information only.
- Cover tampered manifest bytes, mismatched package type or architecture, stale offers, and interrupted downloads. Assert no installer or open callback runs before verification.
- Mount update notices for downloading, verified, signature failed, unavailable and offline states with the native hook mocked.
- Release-staging checks confirm signed inventory coverage before a manual artifact is advertised. Candidate desktop acceptance remains separate.
