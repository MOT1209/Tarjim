// server/downloader.js — تنزيل من يوتيوب عبر yt-dlp.exe مباشرة (execFile، بدون غلاف نصي)
// لماذا: غلاف youtube-dl-exec يمرر الأوامر عبر shell (concatenation) فيكسر الصيغ
// (مثل best[height<=720]) ويعلّق أحيانًا — الثنائي المباشر يعمل موثوقًا (تحقق: 1 ثانية).
const { execFile } = require('child_process');
const { promisify } = require('util');
const path = require('path');
const fs = require('fs');

const execFileAsync = promisify(execFile);

// ===== تحديد ثنائي yt-dlp حسب البيئة =====
// كان المسار ثابتًا على yt-dlp.exe، فتفشل صورة Docker على لينكس بـ ENOENT في كل
// مسار يوتيوب. الترتيب هنا: متغير بيئة صريح ← ثنائي محلي داخل node_modules
// (باسم المنصة الصحيح) ← الاعتماد على PATH (صورة Docker تثبّته عبر pip3).
// يُحسب كسولًا ويُخزَّن، حتى يعمل تغيير YTDLP_PATH بعد التحميل وتبقى الوحدة
// قابلة للتحميل حتى لو غاب الثنائي.
let cachedBin = null;

function resolveYtDlp() {
  if (process.env.YTDLP_PATH) return process.env.YTDLP_PATH;
  const localName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const local = path.join(__dirname, '..', 'node_modules', 'youtube-dl-exec', 'bin', localName);
  if (fs.existsSync(local)) return local;
  // نسخة ثبّتها toolInstaller تلقائيًا (cache/bin) — الحالة المعتادة على ويندوز
  // حين يفشل postinstall الخاص بـ youtube-dl-exec بصمت.
  const tools = require('./toolInstaller');
  if (tools.hasLocal('yt-dlp')) return tools.localPath('yt-dlp');
  return 'yt-dlp'; // من PATH
}

function ytDlpBin() {
  if (process.env.YTDLP_PATH) return process.env.YTDLP_PATH; // يتقدّم دائمًا على المخزَّن
  if (!cachedBin) cachedBin = resolveYtDlp();
  return cachedBin;
}

/**
 * تنزيل من يوتيوب إلى مسار مطلق (Windows: لا /tmp/x — استخدم path.join(os.tmpdir(),'aralink',...))
 * @param {string} url رابط الفيديو
 * @param {string} outPath المسار المطلق للإخراج
 * @param {string[]} extraArgs وسائط إضافية (صيغة...)
 * @param {number} timeoutMs مهلة بالمللي ثانية
 */
/**
 * Makes sure yt-dlp is runnable: if the resolved binary is missing and
 * TOOLS_AUTO_INSTALL is not disabled, downloads the official release
 * (checksum-verified) into cache/bin. Throws code 'ytdlp-missing' otherwise.
 */
async function ensureYtDlp(opts) {
  const tools = require('./toolInstaller');
  if (await tools.canRun(ytDlpBin(), ['--version'])) return ytDlpBin();
  if (process.env.YTDLP_PATH || !tools.autoInstallEnabled()) {
    const err = new Error(`لم يُعثر على yt-dlp (جُرِّب: ${ytDlpBin()}). ثبّته أو اضبط YTDLP_PATH.`);
    err.code = 'ytdlp-missing';
    throw err;
  }
  await tools.installYtDlp(opts);
  cachedBin = null; // re-resolve → cache/bin
  return ytDlpBin();
}

async function ytDownload(url, outPath, extraArgs = [], timeoutMs = 180000, _retried = false) {
  const args = ['--no-warnings', '--no-playlist', '--no-cache-dir', '-o', outPath, ...extraArgs, url];
  try {
    await execFileAsync(ytDlpBin(), args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
  } catch (e) {
    // Missing binary: install it once on demand, then retry the download.
    if (e && e.code === 'ENOENT' && !_retried && !process.env.YTDLP_PATH && require('./toolInstaller').autoInstallEnabled()) {
      await ensureYtDlp();
      return ytDownload(url, outPath, extraArgs, timeoutMs, true);
    }
    // ثنائي مفقود: رسالة صريحة بدل ENOENT غامض من execFile
    if (e && e.code === 'ENOENT') {
      const err = new Error(
        `لم يُعثر على yt-dlp (جُرِّب: ${ytDlpBin()}). ثبّته أو اضبط YTDLP_PATH.`
      );
      err.code = 'ytdlp-missing';
      throw err;
    }
    // أي فشل آخر: execFile يضع رمز الخروج الرقمي في e.code، وكان يتسرّب كما هو
    // إلى الواجهة ({"error":1}). نحوّله إلى رمز نصّي مع سبب مقروء من stderr.
    const stderr = String((e && e.stderr) || '');
    const blocked =
      /Sign in to confirm|not a bot|HTTP Error 429|blocked it in your country|unable to download webpage|Precondition check failed/i
        .test(stderr);
    const err = new Error(
      (blocked
        ? 'يوتيوب رفض الطلب من هذا الخادم (حجب عناوين مراكز البيانات). '
        : 'فشل تنزيل الوسائط. ') + stderr.slice(0, 300)
    );
    err.code = blocked ? 'youtube-blocked' : 'download-failed';
    throw err;
  }
}

/** تنزيل الصوت فقط (bestaudio — أصغر وأسرع) */
async function downloadAudio(url, outPath, timeoutMs = 180000) {
  await ytDownload(url, outPath, ['-f', 'bestaudio/best'], timeoutMs);
}

/** تنزيل فيديو بملف تقدمي واحد (22=720p، 18=360p) — بدون حاجة لدمج ffmpeg */
async function downloadVideo(url, outPath, timeoutMs = 300000, maxBytes = 0) {
  // حدّ الحجم: يُقطع التنزيل مبكرًا إن تجاوزته نيةُ الملف (يمنع استنزاف القرص والنطاق)
  const capArgs = maxBytes > 0 ? ['--max-filesize', `${Math.max(1, Math.floor(maxBytes / 1024 / 1024))}M`] : [];
  await ytDownload(url, outPath, ['-f', '22/18/best', ...capArgs], timeoutMs);
  if (maxBytes > 0) {
    const st = await fs.promises.stat(outPath).catch(() => null);
    if (st && st.size > maxBytes) {
      await fs.promises.unlink(outPath).catch(() => {});
      const err = new Error(`video-too-large (${st.size} > ${maxBytes} bytes)`);
      err.code = 'video-too-large';
      throw err;
    }
  }
}

module.exports = { ytDownload, downloadAudio, downloadVideo, resolveYtDlp, ytDlpBin, ensureYtDlp };
