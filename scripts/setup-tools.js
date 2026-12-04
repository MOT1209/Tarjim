#!/usr/bin/env node
// scripts/setup-tools.js — install yt-dlp (+ ffmpeg on Windows) into cache/bin,
// and the local Piper voice (models/piper/) used when Edge/Google TTS fail.
// Extra voices: PIPER_LANGS=ar,en (default ar). Skip the voice with PIPER_TTS=false.
// Usage: npm run setup:tools
// The server also does this on demand; running it ahead of time avoids the wait
// on the first dubbing job.
const { ensureYtDlp } = require('../server/downloader');
const tools = require('../server/toolInstaller');

(async () => {
  let ok = true;
  try {
    console.log('✓ yt-dlp:', await ensureYtDlp());
  } catch (e) {
    ok = false;
    console.error('✗ yt-dlp:', e.message);
  }
  try {
    console.log('✓ ffmpeg:', await tools.ensureFfmpeg());
  } catch (e) {
    ok = false;
    console.error('✗ ffmpeg:', e.message);
  }
  const piper = require('../server/providers/tts/piper');
  if (piper.isAvailable()) {
    for (const lang of String(process.env.PIPER_LANGS || 'ar').split(',').map((x) => x.trim()).filter(Boolean)) {
      try {
        console.log(`✓ piper (${lang}):`, await piper.installVoice(lang));
      } catch (e) {
        ok = false;
        console.error(`✗ piper (${lang}):`, e.message);
      }
    }
  }
  process.exit(ok ? 0 : 1);
})();
