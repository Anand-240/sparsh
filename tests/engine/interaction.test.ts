import { describe, expect, it } from 'vitest';
import {
  APP_SCHEME,
  DEFAULT_DEVICE,
  HapticError,
  REPLIES,
  REPLY,
  TRAIN_VALUES,
  UNIT_MAX,
  calibrateLongFrom,
  checkCodebook,
  compareGlyphs,
  decodeReply,
  decodeTappedNumber,
  defaultProfile,
  digitGlyph,
  formatProportion,
  makePlan,
  mulberry32,
  parseCsv,
  parseLink,
  proportion,
  recentAccuracy,
  recordOutcome,
  resolveTiming,
  summarize,
  tapsToGlyphs,
  toCsv,
  toLink,
  toShorthand,
} from '../../src/engine';
import type { Glyph, LearnerProfile, Outcome, Tap, Trial } from '../../src/engine';

/** Simulate a person tapping glyphs, with some unevenness. */
function tapOut(glyphs: Glyph[], random: () => number = () => 0.5): Tap[] {
  const taps: Tap[] = [];
  let t = 1000;
  for (const glyph of glyphs) {
    for (const p of glyph) {
      const base = p === 'L' ? 520 : 120;
      const duration = base * (0.8 + random() * 0.4);
      taps.push({ down: t, up: t + duration });
      t += duration + 150 + random() * 80;
    }
    t += 900;
  }
  return taps;
}

describe('tap reading', () => {
  it('reads every reply from uneven human taps', () => {
    const random = mulberry32(3);
    for (let round = 0; round < 50; round++) {
      for (const value of REPLIES) {
        const reading = decodeReply(tapOut([REPLY[value]], random));
        expect(reading.reply).toEqual({ type: 'reply', value });
        expect(reading.confidence).toBeGreaterThan(0.3);
      }
    }
  });

  it('returns no reply for a rhythm that means nothing', () => {
    expect(decodeReply(tapOut(['LSLS'])).reply).toBeNull();
    expect(decodeReply(tapOut(['LSLS'])).confidence).toBe(0);
    expect(decodeReply([]).reply).toBeNull();
  });

  it('reports low confidence when a press sits near the border', () => {
    const sure = decodeReply([{ down: 0, up: 100 }, { down: 300, up: 400 }]);
    const unsure = decodeReply([{ down: 0, up: 100 }, { down: 300, up: 570 }]);
    expect(sure.reply?.value).toBe('ack');
    expect(unsure.confidence).toBeLessThan(sure.confidence);
    expect(unsure.confidence).toBeLessThan(0.2);
  });

  it('reads tapped numbers digit by digit', () => {
    const random = mulberry32(9);
    for (const value of [0, 7, 42, 73, 105, 999]) {
      const glyphs = String(value).split('').map((d) => digitGlyph(Number(d)));
      expect(decodeTappedNumber(tapOut(glyphs, random)).value).toBe(value);
    }
    expect(decodeTappedNumber(tapOut(['SL'])).value).toBeNull();
    expect(decodeTappedNumber(tapOut(['S', 'S', 'S', 'S'])).value).toBeNull();
  });

  it('ignores impossible presses and sorts by time', () => {
    const reading = tapsToGlyphs([
      { down: 500, up: 600 },
      { down: 0, up: 400 },
      { down: 900, up: 900 },
    ]);
    expect(reading.glyphs).toEqual(['LS']);
  });

  it('calibrates the long/short border to the person', () => {
    expect(calibrateLongFrom([100, 120, 110], [600, 640, 620])).toBeGreaterThan(200);
    expect(calibrateLongFrom([100, 120, 110], [600, 640, 620])).toBeLessThan(320);
    // Samples that are not clearly apart fall back to the default.
    expect(calibrateLongFrom([200], [250])).toBe(280);
    expect(calibrateLongFrom([], [500])).toBe(280);
    // A slow tapper gets a higher border and is then read correctly.
    const border = calibrateLongFrom([300, 320], [1100, 1200]);
    const slowAck: Tap[] = [{ down: 0, up: 310 }, { down: 700, up: 1010 }];
    expect(decodeReply(slowAck).reply?.value).not.toBe('ack');
    expect(decodeReply(slowAck, { longFromMs: border }).reply?.value).toBe('ack');
  });
});

