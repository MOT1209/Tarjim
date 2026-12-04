// tests/piperTts.test.js — local Piper voice: provider order, fallback chain, verified install
// No internet: the model archive is a tiny fixture served from a local server.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { once } = require('node:events');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tarjim-piper-'));
const modelsDir = path.join(tmp, 'models');
process.env.PIPER_MODEL_DIR = modelsDir;

const config = require('../server/config');
const tts = require('../server/tts');
const piper = require('../server/providers/tts/piper');
const gtts = require('../server/providers/tts/gtts');

let server;
let archive; // Buffer served for any .tar.bz2 request
let hasTarBz2 = true;

before(async () => {
  // Fixture: <name>/<onnx> + tokens.txt + espeak-ng-data/, packed as tar.bz2.
  const v = piper.VOICES.ar;
  const src = path.join(tmp, 'src');
  fs.mkdirSync(path.join(src, v.name, 'espeak-ng-data'), { recursive: true });
  fs.writeFileSync(path.join(src, v.name, v.onnx), 'onnx');
  fs.writeFileSync(path.join(src, v.name, 'tokens.txt'), 'a 1\n');
  const out = path.join(tmp, 'fixture.tar.bz2');
  try {
    execFileSync('tar', ['-cjf', out, '-C', src, v.name], { stdio: 'ignore' });
    archive = fs.readFileSync(out);
  } catch {
    hasTarBz2 = false;
  }
  server = http.createServer((req, res) => {
    if (!archive || !req.url.endsWith('.tar.bz2')) { res.statusCode = 404; res.end(); return; }
    res.setHeader('content-length', archive.length);
    res.end(archive);
  });
  server.listen(0);
  await once(server, 'listening');
});

after(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

function withEngine(engine, fn) {
  const orig = config.TTS_ENGINE;
  config.TTS_ENGINE = engine;
  try { return fn(); } finally { config.TTS_ENGINE = orig; }
}

test('piper: مسجَّل ويدعم العربية ولا يدعم لغة بلا نموذج', () => {
  assert.ok(tts.getProvider('piper'));
  assert.equal(piper.supports('ar'), true);
  assert.equal(piper.supports('ar-SA'), true);
  assert.equal(piper.supports('ja'), false);
  for (const v of Object.values(piper.VOICES)) assert.match(v.sha256, /^[a-f0-9]{64}$/);
});

test('PIPER_TTS=false يعطّل المزوّد', () => {
  process.env.PIPER_TTS = 'false';
  try { assert.equal(piper.isAvailable(), false); } finally { delete process.env.PIPER_TTS; }
});

test('providerOrder: النموذج غير منزَّل → gTTS أولًا ثم Piper؛ لغة بلا نموذج → gTTS فقط', (t) => {
  if (!piper.isAvailable()) return t.skip('sherpa-onnx غير مثبت');
  assert.deepEqual(withEngine('edge', () => tts.providerOrder('ar').map((p) => p.id)), ['gtts', 'piper']);
  assert.deepEqual(withEngine('piper', () => tts.providerOrder('ar').map((p) => p.id)), ['piper', 'gtts']);
  assert.deepEqual(tts.providerOrder('ja').map((p) => p.id), ['gtts']);
});

test('textToMp3Buffer: فشل gTTS → يسقط إلى Piper', async (t) => {
  if (!piper.isAvailable()) return t.skip('sherpa-onnx غير مثبت');
  const og = gtts.synthesize;
  const op = piper.synthesize;
  gtts.synthesize = async () => { throw new Error('gTTS fetch failed (ECONNRESET)'); };
  piper.synthesize = async () => Buffer.from('PIPER');
  try {
    assert.equal((await tts.textToMp3Buffer('مرحبا', 'ar')).toString(), 'PIPER');
  } finally {
    gtts.synthesize = og;
    piper.synthesize = op;
  }
});

test('textToMp3Buffer: فشل الكل → tts-failed مع سبب كل مزوّد', async (t) => {
  if (!piper.isAvailable()) return t.skip('sherpa-onnx غير مثبت');
  const og = gtts.synthesize;
  const op = piper.synthesize;
  gtts.synthesize = async () => { throw new Error('gTTS HTTP 429'); };
  piper.synthesize = async () => { throw new Error('piper: model not installed'); };
  try {
    await assert.rejects(tts.textToMp3Buffer('مرحبا', 'ar'), (e) => e.code === 'tts-failed'
      && /gtts: gTTS HTTP 429/.test(e.message) && /piper: piper: model not installed/.test(e.message));
  } finally {
    gtts.synthesize = og;
    piper.synthesize = op;
  }
});

test('installVoice: معطّل داخل node --test بلا موافقة صريحة (لا إنترنت)', async () => {
  await assert.rejects(piper.installVoice('ar', { log: () => {} }), /TOOLS_AUTO_INSTALL=false/);
});

test('installVoice: checksum خاطئ ⇒ يرفض ولا يبقى شيء', async (t) => {
  if (!hasTarBz2) return t.skip('tar بلا bzip2');
  // RELEASE_BASE is read at require time — reload the module against the local server.
  const fresh = loadFresh();
  process.env.TOOLS_AUTO_INSTALL = 'true';
  try {
    await assert.rejects(fresh.installVoice('ar', { log: () => {} }), /checksum mismatch/);
    assert.equal(fresh.isInstalled('ar'), false);
    assert.deepEqual(fs.existsSync(modelsDir) ? fs.readdirSync(modelsDir) : [], []);
  } finally {
    delete process.env.TOOLS_AUTO_INSTALL;
  }
});

test('installVoice: تنزيل + تحقق + فك ⇒ النموذج جاهز ويتقدّم Piper في الترتيب', async (t) => {
  if (!hasTarBz2) return t.skip('tar بلا bzip2');
  if (!piper.isAvailable()) return t.skip('sherpa-onnx غير مثبت');
  const fresh = loadFresh();
  const v = fresh.VOICES.ar;
  const orig = v.sha256;
  v.sha256 = crypto.createHash('sha256').update(archive).digest('hex');
  process.env.TOOLS_AUTO_INSTALL = 'true';
  try {
    const dir = await fresh.installVoice('ar', { log: () => {} });
    assert.equal(dir, path.join(modelsDir, v.name));
    assert.equal(fresh.isInstalled('ar'), true);
    assert.deepEqual(fs.readdirSync(modelsDir), [v.name], 'بقي أرشيف أو مجلد فكّ مؤقت');
    // The registered instance reads the same directory → now ready → first.
    assert.equal(piper.isReady('ar'), true);
    assert.deepEqual(withEngine('edge', () => tts.providerOrder('ar').map((p) => p.id)), ['piper', 'gtts']);
    assert.deepEqual(withEngine('gtts', () => tts.providerOrder('ar').map((p) => p.id)), ['gtts', 'piper']);
  } finally {
    v.sha256 = orig;
    delete process.env.TOOLS_AUTO_INSTALL;
    fs.rmSync(modelsDir, { recursive: true, force: true });
  }
});

function loadFresh() {
  process.env.PIPER_RELEASE_BASE = `http://127.0.0.1:${server.address().port}/dl`;
  const id = require.resolve('../server/providers/tts/piper');
  const saved = require.cache[id];
  delete require.cache[id];
  try { return require(id); } finally { require.cache[id] = saved; delete process.env.PIPER_RELEASE_BASE; }
}
