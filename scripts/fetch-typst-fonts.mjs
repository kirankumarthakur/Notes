#!/usr/bin/env node
/**
 * Downloads the fonts Typst needs into apps/web/public/typst-fonts.
 *
 * The Typst compiler ships without fonts. Its upstream default is to fetch them from a CDN at
 * run time; Inkleaf serves them itself so Typst works offline and no third party sees a request.
 * The files are pinned by SHA-256 and are not committed (about 7 MB); this runs on `npm install`
 * and is a no-op once the files are present and intact.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE_BASE_URL = 'https://raw.githubusercontent.com/typst/typst-assets/v0.13.1/files/fonts/';
const TARGET_DIRECTORY = join(
  dirname(fileURLToPath(import.meta.url)),
  '../apps/web/public/typst-fonts',
);

/** [file name, sha256]. Keep in sync with TYPST_FONT_FILES in packages/markdown. */
const FONTS = [
  ['DejaVuSansMono-Bold.ttf', 'bce60f1b4421acd9ea51ba6623d7024ecbe6817a953e3654df62a5e6bdf8f769'],
  ['DejaVuSansMono.ttf', 'b4a6c3e4faab8773f4ff761d56451646409f29abedd68f05d38c2df667d3c582'],
  ['LibertinusSerif-Bold.otf', '0264914210ed51b3231ebc92ce529e9f2e166ba9eebf0cd4a579558690a27b64'],
  [
    'LibertinusSerif-BoldItalic.otf',
    '47a665259f09f554f5d133d7718cdad43ff462c6a6b2328f38023465e62d57ce',
  ],
  [
    'LibertinusSerif-Italic.otf',
    '9a393d63d6e05f620d3dc0190dfd35a8ede58c0808cf0fc9de7fcb9c723e4c24',
  ],
  [
    'LibertinusSerif-Regular.otf',
    'fcf06307a77367394fcb0ccb241e59eea70dba3d732be309647611224679c733',
  ],
  ['NewCM10-Bold.otf', '947931c42ca3a87c369b81d6de98533e0d5e4b2d713950781664644fb7d59724'],
  ['NewCM10-Italic.otf', '70c9c811bb0e4bcb36d1f18e364cd770cc5b781f36f127506e2bd46be19376d1'],
  ['NewCM10-Regular.otf', '2f751e3082cee78652f6f07f1614e653d2b395b33a0834b324990e354e31d077'],
  ['NewCMMath-Bold.otf', '8956f7ef6c212ea647fe689abb66a3f3359126abcbb673fb58f3ecf033c7d1a7'],
  ['NewCMMath-Book.otf', 'b2e655d5cae5ab9569fa6f5d94e929156fe70bd3548d916b4b23d1a1c1a55693'],
  ['NewCMMath-Regular.otf', 'bfd2f9b22caacd41b8b29cfe3f6d72f976f221a65362e07eda35cbae863721b7'],
];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function isPresent(path, expectedDigest) {
  try {
    return sha256(await readFile(path)) === expectedDigest;
  } catch {
    return false;
  }
}

async function fetchFont(fileName, expectedDigest) {
  const targetPath = join(TARGET_DIRECTORY, fileName);
  if (await isPresent(targetPath, expectedDigest)) {
    return 'present';
  }
  const response = await fetch(SOURCE_BASE_URL + fileName);
  if (!response.ok) {
    throw new Error(`${fileName}: HTTP ${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const actualDigest = sha256(bytes);
  if (actualDigest !== expectedDigest) {
    throw new Error(`${fileName}: checksum mismatch (got ${actualDigest})`);
  }
  await writeFile(targetPath, bytes);
  return 'downloaded';
}

await mkdir(TARGET_DIRECTORY, { recursive: true });
let failureCount = 0;
for (const [fileName, expectedDigest] of FONTS) {
  try {
    const outcome = await fetchFont(fileName, expectedDigest);
    if (outcome === 'downloaded') {
      console.warn(`typst-fonts: downloaded ${fileName}`);
    }
  } catch (error) {
    failureCount += 1;
    console.warn(`typst-fonts: could not fetch ${error.message}`);
  }
}
if (failureCount > 0) {
  // Never fail an install over this: Typst rendering degrades, everything else works.
  console.warn(
    `typst-fonts: ${failureCount} font(s) missing. Typst output will be unavailable until ` +
      '`npm run fetch:typst-fonts` succeeds.',
  );
}
