// Walking guide: the challenge's own example, built for real.
//
//   "Instead of 'Navigation alert', the phone communicates
//    direction + urgency + distance + confirmation."
//
// The user saves a place (a bus stop, a hostel gate). Later the phone turns
// its GPS position and compass heading into Sparsh nav messages: which way to
// turn, roughly how far, how urgent, and it waits for the user to confirm each
// cue with a tap. An unconfirmed cue is repeated with higher urgency.
//
// Everything here is pure: positions, headings and clocks come in as numbers,
// so the whole guide is tested without GPS.

import type { Direction, Distance, NavMessage, Urgency } from './types';

export interface GeoPoint {
  lat: number;
  lon: number;
}

export interface Fix extends GeoPoint {
  /** Horizontal accuracy reported by the platform, metres. */
  accuracyM: number;
  /** ms, any clock, increasing. */
  t: number;
}

export type HeadingSource = 'compass' | 'gps-course' | 'none';

export interface Heading {
  /** Degrees clockwise from north, 0 to 360. */
  deg: number;
  source: HeadingSource;
}

const EARTH_M = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** Great-circle distance in metres. */
export function distanceM(a: GeoPoint, b: GeoPoint): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from a to b, degrees clockwise from north, 0 to 360. */
export function bearingDeg(a: GeoPoint, b: GeoPoint): number {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Signed turn from heading to bearing, -180 (left) to 180 (right). */
export function turnDeg(headingDeg: number, bearing: number): number {
  let d = (bearing - headingDeg) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/** Move a point by metres along a bearing (used by the simulator and tests). */
export function offset(p: GeoPoint, bearing: number, metres: number): GeoPoint {
  const d = metres / EARTH_M;
  const b = rad(bearing);
  const lat1 = rad(p.lat);
  const lon1 = rad(p.lon);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lon2 = lon1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return { lat: deg(lat2), lon: ((deg(lon2) + 540) % 360) - 180 };
}

export const GUIDE = {
  /** Within this many metres the place counts as reached (widened by poor GPS, up to ARRIVE_MAX_M). */
  ARRIVE_M: 10,
  ARRIVE_MAX_M: 25,
  NEAR_M: 30,
  MID_M: 150,
  /** Within this turn the user is going the right way. */
  STRAIGHT_DEG: 30,
  /** Beyond this turn the user is walking away. */
  BACK_DEG: 135,
  /** A direction only changes after the angle passes its border by this much. */
  HYSTERESIS_DEG: 12,
  /**
   * A fix worse than this is not used for a cue. Measured on a realme GT 7T
   * indoors: a phone lying still got 38 m fixes and drifted 30 m from the spot
   * it was saved at, which would have meant "turn left" cues for no reason.
   */
  MAX_ACCURACY_M: 30,
  /** A place is only saved from a fix at least this good. */
  SAVE_MAX_ACCURACY_M: 30,
  /** An unconfirmed cue is played again after this long, one step more urgent. */
  CONFIRM_MS: 12_000,
  /** A confirmed, unchanged cue is still refreshed this often. */
  REFRESH_MS: 45_000,
} as const;

export interface GuideReading {
  distanceM: number;
  bearingDeg: number;
  /** Null when no heading is known: then only distance and "arrive" are given. */
  turnDeg: number | null;
  arrived: boolean;
  message: NavMessage;
}

function distanceClass(m: number): Distance {
  if (m <= GUIDE.NEAR_M) return 'near';
  if (m <= GUIDE.MID_M) return 'mid';
  return 'far';
}

function directionFor(turn: number, previous: Direction | null): Direction {
  const a = Math.abs(turn);
  const h = GUIDE.HYSTERESIS_DEG;
  // Keep the previous answer while the angle is still near its border, so the
  // phone does not flip between two cues every step.
  if (previous === 'straight' && a <= GUIDE.STRAIGHT_DEG + h) return 'straight';
  if (previous === 'back' && a >= GUIDE.BACK_DEG - h) return 'back';
  if ((previous === 'left' || previous === 'right') && a > GUIDE.STRAIGHT_DEG - h && a < GUIDE.BACK_DEG + h) {
    return turn < 0 ? 'left' : 'right';
  }
  if (a <= GUIDE.STRAIGHT_DEG) return 'straight';
  if (a >= GUIDE.BACK_DEG) return 'back';
  return turn < 0 ? 'left' : 'right';
}

/** How much the user has to act: walking away is urgent, going straight is not. */
function urgencyFor(direction: Direction): Urgency {
  if (direction === 'back' || direction === 'arrive') return 'high';
  if (direction === 'straight') return 'low';
  return 'normal';
}

/** One reading: where the place is from here, as a Sparsh nav message. */
export function guideReading(here: Fix, target: GeoPoint, heading: Heading | null, previous: Direction | null = null): GuideReading {
  const d = distanceM(here, target);
  const b = bearingDeg(here, target);
  const arriveM = Math.min(GUIDE.ARRIVE_MAX_M, Math.max(GUIDE.ARRIVE_M, here.accuracyM));
  if (d <= arriveM) {
    return { distanceM: d, bearingDeg: b, turnDeg: null, arrived: true, message: { type: 'nav', direction: 'arrive', urgency: 'high' } };
  }
  const turn = heading && heading.source !== 'none' ? turnDeg(heading.deg, b) : null;
  // Without a heading the phone cannot say which way; it says "straight" with
  // the distance only, and the UI explains that the compass is missing.
  const direction = turn === null ? 'straight' : directionFor(turn, previous === 'arrive' ? null : previous);
  return {
    distanceM: d,
    bearingDeg: b,
    turnDeg: turn,
    arrived: false,
    message: { type: 'nav', direction, distance: distanceClass(d), urgency: urgencyFor(direction) },
  };
}

const URGENCY_UP: Record<Urgency, Urgency> = { low: 'normal', normal: 'high', high: 'high' };

export function sameCue(a: NavMessage | null, b: NavMessage | null): boolean {
  if (!a || !b) return false;
  return a.direction === b.direction && (a.distance ?? null) === (b.distance ?? null);
}

export interface Cue {
  at: number;
  message: NavMessage;
  /** Why it was played: first cue, the cue changed, not confirmed, refresh. */
  reason: 'start' | 'changed' | 'unconfirmed' | 'refresh';
  distanceM: number;
  confirmedAt: number | null;
}

export interface GuideState {
  cues: Cue[];
  /** Direction of the last reading, for hysteresis. */
  lastDirection: Direction | null;
  arrived: boolean;
}

export function newGuide(): GuideState {
  return { cues: [], lastDirection: null, arrived: false };
}

/**
 * How long to wait before repeating an unconfirmed cue: 12 s, then 24 s, then
 * 48 s..., never longer than the refresh time. A user who cannot answer is
 * reminded, not buzzed every few seconds.
 */
function unconfirmedWait(cues: Cue[]): number {
  let repeats = 0;
  for (let i = cues.length - 1; i >= 0 && cues[i]!.reason === 'unconfirmed'; i--) repeats++;
  return Math.min(GUIDE.REFRESH_MS, GUIDE.CONFIRM_MS * 2 ** repeats);
}

/**
 * Feed one reading. Returns the new state and the cue to play now, if any.
 * Rules: play when the cue changes; play again, one step more urgent, when the
 * last cue was not confirmed in time; refresh a confirmed cue now and then.
 */
export function stepGuide(state: GuideState, reading: GuideReading, now: number): { state: GuideState; play: Cue | null } {
  const next: GuideState = { ...state, lastDirection: reading.message.direction };
  if (state.arrived) return { state: next, play: null };
  const last = state.cues[state.cues.length - 1] ?? null;
  let reason: Cue['reason'] | null = null;
  let message = reading.message;

  if (!last) reason = 'start';
  else if (!sameCue(last.message, message)) reason = 'changed';
  else if (last.confirmedAt === null && now - last.at >= unconfirmedWait(state.cues)) {
    reason = 'unconfirmed';
    message = { ...message, urgency: URGENCY_UP[last.message.urgency ?? 'normal'] };
  } else if (last.confirmedAt !== null && now - last.at >= GUIDE.REFRESH_MS) reason = 'refresh';

  if (!reason) return { state: next, play: null };
  const cue: Cue = { at: now, message, reason, distanceM: reading.distanceM, confirmedAt: null };
  return { state: { ...next, cues: [...state.cues, cue], arrived: reading.arrived }, play: cue };
}

/** The user tapped "Got it": confirm the newest cue. */
export function confirmCue(state: GuideState, now: number): GuideState {
  const i = state.cues.length - 1;
  const last = state.cues[i];
  if (!last || last.confirmedAt !== null) return state;
  const cues = state.cues.slice();
  cues[i] = { ...last, confirmedAt: now };
  return { ...state, cues };
}

export interface TripSummary {
  cues: number;
  confirmed: number;
  /** Median time from a cue to its confirmation, ms. Null with no confirmations. */
  medianConfirmMs: number | null;
  repeatedUnconfirmed: number;
  arrived: boolean;
}

export function summarizeTrip(state: GuideState): TripSummary {
  const waits = state.cues
    .filter((c) => c.confirmedAt !== null)
    .map((c) => (c.confirmedAt as number) - c.at)
    .sort((a, b) => a - b);
  const mid = waits.length ? (waits.length % 2 ? waits[(waits.length - 1) / 2]! : (waits[waits.length / 2 - 1]! + waits[waits.length / 2]!) / 2) : null;
  return {
    cues: state.cues.length,
    confirmed: waits.length,
    medianConfirmMs: mid,
    repeatedUnconfirmed: state.cues.filter((c) => c.reason === 'unconfirmed').length,
    arrived: state.arrived,
  };
}

/** Compass heading from a deviceorientationabsolute alpha (phone flat, screen up). */
export function headingFromAlpha(alpha: number): number {
  return (360 - alpha + 360) % 360;
}

/** Course over ground from two fixes, when the user has moved far enough for it to mean something. */
export function courseFrom(a: Fix, b: Fix, minMetres = 5): number | null {
  const d = distanceM(a, b);
  if (d < Math.max(minMetres, (a.accuracyM + b.accuracyM) / 4)) return null;
  return bearingDeg(a, b);
}

export interface SimStep {
  fix: Fix;
  heading: Heading;
}

/**
 * A scripted walk for the "simulated walk" button and the tests: start 120 m
 * from the place, walk the wrong way for a while, turn, and walk to it.
 * Labelled as simulated everywhere it is shown.
 */
export function simulatedWalk(target: GeoPoint, stepMs = 1000): SimStep[] {
  const steps: SimStep[] = [];
  let p = offset(target, 200, 120); // 120 m south-south-west of the place
  let t = 0;
  const walk = (bearing: number, metres: number, perStep = 1.4) => {
    const n = Math.round(metres / perStep);
    for (let i = 0; i < n; i++) {
      p = offset(p, bearing, perStep);
      t += stepMs;
      steps.push({ fix: { ...p, accuracyM: 6, t }, heading: { deg: bearing, source: 'compass' } });
    }
  };
  walk(200, 20); // the wrong way, away from the place
  walk(290, 14); // a side street: the place is now to the right
  for (let guard = 0; guard < 400 && distanceM(p, target) > 4; guard++) {
    walk(bearingDeg(p, target), 1.4);
  }
  return steps;
}
