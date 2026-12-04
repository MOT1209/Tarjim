// tests/dubbingPipeline.test.js — end-to-end runDubbingJob with real ffmpeg (B05/coverage)
//
// Network edges (YouTube download/captions, translation, TTS, Gemini, yt-dlp) are
// stubbed; ffmpeg is real so mix/mux/timing actually run. Skips without ffmpeg,
// like tests/youtube-dub.test.js (CI installs ffmpeg so it runs there).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tarjim-dubpipe-'));
const VIDEO_ID = 'dQw4w9WgXcQ';
const calls = { translate: [], tts: [], download: 0 };

function makeTone(out, sec) {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=d=${sec}`, '-c:a', 'libmp3lame', out]);
  return fs.readFileSync(out);
}

let pipeline;
before(() => {
  if (!hasFfmpeg) return;
  // --- stubs must be installed before dubbing-pipeline destructures them ---
  const youtube = require('../server/youtube');
  youtube.getTranscript = async () => [
    { text: 'Hello and welcome to the show.', offset: 0, duration: 2000 },
    { text: 'This is a very long sentence that will never fit in its short slot at all.', offset: 2500, duration: 1500 },
  ];
  const downloader = require('../server/downloader');
  downloader.ytDlpBin = () => path.join(tmp, 'no-such-yt-dlp'); // metadata → ENOENT → fallback
  downloader.ensureYtDlp = async () => 'stub-yt-dlp'; // preflight: no real download in tests
  downloader.downloadVideo = async (_url, out) => {
    calls.download++;
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=6',
      '-f', 'lavfi', '-i', 'sine=d=6', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out]);
  };
  const gv = require('../server/geminiVideo');
  gv.isAvailable = () => false;
  const translate = require('../server/translate');
  translate.detectLanguage = async () => 'en';
  translate.translateTextWithMeta = async (text) => {
    calls.translate.push(text);
    return { translated: `ترجمة: ${text}` };
  };
  const tts = require('../server/tts');
  // Long lines produce long audio, so segment 2 overflows its 1.5 s slot.
  tts.textToMp3BufferWithVoice = async (text) => {
    calls.tts.push(text);
    return makeTone(path.join(tmp, `tts-${calls.tts.length}.mp3`), text.length > 40 ? 6 : 1.2);
  };
  pipeline = require('../server/dubbing/dubbing-pipeline');
});

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  if (pipeline) fs.rmSync(pipeline.projectDir('test-dubpipe'), { recursive: true, force: true });
});

function fakeJobs() {
  const log = [];
  const updates = [];
  return { log, updates, api: { updateJob: (_id, u) => updates.push(u), pushLog: (_id, m) => log.push(m) } };
}

test('runDubbingJob: يوتيوب → MP4 مدبلج + SRT/VTT، وكل المراحل تُسجَّل', { skip: !hasFfmpeg && 'ffmpeg غير مثبت' }, async () => {
  const j = fakeJobs();
  const job = { id: 'j1', projectId: 'test-dubpipe', params: { url: `https://youtube.com/watch?v=${VIDEO_ID}`, targetLang: 'ar', mode: 'full-dub' } };
  const r = await pipeline.runDubbingJob(job, j.api);

  const dir = pipeline.projectDir('test-dubpipe');
  assert.equal(r.segments, 2);
  assert.equal(r.sourceLang, 'en');
  assert.ok(fs.statSync(path.join(dir, 'dubbed-ar.mp4')).size > 0);
  assert.match(fs.readFileSync(path.join(dir, 'subtitles-ar.srt'), 'utf8'), /00:00:00,000 -->/);
  assert.ok(fs.readFileSync(path.join(dir, 'subtitles-ar.vtt'), 'utf8').startsWith('WEBVTT'));
  assert.equal(j.updates.at(-1).status, 'completed');
  assert.equal(calls.download, 1);
  // B05: the overflowing segment went through the rephrase/tempo path, not a blind cut.
  assert.ok(j.log.some((m) => /أُعيدت صياغة|قُصّ كحل أخير/.test(m)), 'المقطع الطويل لم يمرّ بمسار B05');
});

test('runDubbingJob: تكرار نفس المشروع يعيد استخدام الكاش (لا تنزيل ولا ترجمة جديدة)', { skip: !hasFfmpeg && 'ffmpeg غير مثبت' }, async () => {
  const before = { translate: calls.translate.length, download: calls.download };
  const j = fakeJobs();
  const job = { id: 'j2', projectId: 'test-dubpipe', params: { url: `https://youtu.be/${VIDEO_ID}`, targetLang: 'ar', mode: 'full-dub' } };
  await pipeline.runDubbingJob(job, j.api);
  assert.equal(calls.translate.length, before.translate);
  assert.equal(calls.download, before.download);
});

