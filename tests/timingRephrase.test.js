// tests/timingRephrase.test.js — B05: overflowing TTS is rephrased, not cut
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { planTiming, buildFitFilter, fitSegmentWithRephrase, MAX_RATE } = require('../server/dubbing/timing-engine');
const { heuristicCondense, condenseText } = require('../server/dubbing/condense');

// ===== buildFitFilter (pure) =====
test('buildFitFilter: ok → نسخ بلا مرشح ولا قص', () => {
  assert.deepEqual(buildFitFilter(planTiming(4, 4.2), 4), { filter: null, trim: false });
});

test('buildFitFilter: stretch → atempo بلا قص', () => {
  const f = buildFitFilter(planTiming(4, 6), 4);
  assert.match(f.filter, /^atempo=1\.500$/);
  assert.equal(f.trim, false);
});

test('buildFitFilter: overflow حتى 2× → تسريع لا قص (كان يقص سابقًا)', () => {
  const f = buildFitFilter(planTiming(4, 7.6), 4); // ratio 1.9
  assert.match(f.filter, /^atempo=1\.900$/);
  assert.equal(f.trim, false);
});

test('buildFitFilter: overflow > 2× → atempo بالحد الأقصى ثم قص مع تلاشٍ كحل أخير', () => {
  const f = buildFitFilter(planTiming(4, 12), 4); // ratio 3
  assert.ok(f.filter.startsWith(`atempo=${MAX_RATE.toFixed(3)}`));
  assert.match(f.filter, /afade=t=out:st=3\.70:d=0\.3/);
  assert.equal(f.trim, true);
});

// ===== heuristicCondense =====
test('heuristicCondense: يحذف الجمل الاعتراضية بين أقواس', () => {
  assert.equal(heuristicCondense('الذكاء الاصطناعي (AI) يغيّر العالم', 40), 'الذكاء الاصطناعي يغيّر العالم');
});

test('heuristicCondense: يقص عند حدّ جملة/فاصلة لا في منتصف كلمة', () => {
  const out = heuristicCondense('هذا هو الجزء الأول، وهذا جزء ثانٍ طويل جدًا لا يتسع', 25);
  assert.equal(out, 'هذا هو الجزء الأول');
});

test('heuristicCondense: لا حدّ مناسب → null (التسريع أفضل من شظية)', () => {
  assert.equal(heuristicCondense('كلمات كثيرة بلا أي فاصلة على الإطلاق هنا', 10), null);
});

test('condenseText: نص قصير أصلًا → null', async () => {
  assert.equal(await condenseText('قصير', 'ar', 50), null);
});

// ===== fitSegmentWithRephrase (stubs, no ffmpeg) =====
function harness({ durations, condenseOut }) {
  const calls = { synth: [], condense: [], fit: 0 };
  let n = 0;
  return {
    calls,
    opts: {
      probe: async () => durations[Math.min(n, durations.length - 1)],
      synth: async (line) => { calls.synth.push(line); n++; },
      condense: async (text, lang, max) => { calls.condense.push(max); return condenseOut.shift() ?? null; },
      fit: async () => { calls.fit++; return { action: 'ok', trimmed: false }; },
    },
  };
}

test('fitSegmentWithRephrase: overflow → إعادة صياغة + إعادة توليد ثم ملاءمة', async () => {
  const h = harness({ durations: [8, 3], condenseOut: ['نص أقصر'] });
  const r = await fitSegmentWithRephrase({ text: 'نص طويل جدًا جدًا جدًا', lang: 'ar', slotSec: 3, rawPath: 'r', outPath: 'o', ...h.opts });
  assert.equal(r.text, 'نص أقصر');
  assert.equal(r.rephrased, 1);
  assert.deepEqual(h.calls.synth, ['نص أقصر']);
  assert.equal(h.calls.fit, 1);
  // maxChars مشتق من نسبة التجاوز: floor(len / ratio * 0.9)
  const len = 'نص طويل جدًا جدًا جدًا'.length;
  assert.equal(h.calls.condense[0], Math.floor((len / (8 / 3)) * 0.9));
});

test('fitSegmentWithRephrase: محاولتان كحد أقصى ثم atempo/قص', async () => {
  const h = harness({ durations: [12, 10, 9], condenseOut: ['أقصر قليلًا جدًا', 'أقصر'] });
  const r = await fitSegmentWithRephrase({ text: 'نص طويل جدًا جدًا جدًا جدًا', lang: 'ar', slotSec: 3, rawPath: 'r', outPath: 'o', ...h.opts });
  assert.equal(r.rephrased, 2);
  assert.equal(h.calls.condense.length, 2);
  assert.equal(h.calls.fit, 1);
});

test('fitSegmentWithRephrase: لا تجاوز → لا إعادة صياغة', async () => {
  const h = harness({ durations: [3], condenseOut: ['x'] });
  const r = await fitSegmentWithRephrase({ text: 'نص', lang: 'ar', slotSec: 3, rawPath: 'r', outPath: 'o', ...h.opts });
  assert.equal(r.rephrased, 0);
  assert.equal(h.calls.condense.length, 0);
  assert.equal(h.calls.fit, 1);
});

test('fitSegmentWithRephrase: فشل condense لا يُسقط المقطع', async () => {
  const h = harness({ durations: [9], condenseOut: [] });
  h.opts.condense = async () => { throw new Error('boom'); };
  const r = await fitSegmentWithRephrase({ text: 'نص طويل', lang: 'ar', slotSec: 3, rawPath: 'r', outPath: 'o', ...h.opts });
  assert.equal(r.rephrased, 0);
  assert.equal(h.calls.fit, 1);
});
