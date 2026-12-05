// Everything the app remembers lives on the phone, in localStorage.
// Nothing is sent anywhere. Reads and writes are wrapped because storage can
// be blocked (private windows) and the app must still work without it.

import { defaultProfile } from '../engine';
import type { LearnerProfile, StudyPlan, Trial } from '../engine';

const KEYS = {
  profile: 'sparsh.profile.v1',
  trials: 'sparsh.trials.v1',
  session: 'sparsh.session.v1',
  settings: 'sparsh.settings.v1',
  link: 'sparsh.link.v1',
  places: 'sparsh.places.v1',
  trips: 'sparsh.trips.v1',
} as const;

function read<T>(key: string): T | null {
  try {
    const text = localStorage.getItem(key);
    return text === null ? null : (JSON.parse(text) as T);
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable: keep working in memory */
  }
}

function remove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

export function loadProfile(): LearnerProfile {
  // Merge over the defaults so a profile saved by an older build still loads.
  return { ...defaultProfile(), ...(read<Partial<LearnerProfile>>(KEYS.profile) ?? {}) };
}

export function saveProfile(profile: LearnerProfile): void {
  write(KEYS.profile, profile);
}

export function loadTrials(): Trial[] {
  const trials = read<Trial[]>(KEYS.trials);
  return Array.isArray(trials) ? trials : [];
}

export function saveTrials(trials: Trial[]): void {
  write(KEYS.trials, trials);
}

export interface StudySession {
  plan: StudyPlan;
  /** Index of the next item to run. */
  cursor: number;
}

export function loadSession(): StudySession | null {
  const session = read<StudySession>(KEYS.session);
  return session && session.plan && Array.isArray(session.plan.items) ? session : null;
}

export function saveSession(session: StudySession | null): void {
  if (session) write(KEYS.session, session);
  else remove(KEYS.session);
}

export interface Settings {
  /** Beep the rhythm as well. For screens without a motor; keep off in the study. */
  sound: boolean;
  /** Minimum pulse the user set by hand after testing their motor, or null for automatic. */
  minPulseMs: number | null;
}

export function loadSettings(): Settings {
  return { sound: false, minPulseMs: null, ...(read<Partial<Settings>>(KEYS.settings) ?? {}) };
}

export function saveSettings(settings: Settings): void {
  write(KEYS.settings, settings);
}

/** One table-link probe run: how many of the known test bits were read wrong. */
export interface LinkRun {
  at: string;
  symbolMs: number;
  bits: number;
  errors: number;
  ber: number;
  bitsPerSecond: number;
  synced: boolean;
  snr: number;
  sampleRate: number;
  surface: string;
  distanceCm: string;
  /** Only "sensor" runs are measurements. "simulated" is the software table model, "replay" an injected recording. */
  source: 'sensor' | 'simulated' | 'replay';
}

export function loadLinkRuns(): LinkRun[] {
  const runs = read<LinkRun[]>(KEYS.link);
  return Array.isArray(runs) ? runs : [];
}

export function saveLinkRuns(runs: LinkRun[]): void {
  write(KEYS.link, runs);
}

/** A place the user saved to be guided back to. Stays on the phone. */
export interface Place {
  id: string;
  name: string;
  lat: number;
  lon: number;
  accuracyM: number;
  at: string;
}

export function loadPlaces(): Place[] {
  const places = read<Place[]>(KEYS.places);
  return Array.isArray(places) ? places : [];
}

export function savePlaces(places: Place[]): void {
  write(KEYS.places, places);
}

/** One guided walk. Only "gps" trips are real; "simulated" is the scripted walk. */
export interface Trip {
  at: string;
  place: string;
  source: 'gps' | 'simulated';
  startDistanceM: number;
  finalDistanceM: number;
  durationS: number;
  cues: number;
  confirmed: number;
  medianConfirmMs: number | null;
  repeatedUnconfirmed: number;
  arrived: boolean;
}

export function loadTrips(): Trip[] {
  const trips = read<Trip[]>(KEYS.trips);
  return Array.isArray(trips) ? trips : [];
}

export function saveTrips(trips: Trip[]): void {
  write(KEYS.trips, trips);
}
