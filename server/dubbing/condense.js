// server/dubbing/condense.js — shorten a translated line so its TTS fits the slot (B05)
//
// When the generated speech is far longer than the original segment, cutting the
// audio drops the end of the sentence. Re-phrasing the line shorter keeps the
// meaning. Gemini does this when a key is configured; otherwise a deterministic
// heuristic removes asides and trailing clauses at a clause boundary.
const config = require('../config');

const LANG_NAMES = { ar: 'Arabic', en: 'English', fr: 'French', es: 'Spanish', de: 'German', tr: 'Turkish', ur: 'Urdu' };

function normalize(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/**
 * Heuristic shortening (no network): drop bracketed asides, then cut at the last
 * clause boundary that fits. Returns null when it cannot shorten without leaving
 * less than half the target (a fragment is worse than a sped-up full line).
 */
function heuristicCondense(text, maxChars) {
  const src = normalize(text);
  let out = normalize(src.replace(/\s*[([{（][^)\]}）]*[)\]}）]/g, ''));
  if (out.length <= maxChars && out.length < src.length) return out;
  if (out.length > maxChars) {
    const head = out.slice(0, maxChars + 1);
    // Clause boundaries in Arabic and Latin scripts.
    const re = /[.!?؟،,;؛:]\s/g;
    let cut = -1;
    let m;
    while ((m = re.exec(head + ' ')) !== null) {
      if (m.index + 1 <= maxChars) cut = m.index + 1;
    }
    if (cut >= Math.floor(maxChars * 0.5)) out = normalize(out.slice(0, cut).replace(/[،,;؛:]$/, ''));
    else return null;
  }
  return out && out.length < src.length ? out : null;
}

async function geminiCondense(text, lang, maxChars) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${config.GEMINI_MODEL}:generateContent`;
  const prompt = `You are a dubbing editor. Rewrite the following ${LANG_NAMES[lang] || lang} line so it keeps the same meaning `
    + `but is at most ${maxChars} characters, in the same language, natural and speakable. `
    + `Return ONLY the rewritten line.\n\n${String(text).slice(0, 2000)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.GEMINI_API_KEY },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }] }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
  const data = await res.json();
  return normalize(data?.candidates?.[0]?.content?.parts?.[0]?.text);
}

/**
 * Returns a shorter version of `text` (≤ roughly maxChars) or null if none.
 * Never throws: a failed rewrite falls back to the heuristic.
 */
async function condenseText(text, lang, maxChars) {
  const src = normalize(text);
  const limit = Math.max(8, Math.floor(Number(maxChars) || 0));
  if (!src || src.length <= limit) return null;
  if (config.GEMINI_API_KEY) {
    try {
      const out = await geminiCondense(src, lang, limit);
      // Accept only a real shortening; allow a little slack over the limit.
      if (out && out.length < src.length && out.length <= Math.ceil(limit * 1.15)) return out;
    } catch { /* fall through to heuristic */ }
  }
  return heuristicCondense(src, limit);
}

module.exports = { condenseText, heuristicCondense };