describe('links', () => {
  it('reads the short form', () => {
    expect(parseLink('hapticlang://play?m=battery:73')).toMatchObject({ type: 'battery', value: 73 });
    expect(parseLink('hapticlang://play?m=time:14:35')).toMatchObject({ type: 'time', hour: 2, minute: 35 });
    expect(parseLink('hapticlang://play?m=nav:left:near&u=high')).toMatchObject({
      type: 'nav',
      direction: 'left',
      distance: 'near',
      urgency: 'high',
    });
    expect(parseLink('hapticlang://play?m=nav:arrive')).toMatchObject({ direction: 'arrive' });
    expect(parseLink('hapticlang://play?m=battery:73&d=coarse')).toMatchObject({ value: 70, detail: 'coarse' });
    expect(parseLink('battery:5')).toMatchObject({ type: 'battery', value: 5 });
    expect(parseLink('  NUMBER:42  ')).toMatchObject({ type: 'number', value: 42 });
  });

  it('reads web playground links and JSON payloads', () => {
    expect(parseLink('https://example.org/sparsh/?m=battery:12')).toMatchObject({ value: 12 });
    expect(parseLink('https://example.org/sparsh/#/play?m=battery:12&u=n')).toMatchObject({ urgency: 'normal' });
    const json = JSON.stringify({ type: 'number', value: 321 });
    expect(parseLink(`hapticlang://play?m=${encodeURIComponent(json)}`)).toMatchObject({ value: 321 });
    const b64 = btoa(json).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(parseLink(`hapticlang://play?m=${b64}`)).toMatchObject({ value: 321 });
  });

  it('round-trips every kind of message through a link', () => {
    const messages = [
      { type: 'battery', value: 0 },
      { type: 'battery', value: 100, urgency: 'high' },
      { type: 'battery', value: 40, detail: 'coarse' },
      { type: 'time', hour: 23, minute: 59 },
      { type: 'time', hour: 9, minute: 40, detail: 'coarse', urgency: 'normal' },
      { type: 'number', value: 999 },
      { type: 'nav', direction: 'back', distance: 'far', urgency: 'normal' },
      { type: 'nav', direction: 'arrive' },
    ];
    for (const m of messages) {
      const link = toLink(m);
      expect(link.startsWith(APP_SCHEME)).toBe(true);
      expect(toLink(parseLink(link))).toBe(link);
      expect(toShorthand(parseLink(link))).toBe(toShorthand(m));
    }
    expect(toLink({ type: 'battery', value: 5 }, 'https://example.org/app/')).toBe(
      'https://example.org/app/?m=battery:5',
    );
  });

  it('treats every link as untrusted and fails only with HapticError', () => {
    const bad = [
      '',
      'hapticlang://play',
      'hapticlang://play?m=',
      'hapticlang://play?m=battery',
      'hapticlang://play?m=battery:abc',
      'hapticlang://play?m=battery:9999',
      'hapticlang://play?m=battery:101',
      'hapticlang://play?m=time:25:00',
      'hapticlang://play?m=nav:up:near',
      'hapticlang://play?m=sms:hello',
      'hapticlang://play?m=battery:5&u=panic',
      'hapticlang://play?m=battery:5&d=vague',
      'hapticlang://play?m=%7Bnot json',
      'hapticlang://play?m=%E0%A4%A',
      'hapticlang://play?m=eyJ!!!!',
      'hapticlang://play?m=eyJub3RqcyI',
      'hapticlang://play?m=' + encodeURIComponent('{"type":"battery","value":"<script>"}'),
      'hapticlang://play?m=' + encodeURIComponent('{"__proto__":{"type":"battery"},"value":5}'),
      'hapticlang://play?m=' + encodeURIComponent('null'),
      'hapticlang://play?m=' + encodeURIComponent('[1,2]'),
      'battery:5' + 'x'.repeat(3000),
    ];
    for (const link of bad) expect(() => parseLink(link), link.slice(0, 60)).toThrow(HapticError);
  });
});

