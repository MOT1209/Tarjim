// tests/toolInstaller.test.js — on-demand yt-dlp install: download + SHA-256 verify
// Serves fixtures from a local HTTP server; nothing is fetched from the internet
// and nothing downloaded is executed.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { once } = require('node:events');

const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tarjim-tools-'));
process.env.TOOLS_BIN_DIR = binDir;

const BODY = Buffer.from('#!/bin/sh\necho fake-yt-dlp\n');
let sumsBody = '';
let server;

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url.endsWith('/SHA2-256SUMS')) { res.end(sumsBody); return; }
    res.end(BODY);
  });
  server.listen(0);
  await once(server, 'listening');
  process.env.YTDLP_RELEASE_BASE = `http://127.0.0.1:${server.address().port}/dl`;
});

after(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(binDir, { recursive: true, force: true });
});

beforeEach(() => {
  for (const f of fs.readdirSync(binDir)) fs.rmSync(path.join(binDir, f), { force: true });
});

function load() {
  delete require.cache[require.resolve('../server/toolInstaller')];
  return require('../server/toolInstaller');
}

test('checksumFor يقرأ ملف SHA2-256SUMS (مع * وبدونها)', () => {
  const t = load();
  const sums = 'aa'.repeat(32) + '  yt-dlp\n' + 'bb'.repeat(32) + ' *yt-dlp.exe\r\n';
  assert.equal(t.checksumFor(sums, 'yt-dlp'), 'aa'.repeat(32));
  assert.equal(t.checksumFor(sums, 'yt-dlp.exe'), 'bb'.repeat(32));
  assert.equal(t.checksumFor(sums, 'missing'), null);
});

test('اختيار الأصل حسب المنصة', () => {
  const t = load();
  assert.equal(t.ytDlpAsset('win32', 'x64'), 'yt-dlp.exe');
  assert.equal(t.ytDlpAsset('win32', 'arm64'), 'yt-dlp_arm64.exe');
  assert.equal(t.ytDlpAsset('linux', 'x64'), 'yt-dlp_linux');
  assert.equal(t.ytDlpAsset('darwin', 'arm64'), 'yt-dlp_macos');
  assert.equal(t.ffmpegAsset('win32', 'x64'), 'ffmpeg-master-latest-win64-gpl.zip');
  assert.equal(t.ffmpegAsset('linux', 'x64'), null, 'لينكس: مدير الحزم لا تنزيل');
});

test('installYtDlp: تنزيل + تحقق checksum ⇒ الملف في cache/bin', async (t) => {
  const asset = load().ytDlpAsset();
  if (!asset) return t.skip('منصة بلا إصدار رسمي');
  sumsBody = `${crypto.createHash('sha256').update(BODY).digest('hex')}  ${asset}\n`;
  const inst = load();
  const p = await inst.installYtDlp({ log: () => {} });
  assert.equal(p, inst.localPath('yt-dlp'));
  assert.deepEqual(fs.readFileSync(p), BODY);
  assert.ok(inst.hasLocal('yt-dlp'));
  assert.ok(!fs.existsSync(p + '.part'), 'ملف .part مؤقت بقي');
});

test('installYtDlp: checksum خاطئ ⇒ ytdlp-missing ولا يبقى أي ملف', async (t) => {
  const asset = load().ytDlpAsset();
  if (!asset) return t.skip('منصة بلا إصدار رسمي');
  sumsBody = `${'0'.repeat(64)}  ${asset}\n`;
  const inst = load();
  await assert.rejects(inst.installYtDlp({ log: () => {} }), (e) => e.code === 'ytdlp-missing' && /checksum/.test(e.message));
  assert.equal(inst.hasLocal('yt-dlp'), false);
  assert.deepEqual(fs.readdirSync(binDir), []);
});

test('installYtDlp: الأصل غير مدرج في ملف checksums ⇒ يرفض', async (t) => {
  if (!load().ytDlpAsset()) return t.skip('منصة بلا إصدار رسمي');
  sumsBody = `${'a'.repeat(64)}  something-else\n`;
  await assert.rejects(load().installYtDlp({ log: () => {} }), (e) => e.code === 'ytdlp-missing');
});

test('TOOLS_AUTO_INSTALL: false يعطّل، ومُعطّل افتراضيًا داخل node --test', () => {
  process.env.TOOLS_AUTO_INSTALL = 'false';
  try { assert.equal(load().autoInstallEnabled(), false); } finally { delete process.env.TOOLS_AUTO_INSTALL; }
  // under node --test it is off by default; an explicit opt-in turns it on
  assert.equal(load().autoInstallEnabled(), false);
  process.env.TOOLS_AUTO_INSTALL = 'true';
  try { assert.equal(load().autoInstallEnabled(), true); } finally { delete process.env.TOOLS_AUTO_INSTALL; }
});

test('ffmpegBin/ffprobeBin: متغير البيئة يتقدّم، ثم cache/bin، ثم PATH', () => {
  const inst = load();
  assert.equal(inst.ffmpegBin(), 'ffmpeg');
  process.env.FFMPEG_PATH = '/opt/x/ffmpeg';
  try { assert.equal(inst.ffmpegBin(), '/opt/x/ffmpeg'); } finally { delete process.env.FFMPEG_PATH; }
  fs.writeFileSync(inst.localPath('ffprobe'), 'x');
  assert.equal(inst.ffprobeBin(), inst.localPath('ffprobe'));
});
