// server/toolInstaller.js — on-demand install of yt-dlp and (Windows) ffmpeg
//
// Why: yt-dlp normally arrives through the optional `youtube-dl-exec` package,
// whose postinstall downloads the binary. On Windows that step often fails or is
// skipped silently (optional dep, antivirus, --ignore-scripts), and ffmpeg is not
// installed at all on a typical Windows PC — so the dubbing studio failed with
// "أداة تنزيل الفيديو غير مثبّتة". Docker/Linux installs both via the image.
//
// What: when a binary is missing we download the OFFICIAL release asset into
// cache/bin/, verify its SHA-256 against the checksum file published in the same
// release, and only then make it available. Single-flight per tool.
// Opt out with TOOLS_AUTO_INSTALL=false.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { pipeline } = require('stream/promises');
const { Readable, Transform } = require('stream');

const BIN_DIR = process.env.TOOLS_BIN_DIR || path.join(__dirname, '..', 'cache', 'bin');
const IS_WIN = process.platform === 'win32';

// Overridable only so tests can serve fixtures from a local server.
const YTDLP_BASE = process.env.YTDLP_RELEASE_BASE || 'https://github.com/yt-dlp/yt-dlp/releases/latest/download';
const FFMPEG_BASE = process.env.FFMPEG_RELEASE_BASE || 'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest';

function autoInstallEnabled() {
  const v = String(process.env.TOOLS_AUTO_INSTALL || '');
  if (/^(0|false|no|off)$/i.test(v)) return false;
  // Never reach the internet from the test runner unless a test opts in.
  if (process.env.NODE_TEST_CONTEXT && !/^(1|true|yes|on)$/i.test(v)) return false;
  return true;
}

function exe(name) { return IS_WIN ? `${name}.exe` : name; }
function localPath(name) { return path.join(BIN_DIR, exe(name)); }
function hasLocal(name) {
  try { return fs.statSync(localPath(name)).size > 0; } catch { return false; }
}

/** Release asset for this platform, or null when there is no official build. */
function ytDlpAsset(platform = process.platform, arch = process.arch) {
  if (platform === 'win32') return arch === 'arm64' ? 'yt-dlp_arm64.exe' : arch === 'ia32' ? 'yt-dlp_x86.exe' : 'yt-dlp.exe';
  if (platform === 'darwin') return 'yt-dlp_macos';
  if (platform === 'linux') return arch === 'arm64' ? 'yt-dlp_linux_aarch64' : arch === 'x64' ? 'yt-dlp_linux' : null;
  return null;
}

/** Windows-only ffmpeg zip (Linux/macOS: use the package manager / Docker image). */
function ffmpegAsset(platform = process.platform, arch = process.arch) {
  if (platform !== 'win32') return null;
  if (arch === 'arm64') return 'ffmpeg-master-latest-winarm64-gpl.zip';
  if (arch === 'ia32') return 'ffmpeg-master-latest-win32-gpl.zip';
  return 'ffmpeg-master-latest-win64-gpl.zip';
}

/** Parses a `sha256  filename` list; returns the hex digest for `asset` or null. */
function checksumFor(sumsText, asset) {
  for (const line of String(sumsText || '').split(/\r?\n/)) {
    const m = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
    if (m && m[2].trim() === asset) return m[1].toLowerCase();
  }
  return null;
}

async function fetchText(url) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

/** Streams url → dest while hashing; throws (and deletes) on checksum mismatch. */
async function downloadVerified(url, dest, expectedSha256, timeoutMs) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
  const hash = crypto.createHash('sha256');
  // Hash inside the pipeline (not via a 'data' listener) so backpressure holds.
  const hasher = new Transform({ transform(chunk, _enc, cb) { hash.update(chunk); cb(null, chunk); } });
  await pipeline(Readable.fromWeb(res.body), hasher, fs.createWriteStream(dest));
  const got = hash.digest('hex');
  if (got !== expectedSha256) {
    fs.rmSync(dest, { force: true });
    throw new Error(`checksum mismatch for ${path.basename(url)}`);
  }
}

function installError(tool, cause) {
  const e = new Error(`تعذّر تثبيت ${tool} تلقائيًا: ${cause && cause.message ? cause.message : cause}`);
  e.code = tool === 'yt-dlp' ? 'ytdlp-missing' : 'ffmpeg-missing';
  e.cause = cause;
  return e;
}

const inflight = new Map();
function once(key, fn) {
  if (!inflight.has(key)) {
    inflight.set(key, fn().finally(() => inflight.delete(key)));
  }
  return inflight.get(key);
}