describe('personalisation', () => {
  const right: Outcome = { correct: true, countErrors: 0, lengthErrors: 0 };
  const wrong: Outcome = { correct: false, countErrors: 0, lengthErrors: 0 };

  function feed(profile: LearnerProfile, outcomes: Outcome[]) {
    const changes: string[] = [];
    let p = profile;
    for (const o of outcomes) {
      const step = recordOutcome(p, o, DEFAULT_DEVICE);
      p = step.profile;
      changes.push(...step.changes);
    }
    return { profile: p, changes };
  }

  it('sorts mistakes into counting errors and length errors', () => {
    expect(compareGlyphs(['SSS'], ['SSSS'])).toEqual({ correct: false, countErrors: 1, lengthErrors: 0 });
    expect(compareGlyphs(['LS'], ['SS'])).toEqual({ correct: false, countErrors: 0, lengthErrors: 1 });
    expect(compareGlyphs(['LS', 'SS'], ['LS', 'SS'])).toEqual({ correct: true, countErrors: 0, lengthErrors: 0 });
    expect(compareGlyphs(['LS'], ['LS', 'S']).correct).toBe(false);
  });

  it('slows down after a run of wrong answers', () => {
    const start = defaultProfile();
    const { profile, changes } = feed(start, Array(8).fill(wrong));
    expect(profile.unit).toBe(start.unit + 20);
    expect(changes.join(' ')).toMatch(/Slowed down/);
  });

  it('speeds up after a clean run, but never below the motor limit', () => {
    const start = defaultProfile();
    const { profile } = feed(start, Array(8).fill(right));
    expect(profile.unit).toBe(start.unit - 10);
    const long = feed(start, Array(400).fill(right)).profile;
    expect(long.unit).toBe(120);
    const slowMotor = { ...DEFAULT_DEVICE, minPulseMs: 150 };
    let p = start;
    for (let i = 0; i < 400; i++) p = recordOutcome(p, right, slowMotor).profile;
    expect(p.unit).toBe(150);
  });

  it('does not change tempo on mixed results', () => {
    const start = defaultProfile();
    const mixed = [right, right, wrong, right, right, wrong, right, right];
    expect(feed(start, mixed).profile.unit).toBe(start.unit);
  });

  it('never slows beyond the maximum', () => {
    const { profile } = feed(defaultProfile(), Array(400).fill(wrong));
    expect(profile.unit).toBe(UNIT_MAX);
  });

  it('turns on pair chunking when pulse counts are mixed up', () => {
    const miss: Outcome = { correct: false, countErrors: 1, lengthErrors: 0 };
    const { profile, changes } = feed(defaultProfile(), [miss, right, miss, right, miss]);
    expect(profile.group).toBe(true);
    expect(changes.join(' ')).toMatch(/chunked in pairs/);
    // The same bad patch must not fire a second time.
    expect(feed(profile, [right]).changes).toEqual([]);
  });

  it('stretches the long pulse when short and long are mixed up', () => {
    const miss: Outcome = { correct: false, countErrors: 0, lengthErrors: 1 };
    const { profile } = feed(defaultProfile(), [miss, miss, miss]);
    expect(profile.longRatio).toBe(3.5);
    const more = feed(profile, [miss, miss, miss, miss, miss, miss, miss, miss, miss]).profile;
    expect(more.longRatio).toBe(3.5);
  });

  it('never resolves to timings the ambiguity check would refuse', () => {
    const devices = [DEFAULT_DEVICE, { ...DEFAULT_DEVICE, minPulseMs: 60, minGapMs: 80 }, { ...DEFAULT_DEVICE, minPulseMs: 180, minGapMs: 220 }];
    for (const device of devices) {
      for (const unit of [80, 100, 120, 140, 160, 200, 260]) {
        for (const longRatio of [2, 3, 3.5, 4]) {
          for (const group of [false, true]) {
            for (const environment of ['still', 'moving'] as const) {
              const profile = { ...defaultProfile(), unit, longRatio, group, environment };
              const timing = resolveTiming(profile, device);
              const report = checkCodebook('bar5', timing, device);
              expect(report.issues, `${device.minPulseMs}/${unit}/${longRatio}/${group}/${environment}`).toEqual([]);
            }
          }
        }
      }
    }
  });

  it('keeps hands off when auto-adapt is switched off', () => {
    const start = { ...defaultProfile(), autoAdapt: false };
    const { profile, changes } = feed(start, Array(20).fill(wrong));
    expect(profile.unit).toBe(start.unit);
    expect(changes).toEqual([]);
    expect(profile.recent.length).toBe(20);
  });

  it('keeps a bounded history and a readable log', () => {
    const { profile } = feed(defaultProfile(), Array(300).fill(wrong));
    expect(profile.recent.length).toBeLessThanOrEqual(40);
    expect(profile.log.length).toBeLessThanOrEqual(12);
    expect(recentAccuracy(profile)).toBe(0);
    expect(recentAccuracy(defaultProfile())).toBeNull();
  });

  it('adapts to the environment: longer, repeated pulses when moving', () => {
    const still = resolveTiming(defaultProfile(), DEFAULT_DEVICE);
    const moving = resolveTiming({ ...defaultProfile(), environment: 'moving' }, DEFAULT_DEVICE);
    expect(moving.unit).toBeGreaterThan(still.unit);
    expect(still.repeat).toBe(1);
    expect(moving.repeat).toBe(2);
  });
});

