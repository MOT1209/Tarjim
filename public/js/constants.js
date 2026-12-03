/* ---------- ثوابتARA-LINK ---------- */
export const EXPORT_FORMATS = [
  { fmt: 'srt', label: '↓ SRT', mime: 'text/plain;charset=utf-8' },
  { fmt: 'vtt', label: '↓ VTT', mime: 'text/vtt;charset=utf-8' },
  { fmt: 'txt', label: '↓ TXT', mime: 'text/plain;charset=utf-8' },
  { fmt: 'json', label: '↓ JSON', mime: 'application/json;charset=utf-8' },
  { fmt: 'xml', label: '↓ XML', mime: 'application/xml;charset=utf-8' },
];

export const MESSAGES = {
  'missing-url':           'الرجاء إدخال رابط موقع أو فيديو يوتيوب',
  'invalid-url':           'صيغة الرابط غير صحيحة — تأكد من بدء الرابط بـ http:// أو https://',
  'url-not-allowed':       'هذا النطاق غير مدعوم حاليًا',
  'unsupported-url':       'الرابط غير مدعوم — يُدعم يوتيوب والمواقع الإخبارية والمدونات فقط',
  'unsupported-file-type': 'صيغة الملف غير مدعومة — يُدعم PDF وWord وPowerPoint وملفات النصوص فقط',
  'file-too-large':        'حجم الملف يتجاوز الحد الأقصى (50 ميغابايت)',
  'missing-lang':          'الرجاء اختيار لغة الهدف',
  'missing-text':          'الرجاء إدخال نص للترجمة',
  'no-content':            'لم يتم استخراج محتوى من هذا الرابط — قد تكون الصفحة خالية أو محمية',
  'no-transcript':         'لا توجد ترجمة (transcript) لهذا الفيديو — تأكد من تفعيل الترجمة في فيديو يوتيوب',
  'video-download-failed': 'تعذر تنزيل فيديو يوتيوب — حاول فيديو أقصر أو لاحقًا',
  'video-too-long':        'فيديو يوتيوب طويل جدًا (≥ 6 ساعات) — يتجاوز الحد المسموح',
  'extract-failed':        'تعذر استخراج المحتوى من هذا الرابط',
  'tts-failed':            'تعذر تحويل النص إلى كلام — حاول لاحقًا',
  'dub-lang-unsupported':  'الدبلجة غير متاحة لهذه اللغة — محرّك النطق لا يدعمها',
  'dub-failed':            'تعذّر توليد صوت الدبلجة — قد تكون الخدمة مزدحمة، حاول بعد قليل',
  'ocr-empty':             'لم يتم استخراج أي نص من الصورة',
  'smart-unavailable':     'الترجمة الذكية غير متوفرة حاليًا — تحقق من إعدادات Gemini',
  'server-error':          'خطأ غير متوقع — حاول لاحقًا',
  'backend-unreachable':   'الخادم غير متاح — شغّل «npm run dev» وافتح http://localhost:3000 (فتح الملفات مباشرة أو عبر Live Server لا يشغّل الخادم)',
  'translate-failed':      'كل خدمات الترجمة رفضت الطلب (نفاد الحصة أو مفتاح غير صالح) — راجع مفاتيح .env أو أعد المحاولة بعد قليل',
  'parsing-error':         'حدث خطأ أثناء تحليل الاستجابة',
  // ===== فيديو/صوت محلي (مسار المشاريع — server/projectPipeline.js) =====
  'audio-empty':           'لم يُعثر على كلام واضح في الملف (موسيقى أو صمت فقط)',
  'alignment-failed':      'تعذّرت محاذاة الترجمة مع المقاطع الزمنية — حاول لاحقًا',
  'invalid-asset':         'الملف غير صالح أو صيغته غير مدعومة',
  'project-not-found':     'تعذّر العثور على المشروع',
  'asset-not-found':       'تعذّر العثور على الملف المرفوع',
  'rate-limited':          'طلبات كثيرة في وقت قصير — انتظر دقيقة ثم أعد المحاولة',
  'queue-full':            'الخادم مشغول بطلبات أخرى — أعد المحاولة بعد قليل',
  'job-cancelled':         'أُلغيت المعالجة',
};

export const LANGUAGES = {
  'ar':  'العربية',
  'en':  'English',
  'fr':  'Français',
  'es':  'Español',
  'de':  'Deutsch',
  'tr':  'Türkçe',
  'ur':  'اردو',
  'fr-FR': 'Français (France)',
  'fr-CA': 'Français (Canada)',
};
