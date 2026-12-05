// The blind recognition study, as data.
//
// Each participant does two conditions: the Sparsh code ("bar5") and a naive
// baseline that simply counts pulses ("count"). In each condition they train
// on ten two-digit values with feedback, then are tested without feedback on
// twelve values: six they trained on and six they have never felt.
//
// The ten training values use every digit once in the tens place and once in
// the ones place. So a held-out value is made only of digits the participant
// knows, in a combination they have not met. Getting it right shows they
// learned the rule, not a list.

import type { CodebookId } from './types';

/** Tens/ones pairs: each digit 0-9 appears exactly once in each position. */
export const TRAIN_VALUES: number[] = [5, 17, 29, 31, 46, 50, 63, 78, 82, 94];

export const TEST_SEEN = 6;
export const TEST_HELD_OUT = 6;

export interface StudyItem {
  condition: CodebookId;
  phase: 'train' | 'test';
  index: number;
  target: number;
  heldOut: boolean;
}

export interface StudyPlan {
  participant: string;
  seed: number;
  /** Order of the two conditions, counterbalanced across participants. */
  order: CodebookId[];
  items: StudyItem[];
}

/** Small seeded random generator, so a plan can be reproduced from its seed. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: T[], random: () => number): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Stable number from a participant code, so "P07" always gets the same plan. */
export function seedFrom(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Build the full plan for one participant. `orderIndex` decides which
 * condition comes first: even starts with Sparsh, odd with the baseline.
 */
export function makePlan(participant: string, orderIndex: number): StudyPlan {
  const seed = seedFrom(participant);
  const random = mulberry32(seed);
  const order: CodebookId[] = orderIndex % 2 === 0 ? ['bar5', 'count'] : ['count', 'bar5'];
  const trained = new Set(TRAIN_VALUES);
  const neverTrained = Array.from({ length: 100 }, (_, n) => n).filter((n) => !trained.has(n));

  const items: StudyItem[] = [];
  for (const condition of order) {
    shuffle(TRAIN_VALUES, random).forEach((target, index) => {
      items.push({ condition, phase: 'train', index, target, heldOut: false });
    });
    const seen = shuffle(TRAIN_VALUES, random).slice(0, TEST_SEEN);
    const fresh = shuffle(neverTrained, random).slice(0, TEST_HELD_OUT);
    const test = shuffle(
      [...seen.map((target) => ({ target, heldOut: false })), ...fresh.map((target) => ({ target, heldOut: true }))],
      random,
    );
    test.forEach((t, index) => items.push({ condition, phase: 'test', index, ...t }));
  }
  return { participant, seed, order, items };
}

/** The message played for a study value: a battery level, always two digits. */
export function studyMessage(target: number): { type: 'battery'; value: number } {
  return { type: 'battery', value: target };
}
