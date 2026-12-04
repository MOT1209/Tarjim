// server/providers/tts/index.js — مزوّدو النطق المدمجون بترتيب الأولوية
// إضافة مزوّد (Azure، ElevenLabs، XTTS، محلي…) = ملف جديد + سطر هنا.
// الترتيب الفعلي لكل طلب يحدده tts.js: مزوّد نموذجه جاهز على القرص (Piper) يتقدّم
// على الشبكي، وإلا gTTS أولًا ثم Piper (الذي يُنزّل نموذجه عند الحاجة).
module.exports = [
  require('./gtts'),
  require('./piper'),
];
