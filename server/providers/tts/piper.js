// server/providers/tts/piper.js — نطق محلي بنماذج Piper عبر sherpa-onnx (بلا إنترنت ولا مفتاح)
//
// Why: Edge وGoogle خدمتان عبر الإنترنت وقد تُحجبان أو تنقطعان (ECONNRESET/403)،
// فتفشل الدبلجة كلها عند آخر خطوة. Piper يعمل على الجهاز نفسه بمكتبة sherpa-onnx
// المثبّتة أصلًا للتفريغ الصوتي (WASM، لا تحتاج تجميعًا).
//
// النموذج (~67MB لكل لغة) يُنزَّل مرة واحدة من إصدارات sherpa-onnx الرسمية إلى
// models/piper/، ويُتحقّق من بصمة SHA-256 المثبّتة هنا قبل فكّه.
// تعطيل: PIPER_TTS=false. تنزيل مسبق: npm run setup:tools.
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

let sherpa = null;
try {
  sherpa = require('sherpa-onnx');
} catch {
  /* غير مثبّت — isAvailable() سيعيد false */
}

const RELEASE_BASE = process.env.PIPER_RELEASE_BASE
  || 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models';
const MODELS_DIR = process.env.PIPER_MODEL_DIR || path.join(__dirname, '..', '..', '..', 'models', 'piper');

// صوت واحد لكل لغة؛ البصمات محسوبة من ملفات الإصدار نفسها.
const VOICES = {
  ar: { name: 'vits-piper-ar_JO-kareem-medium', onnx: 'ar_JO-kareem-medium.onnx', sha256: '9ebbcea30e0fbd588f7b2cb45ee897d6aeb1bf5791cbc037a7b5a3f641e3dbce' },
  en: { name: 'vits-piper-en_US-lessac-medium', onnx: 'en_US-lessac-medium.onnx', sha256: '9e3febfacf0abf4270172d2958bcec246032b7e88efc2720840cc80c93de334e' },
  fr: { name: 'vits-piper-fr_FR-siwis-medium', onnx: 'fr_FR-siwis-medium.onnx', sha256: '375909aa30842b3a4efa10b1beb1d761af792960ae6873b4d53889f96c66195b' },
  de: { name: 'vits-piper-de_DE-thorsten-medium', onnx: 'de_DE-thorsten-medium.onnx', sha256: '50487d9c95fdf2191f31d2588569381063ba1591dcd4c7d4bdd30f12b2191714' },
  es: { name: 'vits-piper-es_ES-davefx-medium', onnx: 'es_ES-davefx-medium.onnx', sha256: 'a3f6beb54a9cb893279f72978a22f807a4d9fc9c7848157b524d5cc7b7f58b22' },
  tr: { name: 'vits-piper-tr_TR-dfki-medium', onnx: 'tr_TR-dfki-medium.onnx', sha256: 'b63babaefcdd63202c7079aba25b72a2013825ad5895e2aeff03d1ae5a5b3bbf' },
  ru: { name: 'vits-piper-ru_RU-irina-medium', onnx: 'ru_RU-irina-medium.onnx', sha256: '1fc0f54e5e084fe287c07909f2f6e0ba6d857864cf800e3ab80286a4e8233008' },
};

function baseLang(lang) {
  return String(lang || '').toLowerCase().split(/[-_]/)[0];
}
function voiceFor(lang) {
  return VOICES[baseLang(lang)] || null;
}
function modelDir(v) {
  return path.join(MODELS_DIR, v.name);
}
function isInstalled(lang) {
  const v = voiceFor(lang);
  if (!v) return false;
  try {
    const d = modelDir(v);
    return fs.statSync(path.join(d, v.onnx)).size > 0 && fs.existsSync(path.join(d, 'tokens.txt'));
  } catch {
    return false;
  }
}

function enabled() {
  return !/^(0|false|no|off)$/i.test(String(process.env.PIPER_TTS || ''));
}

function run(cmd, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err) => (err ? reject(err) : resolve()));
  });
}

const inflight = new Map();

