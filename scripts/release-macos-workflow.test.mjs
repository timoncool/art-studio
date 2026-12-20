import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const workflow = (await readFile(new URL('../.github/workflows/release-macos.yml', import.meta.url), 'utf8'))
  .replaceAll('\r\n', '\n');

test('the macOS release workflow accepts manual candidates and release tags on Apple Silicon', () => {
  assert.match(workflow, /^on:\n  workflow_dispatch:\n  push:\n    tags:\n      - 'v\*'$/m);
  assert.deepEqual(Array.from(workflow.matchAll(/^\s*runs-on: (.+)$/gm), (match) => match[1]), ['macos-15']);
  assert.match(workflow, /^          test "\$\(uname -m\)" = arm64$/m);
  assert.match(workflow, /^          targets: aarch64-apple-darwin$/m);
  assert.match(workflow, /test "\$GITHUB_REF_NAME" = "v\$version"/);
});

test('the workflow builds, checksums, and uploads an Art Studio DMG artifact with read-only permissions', () => {
  assert.match(workflow, /^permissions:\n  contents: read\n/m);
  assert.match(workflow, /^          bash scripts\/build-release-macos\.sh --stage "\$RUNNER_TEMP\/art-studio-macos"$/m);
  assert.match(workflow, /if \[\[ "\$\{#dmgs\[@\]\}" -ne 1 \]\]/);
  assert.match(workflow, /test -s "\$\{dmgs\[0\]\}"/);
  assert.match(workflow, /hdiutil verify "\$\{dmgs\[0\]\}"/);
  assert.match(workflow, /shasum -a 256 -b "\$\{dmgs\[0\]\}" > SHA256SUMS\.txt/);
  const upload = workflow.slice(workflow.indexOf('- uses: actions/upload-artifact@'));
  assert.match(upload, /^- uses: actions\/upload-artifact@v4$/m);
  assert.match(upload, /path: \|\n\s+\$\{\{ runner\.temp \}\}\/art-studio-macos\/Art-Studio_\*_aarch64\.dmg\n\s+\$\{\{ runner\.temp \}\}\/art-studio-macos\/SHA256SUMS\.txt/);
  assert.doesNotMatch(workflow, /gh\s+release|git\s+(?:tag|push)|(?:release|publish)[\w/-]*@|:\s+write\b/i);
  assert.match(workflow, /hdiutil attach -readonly -nobrowse/);
  assert.match(workflow, /codesign --verify --deep --strict/);
  assert.match(workflow, /node scripts\/check-installed-window\.mjs/);
  assert.match(workflow, /hdiutil detach "\$mount"/);
});