/** Downloads yt-dlp into cache/bin. Resolves to its path. */
function installYtDlp({ log = console.log } = {}) {
  return once('yt-dlp', async () => {
    if (hasLocal('yt-dlp')) return localPath('yt-dlp');
    const asset = ytDlpAsset();
    if (!asset) throw installError('yt-dlp', new Error(`لا يوجد إصدار رسمي لـ ${process.platform}/${process.arch}`));
    try {
      fs.mkdirSync(BIN_DIR, { recursive: true });
      log(`[tools] تنزيل yt-dlp (${asset}) …`);
      const sha = checksumFor(await fetchText(`${YTDLP_BASE}/SHA2-256SUMS`), asset);
      if (!sha) throw new Error(`no checksum for ${asset}`);
      const tmp = localPath('yt-dlp') + '.part';
      await downloadVerified(`${YTDLP_BASE}/${asset}`, tmp, sha, 5 * 60 * 1000);
      if (!IS_WIN) fs.chmodSync(tmp, 0o755);
      fs.renameSync(tmp, localPath('yt-dlp'));
      log('[tools] ✓ yt-dlp جاهز:', localPath('yt-dlp'));
      return localPath('yt-dlp');
    } catch (e) {
      throw installError('yt-dlp', e);
    }
  });
}

function run(cmd, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err) => (err ? reject(err) : resolve()));
  });
}

/** Extracts ffmpeg.exe + ffprobe.exe from the zip (Windows' built-in tar, JSZip fallback). */
async function extractFfmpeg(zipPath, outDir) {
  const tmpDir = path.join(outDir, 'ffmpeg-extract');
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  try {
    // Windows 10+ ships bsdtar, which reads zip archives.
    await run('tar', ['-xf', zipPath, '-C', tmpDir], 10 * 60 * 1000);
    for (const name of ['ffmpeg', 'ffprobe']) {
      const found = findFile(tmpDir, exe(name));
      if (!found) throw new Error(`${exe(name)} not in archive`);
      fs.copyFileSync(found, localPath(name));
    }
  } catch {
    const JSZip = require('jszip');
    const zip = await JSZip.loadAsync(fs.readFileSync(zipPath));
    for (const name of ['ffmpeg', 'ffprobe']) {
      const entry = zip.file(new RegExp(`/bin/${exe(name).replace('.', '\\.')}$`))[0];
      if (!entry) throw new Error(`${exe(name)} not in archive`);
      fs.writeFileSync(localPath(name), await entry.async('nodebuffer'));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function findFile(dir, name) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const f = findFile(p, name); if (f) return f; }
    else if (e.name.toLowerCase() === name.toLowerCase()) return p;
  }
  return null;
}

/** Downloads ffmpeg + ffprobe into cache/bin (Windows only). */
function installFfmpeg({ log = console.log } = {}) {
  return once('ffmpeg', async () => {
    if (hasLocal('ffmpeg') && hasLocal('ffprobe')) return localPath('ffmpeg');
    const asset = ffmpegAsset();
    if (!asset) {
      throw installError('ffmpeg', new Error('ثبّت ffmpeg من مدير الحزم (apt install ffmpeg / brew install ffmpeg)'));
    }
    const zipPath = path.join(BIN_DIR, asset);
    try {
      fs.mkdirSync(BIN_DIR, { recursive: true });
      log(`[tools] تنزيل ffmpeg (${asset}, ~200MB) …`);
      const sha = checksumFor(await fetchText(`${FFMPEG_BASE}/checksums.sha256`), asset);
      if (!sha) throw new Error(`no checksum for ${asset}`);
      await downloadVerified(`${FFMPEG_BASE}/${asset}`, zipPath, sha, 30 * 60 * 1000);
      await extractFfmpeg(zipPath, BIN_DIR);
      log('[tools] ✓ ffmpeg جاهز:', localPath('ffmpeg'));
      return localPath('ffmpeg');
    } catch (e) {
      throw installError('ffmpeg', e);
    } finally {
      fs.rmSync(zipPath, { force: true });
    }
  });
}

// ===== resolution: env var → cache/bin → PATH =====
function ffmpegBin() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  return hasLocal('ffmpeg') ? localPath('ffmpeg') : 'ffmpeg';
}
function ffprobeBin() {
  if (process.env.FFPROBE_PATH) return process.env.FFPROBE_PATH;
  return hasLocal('ffprobe') ? localPath('ffprobe') : 'ffprobe';
}

/** True when `bin` can be executed (ENOENT → false; any other exit → true). */
function canRun(bin, args = ['-version']) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: 20000, windowsHide: true }, (err) => resolve(!(err && err.code === 'ENOENT')));
  });
}

/** Ensures ffmpeg + ffprobe are runnable, installing them if allowed. */
async function ensureFfmpeg(opts) {
  if (await canRun(ffmpegBin()) && await canRun(ffprobeBin())) return ffmpegBin();
  if (!autoInstallEnabled()) throw installError('ffmpeg', new Error('غير مثبّت و TOOLS_AUTO_INSTALL=false'));
  await installFfmpeg(opts);
  return ffmpegBin();
}

module.exports = {
  BIN_DIR, autoInstallEnabled, localPath, hasLocal,
  ytDlpAsset, ffmpegAsset, checksumFor, downloadVerified,
  installYtDlp, installFfmpeg, ensureFfmpeg,
  ffmpegBin, ffprobeBin, canRun,
};
