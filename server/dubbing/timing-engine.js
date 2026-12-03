// server/dubbing/timing-engine.js — محرك التوقيت: مطابقة مدة TTS مع المقطع الأصلي
// لا نقطع الكلمات الأخيرة: إعادة صياغة أقصر أولًا (B05)، ثم atempo، والقص آخر حل فقط.
const { ffmpeg, ffprobe } = require('./ffmpeg');

async function probeDuration(filePath) {
  try {
    const { stdout } = await ffprobe(
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
      { timeout: 15000 });
    const d = Number(String(stdout).trim());
    return Number.isFinite(d) && d > 0 ? d : 0;
  } catch { return 0; }
}

// سلسلة atempo لعامل ما بين 0.5 و 2.0 (atempo يقبل 0.5–2.0 لكل مرشح)
function atempoChain(rate) {
  const r = Math.min(2.0, Math.max(0.5, rate));
  if (Math.abs(r - 1) < 0.03) return null;
  if (r <= 2.0 && r >= 0.5) return `atempo=${r.toFixed(3)}`;
  return null;
}

// يقرر الإجراء: ok | stretch (تسريع/إبطاء محدود) | repad (إعادة توليد مختصرة لاحقًا)
function planTiming(originalSec, ttsSec) {
  const o = Math.max(0.5, Number(originalSec) || 0);
  const t = Math.max(0.1, Number(ttsSec) || 0);
  const ratio = t / o;
  if (ratio <= 1.15) return { action: 'ok', rate: 1, ratio };
  if (ratio <= 1.8) return { action: 'stretch', rate: ratio, ratio }; // نسرّع الصوت المولّد
  return { action: 'overflow', rate: ratio, ratio }; // أطول بكثير — يحتاج إعادة صياغة
}

// Fastest tempo we allow before the speech becomes hard to follow.
const MAX_RATE = 2.0;
const ENCODE = ['-c:a', 'libmp3lame', '-b:a', '96k'];

/**
 * Builds the ffmpeg audio filter for a plan. Pure (testable without ffmpeg).
 * - ok       → null (copy as is)
 * - stretch  → atempo=ratio
 * - overflow → atempo capped at MAX_RATE; if that still does not fit, a short
 *              fade-out at the slot end and `trim: true` (last resort only).
 */
function buildFitFilter(plan, originalSec) {
  if (plan.action === 'ok') return { filter: null, trim: false };
  const rate = Math.min(MAX_RATE, plan.rate);
  const tempo = atempoChain(rate);
  if (plan.action === 'stretch') return { filter: tempo, trim: false };
  const fitsAfterTempo = plan.ratio <= MAX_RATE + 1e-9;
  if (fitsAfterTempo) return { filter: tempo, trim: false };
  const slot = Math.max(0.5, Number(originalSec) || 0);
  const fadeStart = Math.max(0, slot - 0.3).toFixed(2);
  return { filter: [tempo, `afade=t=out:st=${fadeStart}:d=0.3`].filter(Boolean).join(','), trim: true };
}

async function fitAudioToSlot(inPath, outPath, originalSec) {
  const ttsSec = await probeDuration(inPath);
  const plan = planTiming(originalSec, ttsSec);
  const { filter, trim } = buildFitFilter(plan, originalSec);
  const args = ['-y', '-i', inPath];
  if (filter) args.push('-filter:a', filter);
  if (trim) args.push('-t', Number(originalSec).toFixed(2));
  args.push(...ENCODE, outPath);
  await ffmpeg(args, { timeout: 30000 });
  return { ...plan, ttsSec, trimmed: trim };
}

/**
 * B05 — fit a segment without cutting speech:
 *   1. probe the TTS clip; if it overflows the slot, ask `condense` for a shorter
 *      line sized by the overflow ratio and re-synthesize (up to `maxRetries`);
 *   2. then fitAudioToSlot: atempo (≤ 2×), trimming only as a last resort.
 * Dependencies are injectable so the loop is testable without ffmpeg/TTS.
 * @returns {Promise<{text:string, rephrased:number, plan:object}>}
 */
async function fitSegmentWithRephrase({
  text, lang, slotSec, rawPath, outPath, synth, condense,
  maxRetries = 2, probe = probeDuration, fit = fitAudioToSlot,
}) {
  let current = String(text || '');
  let rephrased = 0;
  for (let attempt = 0; attempt < maxRetries && condense && synth; attempt++) {
    const plan = planTiming(slotSec, await probe(rawPath));
    if (plan.action !== 'overflow') break;
    const maxChars = Math.floor((current.length / plan.ratio) * 0.9);
    let shorter = null;
    try { shorter = await condense(current, lang, maxChars); } catch { shorter = null; }
    if (!shorter || shorter.length >= current.length) break;
    await synth(shorter, rawPath);
    current = shorter;
    rephrased++;
  }
  const plan = await fit(rawPath, outPath, slotSec);
  return { text: current, rephrased, plan };
}

module.exports = { probeDuration, planTiming, fitAudioToSlot, atempoChain, buildFitFilter, fitSegmentWithRephrase, MAX_RATE };
