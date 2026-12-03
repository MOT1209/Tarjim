#!/usr/bin/env node
// scripts/setup-tools.js — install yt-dlp (+ ffmpeg on Windows) into cache/bin.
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
  process.exit(ok ? 0 : 1);
})();