/** Downloads + verifies + extracts the voice for `lang` once. Resolves to its dir. */
function installVoice(lang, { log = console.log } = {}) {
  const v = voiceFor(lang);
  if (!v) return Promise.reject(new Error(`piper: no voice for "${lang}"`));
  if (isInstalled(lang)) return Promise.resolve(modelDir(v));
  if (!inflight.has(v.name)) {
    const p = (async () => {
      const tools = require('../../toolInstaller');
      if (!tools.autoInstallEnabled()) throw new Error('piper: model not installed and TOOLS_AUTO_INSTALL=false');
      fs.mkdirSync(MODELS_DIR, { recursive: true });
      const archive = path.join(MODELS_DIR, `${v.name}.tar.bz2`);
      const tmpDir = path.join(MODELS_DIR, `${v.name}.extract`);
      try {
        log(`[tts:piper] تنزيل نموذج الصوت ${v.name} (~67MB، مرة واحدة) …`);
        await tools.downloadVerified(`${RELEASE_BASE}/${v.name}.tar.bz2`, archive, v.sha256, 20 * 60 * 1000);
        fs.rmSync(tmpDir, { recursive: true, force: true });
        fs.mkdirSync(tmpDir, { recursive: true });
        await run('tar', ['-xjf', archive, '-C', tmpDir], 10 * 60 * 1000);
        const extracted = path.join(tmpDir, v.name);
        if (!fs.existsSync(path.join(extracted, v.onnx))) throw new Error(`piper: ${v.onnx} not in archive`);
        fs.rmSync(modelDir(v), { recursive: true, force: true });
        fs.renameSync(extracted, modelDir(v));
        log(`[tts:piper] ✓ النموذج جاهز: ${modelDir(v)}`);
        return modelDir(v);
      } finally {
        fs.rmSync(archive, { force: true });
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    })().finally(() => inflight.delete(v.name));
    inflight.set(v.name, p);
  }
  return inflight.get(v.name);
}

// One engine per voice; loading takes ~2 s so it is cached.
const engines = new Map();
async function getEngine(lang) {
  const v = voiceFor(lang);
  if (!engines.has(v.name)) {
    const d = await installVoice(lang);
    engines.set(v.name, sherpa.createOfflineTts({
      offlineTtsModelConfig: {
        offlineTtsVitsModelConfig: {
          model: path.join(d, v.onnx),
          tokens: path.join(d, 'tokens.txt'),
          dataDir: path.join(d, 'espeak-ng-data'),
        },
        numThreads: 2,
        provider: 'cpu',
        debug: 0,
      },
      maxNumSentences: 1,
    }));
  }
  return engines.get(v.name);
}

/** Float32 mono samples → mp3 Buffer via ffmpeg (stdin → stdout). */
function samplesToMp3(samples, sampleRate) {
  const ffmpeg = require('../../toolInstaller').ffmpegBin();
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, ['-loglevel', 'error', '-f', 'f32le', '-ar', String(sampleRate), '-ac', '1', '-i', 'pipe:0',
      '-c:a', 'libmp3lame', '-b:a', '64k', '-f', 'mp3', 'pipe:1'], { windowsHide: true });
    const out = [];
    let err = '';
    p.stdout.on('data', (c) => out.push(c));
    p.stderr.on('data', (c) => { err += c; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`piper: ffmpeg exit ${code} ${err.trim()}`))));
    p.stdin.on('error', () => { /* reported via close */ });
    p.stdin.end(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
  });
}

async function synthesize(text, lang) {
  if (!voiceFor(lang)) throw new Error(`piper: no voice for "${lang}"`);
  const tts = await getEngine(lang);
  const audio = tts.generate({ text, sid: 0, speed: 1.0 });
  if (!audio || !audio.samples || audio.samples.length === 0) throw new Error('piper: empty audio');
  return samplesToMp3(audio.samples, audio.sampleRate);
}

module.exports = {
  id: 'piper',
  label: 'Piper (محلي، بلا إنترنت)',
  requiresKey: false,
  isAvailable: () => !!sherpa && enabled(),
  supports: (lang) => !!voiceFor(lang),
  // جاهز = النموذج على القرص؛ عندها يُقدَّم على المزوّدات الشبكية.
  isReady: (lang) => !!sherpa && enabled() && isInstalled(lang),
  maxChunkChars: 1000,
  synthesize,
  // للأدوات والاختبارات
  installVoice,
  isInstalled,
  VOICES,
  MODELS_DIR,
};
