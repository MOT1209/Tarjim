// server/tts.js — تنسيق تحويل النص إلى صوت: اختيار المزوّد + التقسيم + الدمج
//
// المنطق هنا **لا يعرف أي مزوّد بالاسم**. التعريفات في providers/tts/*.js خلف
// واجهة TTSProvider (انظر providers/README.md)، وهذا الملف يتولّى ما هو مشترك:
//   1) حدود المدخلات   2) التقسيم على حدود الجمل بحسب سقف المزوّد
//   3) نداء المزوّد لكل قطعة   4) دمج المقاطع في mp3 واحد عبر ffmpeg
const { execFile } = require('child_process');
const { promisify } = require('util');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { randomUUID } = require('crypto');
const builtinProviders = require('./providers/tts');

const execFileAsync = promisify(execFile);

const MAX_TEXT_LEN = 5000; // حد أقصى لإجمالي النص المطلوب نطقه
const DEFAULT_CHUNK_LEN = 180; // احتياطي لو لم يعلن المزوّد سقفًا
const SENTENCE_BOUNDS = ['.', '!', '?', '؟', '…', '\n'];

// ===== سجل مزوّدي النطق =====
const providers = [];
const providerById = {};

function registerProvider(p) {
  providers.push(p);
  providerById[p.id] = p;
}
function getProviders() { return providers.slice(); }
function getProvider(id) { return providerById[id]; }
function getAvailableProviders() { return providers.filter((p) => p.isAvailable()); }

// المزوّد الفعّال: المفروض في الطلب إن كان متاحًا، وإلا أول متاح بالترتيب
function resolveProvider(id) {
  if (id) {
    const p = getProvider(id);
    if (p && p.isAvailable()) return p;
  }
  const first = getAvailableProviders()[0];
  if (!first) {
    const err = new Error('tts-failed');
    err.code = 'tts-failed';
    throw err;
  }
  return first;
}

for (const p of builtinProviders) registerProvider(p);

// ===== تقسيم النص إلى مقاطع على حدود الجمل =====
// السقف الافتراضي من المزوّد الفعّال: سقف الطلب الواحد يخصّ المزوّد لا النظام.
function splitIntoChunks(text, maxLen) {
  let limit = maxLen;
  if (!limit) {
    const active = getAvailableProviders()[0];
    limit = (active && active.maxChunkChars) || DEFAULT_CHUNK_LEN;
  }
  const chunks = [];
  let remaining = text;
  while (remaining.length > 0) {
    if (remaining.length <= limit) {
      chunks.push(remaining);
      break;
    }
    const slice = remaining.slice(0, limit);
    let cut = -1;
    for (let i = slice.length - 1; i >= 0; i--) {
      if (SENTENCE_BOUNDS.includes(slice[i])) {
        cut = i + 1;
        break;
      }
    }
    if (cut <= 0) cut = limit; // لا توجد حدود جمل → قص إجباري
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut);
  }
  return chunks;
}

