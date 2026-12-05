// The ambiguity check: the part of the compiler that refuses a bad codebook.
//
// A codebook is refused when any of these holds:
//
//   1. Two glyphs that can appear in the same slot are identical.
//   2. A glyph makes the user count more than four equal pulses in a row.
//      Telling four from five by feel is easy, nine from ten is not, so no
//      meaning may hang on a long count. This is the rule the Sparsh digits
//      are built on, and the rule the naive "count the pulses" code breaks.
//   3. Two glyphs of a slot differ by less than one pulse this motor can
//      render, or the timing itself is outside what the motor can do.
//
// The check also reports how far apart each pair is on a rendered timeline, so
// the app can show the closest pairs and suggest them for practice.
//
// These are design rules, not measured perceptual constants. The user study is
// what measures real confusions.

import { slotAlphabets } from './codebook';
import { glyphSegments } from './compile';
import type { CodebookId, DeviceProfile, Glyph, TimingProfile } from './types';

const STEP_MS = 10;

/** On/off timeline of one glyph, sampled every 10 ms. */
export function timeline(glyph: Glyph, timing: TimingProfile): boolean[] {
  const out: boolean[] = [];
  for (const seg of glyphSegments(glyph, timing, 0, () => 255)) {
    const steps = Math.round(seg.ms / STEP_MS);
    for (let i = 0; i < steps; i++) out.push(seg.on);
  }
  return out;
}

export interface PairDistance {
  /** Share of the longer glyph's duration in which the two differ, 0 to 1. */
  distance: number;
  /** Total time in which the two differ, in ms. */
  differingMs: number;
}

export function glyphDistance(a: Glyph, b: Glyph, timing: TimingProfile): PairDistance {
  const ta = timeline(a, timing);
  const tb = timeline(b, timing);
  const length = Math.max(ta.length, tb.length);
  let differing = 0;
  for (let i = 0; i < length; i++) {
    if ((ta[i] ?? false) !== (tb[i] ?? false)) differing++;
  }
  return { distance: length === 0 ? 0 : differing / length, differingMs: differing * STEP_MS };
}

export interface Issue {
  kind: 'pair' | 'run' | 'timing';
  slot?: string;
  a?: string;
  b?: string;
  glyphA?: Glyph;
  glyphB?: Glyph;
  distance?: number;
  message: string;
}

export interface CodebookReport {
  ok: boolean;
  pairsChecked: number;
  issues: Issue[];
  /** The closest pair on the rendered timeline, to show where the margin is thinnest. */
  weakest: { slot: string; a: string; b: string; distance: number } | null;
  /** Longest run of equal pulses anywhere in the codebook. */
  longestRun: number;
}

/** Nobody should have to count past four equal pulses. */
export const MAX_RUN = 4;

/** Length of the longest run of equal pulses in a glyph. */
export function longestRun(glyph: Glyph): number {
  let best = 0;
  let run = 0;
  for (let i = 0; i < glyph.length; i++) {
    run = glyph[i] === glyph[i - 1] ? run + 1 : 1;
    best = Math.max(best, run);
  }
  return best;
}

/**
 * Check every glyph and every pair of glyphs that share a slot, plus the
 * timing itself, against the rules above and against what the device can render.
 */
export function checkCodebook(
  codebook: CodebookId,
  timing: TimingProfile,
  device: DeviceProfile,
  alphabets: Record<string, Record<string, Glyph>> = slotAlphabets(codebook),
): CodebookReport {
  const issues: Issue[] = [];

  if (timing.unit < device.minPulseMs) {
    issues.push({
      kind: 'timing',
      message: `Short pulse is ${timing.unit} ms but this motor needs at least ${device.minPulseMs} ms.`,
    });
  }
  if (timing.intraGap < device.minGapMs) {
    issues.push({
      kind: 'timing',
      message: `Gap between pulses is ${timing.intraGap} ms but this motor needs at least ${device.minGapMs} ms.`,
    });
  }
  if (timing.longRatio < 2) {
    issues.push({ kind: 'timing', message: 'A long pulse must be at least twice a short pulse.' });
  }

  let pairsChecked = 0;
  let worstRun = 0;
  let weakest: CodebookReport['weakest'] = null;
  for (const [slot, table] of Object.entries(alphabets)) {
    const keys = Object.keys(table);
    for (const a of keys) {
      const run = longestRun(table[a]!);
      worstRun = Math.max(worstRun, run);
      if (run > MAX_RUN) {
        issues.push({
          kind: 'run',
          slot,
          a,
          glyphA: table[a]!,
          message: `${slot}: "${a}" needs ${run} equal pulses in a row to be counted (limit is ${MAX_RUN}).`,
        });
      }
    }
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        const a = keys[i]!;
        const b = keys[j]!;
        const glyphA = table[a]!;
        const glyphB = table[b]!;
        pairsChecked++;
        if (glyphA === glyphB) {
          issues.push({ kind: 'pair', slot, a, b, glyphA, glyphB, distance: 0, message: `${slot}: "${a}" and "${b}" use the same pattern.` });
          continue;
        }
        const { distance, differingMs } = glyphDistance(glyphA, glyphB, timing);
        if (differingMs < device.minPulseMs) {
          issues.push({
            kind: 'pair',
            slot,
            a,
            b,
            glyphA,
            glyphB,
            distance,
            message: `${slot}: "${a}" and "${b}" differ by only ${differingMs} ms, less than one pulse on this motor.`,
          });
        }
        if (!weakest || distance < weakest.distance) weakest = { slot, a, b, distance };
      }
    }
  }
  return { ok: issues.length === 0, pairsChecked, issues, weakest, longestRun: worstRun };
}