describe('study plan', () => {
  it('trains every digit exactly once in each position', () => {
    const tens = TRAIN_VALUES.map((v) => Math.floor(v / 10)).sort();
    const ones = TRAIN_VALUES.map((v) => v % 10).sort();
    expect(tens).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(ones).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('gives each condition 10 training and 12 test items, half of them held out', () => {
    const plan = makePlan('P01', 0);
    for (const condition of ['bar5', 'count'] as const) {
      const train = plan.items.filter((i) => i.condition === condition && i.phase === 'train');
      const test = plan.items.filter((i) => i.condition === condition && i.phase === 'test');
      expect(train.map((i) => i.target).sort((a, b) => a - b)).toEqual(TRAIN_VALUES);
      expect(test.length).toBe(12);
      expect(test.filter((i) => i.heldOut).length).toBe(6);
      for (const item of test) {
        expect(TRAIN_VALUES.includes(item.target)).toBe(!item.heldOut);
        expect(item.target).toBeGreaterThanOrEqual(0);
        expect(item.target).toBeLessThanOrEqual(99);
      }
      expect(new Set(test.map((i) => i.target)).size).toBe(12);
    }
  });

  it('is reproducible and counterbalanced', () => {
    expect(makePlan('P01', 0)).toEqual(makePlan('P01', 0));
    expect(makePlan('P01', 0).items).not.toEqual(makePlan('P02', 0).items);
    expect(makePlan('P01', 0).order).toEqual(['bar5', 'count']);
    expect(makePlan('P01', 1).order).toEqual(['count', 'bar5']);
  });
});

describe('statistics', () => {
  function trial(over: Partial<Trial>): Trial {
    return {
      participant: 'P01',
      condition: 'bar5',
      phase: 'test',
      index: 0,
      target: 73,
      heldOut: false,
      answer: 73,
      replays: 0,
      responseMs: 2000,
      patternMs: 4000,
      unitMs: 150,
      device: 'test',
      timestamp: '2026-12-02T10:00:00.000Z',
      ...over,
    };
  }

  it('computes the Wilson interval', () => {
    const x = proportion(8, 10);
    expect(x.p).toBeCloseTo(0.8);
    expect(x.low).toBeCloseTo(0.4902, 3);
    expect(x.high).toBeCloseTo(0.9433, 3);
    const all = proportion(12, 12);
    expect(all.high).toBe(1);
    expect(all.low).toBeLessThan(1);
    expect(all.low).toBeGreaterThan(0.7);
    expect(proportion(0, 0).p).toBeNull();
    expect(formatProportion(proportion(0, 0))).toBe('no data');
    expect(formatProportion(x)).toBe('80% (8/10, 95% CI 49-94%)');
  });

  it('round-trips trials through CSV, including awkward text', () => {
    const trials = [
      trial({ participant: 'P, "one"', device: 'Redmi\nNote' }),
      trial({ answer: null, heldOut: true, phase: 'train', index: 3 }),
    ];
    expect(parseCsv(toCsv(trials))[0]!.participant).toBe('P, "one"');
    expect(parseCsv(toCsv([trials[1]!]))).toEqual([trials[1]]);
    expect(() => parseCsv('a,b\n1,2\n')).toThrow(/missing/);
  });

  it('summarises accuracy by condition, seen versus held out, and per digit', () => {
    const trials: Trial[] = [
      trial({ target: 73, answer: 73 }),
      trial({ target: 46, answer: 47 }), // ones wrong
      trial({ target: 18, answer: 18, heldOut: true }),
      trial({ target: 92, answer: null, heldOut: true }), // gave up
      trial({ target: 50, answer: 50, phase: 'train' }),
      trial({ condition: 'count', target: 73, answer: 72, participant: 'P02' }),
    ];
    const [bar5, count] = summarize(trials);
    expect(bar5!.condition).toBe('bar5');
    expect(bar5!.participants).toBe(1);
    expect(bar5!.overall).toMatchObject({ k: 2, n: 4 });
    expect(bar5!.seen).toMatchObject({ k: 1, n: 2 });
    expect(bar5!.heldOut).toMatchObject({ k: 1, n: 2 });
    expect(bar5!.perDigit).toMatchObject({ k: 5, n: 8 });
    expect(bar5!.train).toMatchObject({ k: 1, n: 1 });
    expect(bar5!.confusion[6]![7]).toBe(1);
    expect(bar5!.confusion[7]![7]).toBe(1);
    expect(count!.overall).toMatchObject({ k: 0, n: 1 });
    expect(count!.perDigit).toMatchObject({ k: 1, n: 2 });
  });
});