// ===== دمج مقاطع mp3 في ملف واحد عبر ffmpeg concat =====
async function concatMp3s(chunkBuffers) {
  if (chunkBuffers.length === 1) return chunkBuffers[0];

  const tmpDir = path.join(os.tmpdir(), 'aralink');
  const stamp = randomUUID().slice(0, 8);
  const listPath = path.join(tmpDir, `list-${stamp}.txt`);
  const outPath = path.join(tmpDir, `out-${stamp}.mp3`);
  const chunkFiles = [];

  try {
    fs.mkdirSync(tmpDir, { recursive: true });
    for (let i = 0; i < chunkBuffers.length; i++) {
      const fname = `chunk-${stamp}-${i}.mp3`;
      fs.writeFileSync(path.join(tmpDir, fname), chunkBuffers[i]);
      chunkFiles.push(fname);
    }
    // أسماء ملفات نسبية لأن list.txt و chunk-*.mp3 في نفس المجلد (يتجنب مشاكل المسافات في Windows)
    fs.writeFileSync(listPath, chunkFiles.map((f) => `file '${f}'`).join('\n'));

    const args = ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', outPath];
    try {
      await execFileAsync(require('./toolInstaller').ffmpegBin(), args, { timeout: 60000 });
    } catch (err) {
      // احتياط: إعادة ترميز إذا فشل النسخ المباشر (عدم تطابق باراميترات الصوت)
      await execFileAsync(require('./toolInstaller').ffmpegBin(), ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c:a', 'libmp3lame', '-b:a', '64k', outPath], { timeout: 60000 });
    }

    return fs.readFileSync(outPath);
  } finally {
    // تنظيف كل الملفات المؤقتة
    for (const f of chunkFiles) {
      try { fs.unlinkSync(path.join(tmpDir, f)); } catch { /* تجاهل */ }
    }
    try { fs.unlinkSync(listPath); } catch { /* تجاهل */ }
    try { fs.unlinkSync(outPath); } catch { /* تجاهل */ }
    try { fs.rmdirSync(tmpDir); } catch { /* تجاهل */ }
  }
}

// ===== الواجهة الرئيسية: نص → Buffer mp3 واحد =====
// opts اختياري: { provider?: string } — فرض مزوّد بعينه
async function textToMp3Buffer(text, lang = 'ar', opts) {
  if (typeof text !== 'string' || text.trim().length === 0) {
    const err = new Error('invalid-text');
    err.code = 'invalid-text';
    throw err;
  }
  const clean = text.trim();
  if (clean.length > MAX_TEXT_LEN) {
    const err = new Error('text-too-long');
    err.code = 'text-too-long';
    throw err;
  }

  // Forced provider → only that one; otherwise try each capable provider in turn.
  const candidates = opts && opts.provider ? [resolveProvider(opts.provider)] : providerOrder(lang);
  if (candidates.length === 0) {
    const err = new Error('tts-failed');
    err.code = 'tts-failed';
    throw err;
  }
  const reasons = [];
  for (const provider of candidates) {
    try {
      const buffers = [];
      for (const chunk of splitIntoChunks(clean, provider.maxChunkChars)) {
        buffers.push(await provider.synthesize(chunk, lang));
      }
      return await concatMp3s(buffers);
    } catch (err) {
      reasons.push(candidates.length > 1 ? `${provider.id}: ${err.message}` : err.message);
    }
  }
  const wrapped = new Error(`tts-failed: ${reasons.join(' | ')}`);
  wrapped.code = 'tts-failed';
  throw wrapped;
}

// Order for one request: a provider whose local model is already on disk
// (Piper) goes first — it needs no network. Otherwise registry order, so the
// network provider is tried before Piper downloads its model. TTS_ENGINE=piper
// puts Piper first even before its model exists; TTS_ENGINE=gtts keeps gTTS first.
function providerOrder(lang) {
  let engine = 'edge';
  try { engine = require('./config').TTS_ENGINE || 'edge'; } catch { /* بلا إعدادات */ }
  const capable = getAvailableProviders().filter((p) => !p.supports || p.supports(lang));
  const rank = (p) => {
    if (engine === 'gtts') return p.id === 'gtts' ? 0 : 1;
    if (engine === 'piper' && p.id === 'piper') return 0;
    return p.isReady && p.isReady(lang) ? 0 : 1;
  };
  return capable.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map((x) => x.p);
}

// ===== الواجهة الصوتية: نص + صوت المتحدث → Buffer mp3 =====
// voice: { gender } أو اسم صوت Edge مباشرة. السلسلة: Edge (إن مفعّل ومعرّف)
// ← Piper المحلي/gTTS (انظر providerOrder). النصوص الطويلة (>1500 حرف) تذهب لـ gTTS مباشرة
// لأن Edge أبطأ عليها والدمج المقطعي موجود أصلًا هناك.
const EDGE_TEXT_LIMIT = 1500;
// opts: { rate?: number } — forwarded to Edge synthesize only; gTTS has no rate.
async function textToMp3BufferWithVoice(text, lang = 'ar', voice = null, opts = {}) {
  const clean = String(text || '').trim();
  if (!clean) {
    const err = new Error('invalid-text');
    err.code = 'invalid-text';
    throw err;
  }
  let config = null;
  try { config = require('./config'); } catch { /* بلا إعدادات */ }
  const engine = (config && config.TTS_ENGINE) || 'edge';
  let edgeError = null;
  if (engine !== 'gtts' && engine !== 'piper' && clean.length <= EDGE_TEXT_LIMIT) {
    try {
      const { edgeVoiceFor } = require('./dubbing/voice-manager');
      const edge = require('./edge-tts');
      const voiceName = typeof voice === 'string' ? voice
        : edgeVoiceFor(lang, voice && voice.gender);
      if (voiceName) {
        const synOpts = { voice: voiceName };
        if (opts.rate !== null && opts.rate !== undefined && opts.rate !== 1) synOpts.rate = Number(opts.rate);
        const buf = await edge.synthesize(clean, synOpts);
        // Record cost: one TTS segment per successful synthesis (best-effort)
        try { const { trackCost } = require('./cost'); trackCost({ ttsSegments: 1, type: 'tts' }).catch(() => {}); } catch { /* cost module unavailable */ }
        return buf;
      }
    } catch (e) {
      // فشل Edge (بما فيه cooling) → سقوط صامت إلى gTTS أدناه
      if (e && (e.code === 'invalid-text' || e.code === 'text-too-long')) throw e;
      edgeError = e;
    }
  }
  let buf;
  try {
    buf = await textToMp3Buffer(clean, lang);
  } catch (e) {
    // Both engines failed: report both reasons, not just the fallback's.
    if (edgeError && e && e.code === 'tts-failed') {
      e.message = `${e.message} | edge: ${edgeError.message}${edgeError.cause && edgeError.cause.message ? ` (${edgeError.cause.message})` : ''}`;
    }
    throw e;
  }
  // Record cost: one TTS segment for the gTTS path (best-effort)
  try { const { trackCost } = require('./cost'); trackCost({ ttsSegments: 1, type: 'tts' }).catch(() => {}); } catch { /* cost module unavailable */ }
  return buf;
}

module.exports = {
  textToMp3Buffer,
  splitIntoChunks,
  textToMp3BufferWithVoice,
  // ===== سجل المزوّدين =====
  registerProvider,
  getProviders,
  getProvider,
  getAvailableProviders,
  resolveProvider,
  providerOrder,
};