test('runDubbingJob: رابط غير صالح → invalid-url', { skip: !hasFfmpeg && 'ffmpeg غير مثبت' }, async () => {
  const j = fakeJobs();
  await assert.rejects(
    pipeline.runDubbingJob({ id: 'j3', projectId: 'x', params: { url: 'https://example.com' } }, j.api),
    (e) => e.code === 'invalid-url',
  );
});

test('runDubbingJob: فيديو أطول من الحد → video-too-long مع رسالة عربية', { skip: !hasFfmpeg && 'ffmpeg غير مثبت' }, async () => {
  const dir = pipeline.projectDir('test-dubpipe-long');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ videoId: VIDEO_ID, title: 't', duration: 99999 }));
  const j = fakeJobs();
  try {
    await assert.rejects(
      pipeline.runDubbingJob({ id: 'j4', projectId: 'test-dubpipe-long', params: { url: `https://youtube.com/watch?v=${VIDEO_ID}` } }, j.api),
      (e) => e.code === 'video-too-long',
    );
    const last = j.updates.at(-1);
    assert.equal(last.status, 'failed');
    assert.match(last.errorAr, /أطول من الحد/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runDubbingJob: فشل النطق لكل المقاطع → tts-failed مع السبب الحقيقي في الرسالة', { skip: !hasFfmpeg && 'ffmpeg غير مثبت' }, async () => {
  const tts = require('../server/tts');
  const orig = tts.textToMp3BufferWithVoice;
  tts.textToMp3BufferWithVoice = async () => {
    throw Object.assign(new Error('tts-failed: gTTS fetch failed (ECONNRESET) | edge: edge-setup: 403'), { code: 'tts-failed' });
  };
  const pid = 'test-dubpipe-ttsfail';
  const j = fakeJobs();
  const origErr = console.error;
  console.error = () => {};
  try {
    await assert.rejects(
      pipeline.runDubbingJob({ id: 'j5', projectId: pid, params: { url: `https://youtube.com/watch?v=${VIDEO_ID}`, targetLang: 'ar' } }, j.api),
      (e) => e.code === 'tts-failed' && /ECONNRESET/.test(e.detail),
    );
    const last = j.updates.at(-1);
    assert.equal(last.status, 'failed');
    assert.match(last.errorAr, /السبب: .*ECONNRESET/);
  } finally {
    tts.textToMp3BufferWithVoice = orig;
    console.error = origErr;
    fs.rmSync(pipeline.projectDir(pid), { recursive: true, force: true });
  }
});

test('runDubbingJob: ترجمة يوتيوب فارغة + تفريغ بلا كلام → no-transcript (لا tts-failed) ولا يُخزَّن نص فارغ', { skip: !hasFfmpeg && 'ffmpeg غير مثبت' }, async () => {
  const youtube = require('../server/youtube');
  const audio = require('../server/audio');
  const origT = youtube.getTranscript;
  const origA = audio.transcribeVideoAudio;
  const seen = { audio: 0 };
  youtube.getTranscript = async () => [{ text: '  ', offset: 0, duration: 1000 }];
  audio.transcribeVideoAudio = async () => { seen.audio++; return { chunks: [] }; };
  const pid = 'test-dubpipe-empty';
  const dir = pipeline.projectDir(pid);
  fs.mkdirSync(dir, { recursive: true });
  // a stale empty transcript from an older run must be ignored, not reused
  fs.writeFileSync(path.join(dir, 'transcript.json'), JSON.stringify({ transcript: [], source: 'captions' }));
  const j = fakeJobs();
  const origErr = console.error;
  console.error = () => {};
  try {
    await assert.rejects(
      pipeline.runDubbingJob({ id: 'j6', projectId: pid, params: { url: `https://youtube.com/watch?v=${VIDEO_ID}`, targetLang: 'ar' } }, j.api),
      (e) => e.code === 'no-transcript',
    );
    assert.equal(seen.audio, 1, 'لم يسقط إلى التفريغ الصوتي');
    assert.match(j.updates.at(-1).errorAr, /نص الفيديو/);
    assert.equal(fs.existsSync(path.join(dir, 'transcript.json')) && JSON.parse(fs.readFileSync(path.join(dir, 'transcript.json'), 'utf8')).transcript.length, 0);
  } finally {
    youtube.getTranscript = origT;
    audio.transcribeVideoAudio = origA;
    console.error = origErr;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
