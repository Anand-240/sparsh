// The only file that knows how accelerometer samples reach the engine, and
// how a raw table-link waveform reaches a motor.
//
//   Android app  -> SparshSense Kotlin plugin (batches about every 100 ms, up to 200 Hz)
//   browser      -> devicemotion events (about 60 Hz)
//   anything else-> no sensing

import { registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import type { AccelSample } from '../engine';
import { isNativeApp } from './haptics';

interface NativeSenseInfo {
  available: boolean;
  name: string;
  vendor: string;
  minDelayUs: number;
  maxHz: number;
  resolution: number;
  maxRange: number;
}

interface SampleBatch {
  t: number[];
  x: number[];
  y: number[];
  z: number[];
}

export interface SparshSensePlugin {
  info(): Promise<NativeSenseInfo>;
  start(): Promise<void>;
  stop(): Promise<void>;
  addListener(event: 'samples', handler: (batch: SampleBatch) => void): Promise<PluginListenerHandle>;
  addListener(event: 'heading', handler: (h: { deg: number }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'theme', handler: (t: { dark: boolean }) => void): Promise<PluginListenerHandle>;
  startCompass(): Promise<void>;
  stopCompass(): Promise<void>;
  keepAwake(options: { on: boolean }): Promise<void>;
  theme(): Promise<{ dark: boolean }>;
}

interface RawHapticsPlugin {
  play(options: { timings: number[]; amplitudes: number[] }): Promise<void>;
}

const Native = registerPlugin<SparshSensePlugin>('SparshSense');

/** The one SparshSense proxy, shared with geo.ts (compass, keep awake). */
export const sparshSense = Native;

export interface SenseInfo {
  available: boolean;
  source: 'android' | 'web' | 'none';
  label: string;
  maxHz: number | null;
}

const WEB_HZ = 60;
// How long to wait for the first real browser sample before giving up.
const WEB_FIRST_SAMPLE_MS = 1500;

type MotionPermission = { requestPermission?: () => Promise<string> };

function hasDeviceMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.DeviceMotionEvent !== 'undefined';
}

/** Ask the platform what it can sense with. Never throws. */
export async function senseInfo(): Promise<SenseInfo> {
  try {
    if (isNativeApp()) {
      const i = await Native.info();
      if (!i.available) return { available: false, source: 'android', label: 'No accelerometer', maxHz: null };
      const maxHz = i.maxHz > 0 ? Math.round(i.maxHz) : null;
      const name = [i.name, i.vendor].filter(Boolean).join(', ') || 'Accelerometer';
      return {
        available: true,
        source: 'android',
        label: maxHz ? `${name} (up to ${maxHz} Hz)` : name,
        maxHz,
      };
    }
    if (hasDeviceMotion()) {
      // A desktop browser also lands here; only startSensing can tell if samples really arrive.
      return { available: true, source: 'web', label: 'Browser motion sensor (about 60 Hz)', maxHz: WEB_HZ };
    }
  } catch {
    if (isNativeApp()) {
      return { available: false, source: 'android', label: 'Accelerometer not readable', maxHz: null };
    }
  }
  return { available: false, source: 'none', label: 'No motion sensor', maxHz: null };
}

async function startNative(onSamples: (samples: AccelSample[]) => void): Promise<() => void> {
  const handle = await Native.addListener('samples', (batch) => {
    const n = Math.min(batch.t.length, batch.x.length, batch.y.length, batch.z.length);
    const samples: AccelSample[] = [];
    for (let i = 0; i < n; i++) {
      samples.push({ t: batch.t[i] ?? 0, x: batch.x[i] ?? 0, y: batch.y[i] ?? 0, z: batch.z[i] ?? 0 });
    }
    if (samples.length > 0) onSamples(samples);
  });
  try {
    await Native.start();
  } catch (e) {
    void handle.remove().catch(() => {});
    throw new Error(e instanceof Error && e.message ? e.message : 'Could not read the accelerometer');
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    // Stop first so the final flush still finds the listener.
    void Native.stop()
      .catch(() => {})
      .then(() => handle.remove())
      .catch(() => {});
  };
}

async function startWeb(onSamples: (samples: AccelSample[]) => void): Promise<() => void> {
  if (!hasDeviceMotion()) throw new Error('This device has no motion sensor');

  // iOS-style browsers only hand out motion data after an explicit yes.
  const request = (window.DeviceMotionEvent as unknown as MotionPermission).requestPermission;
  if (typeof request === 'function') {
    let answer: string;
    try {
      answer = await request.call(window.DeviceMotionEvent);
    } catch {
      throw new Error('Motion sensor permission could not be requested (tap a button first)');
    }
    if (answer !== 'granted') throw new Error('Motion sensor permission was refused');
  }

  return new Promise<() => void>((resolve, reject) => {
    let t0 = -1;
    let settled = false;
    const onMotion = (event: DeviceMotionEvent): void => {
      const a = event.accelerationIncludingGravity;
      // Browsers without a real sensor fire events full of nulls.
      if (!a || a.x == null || a.y == null || a.z == null) return;
      const now = performance.now();
      if (t0 < 0) t0 = now;
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(stop);
      }
      onSamples([{ t: now - t0, x: a.x, y: a.y, z: a.z }]);
    };
    const stop = (): void => window.removeEventListener('devicemotion', onMotion);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      stop();
      reject(new Error('No motion sensor data (no sensor, or motion access is blocked)'));
    }, WEB_FIRST_SAMPLE_MS);
    window.addEventListener('devicemotion', onMotion);
  });
}

/**
 * Start streaming accelerometer samples. Resolves to a function that stops it.
 * Rejects with a short readable Error when there is no sensor or permission is refused.
 */
export async function startSensing(onSamples: (samples: AccelSample[]) => void): Promise<() => void> {
  return isNativeApp() ? startNative(onSamples) : startWeb(onSamples);
}

let haptics: RawHapticsPlugin | null = null;

/** navigator.vibrate wants on, off, on... so merge equal neighbours and lead with a 0 if we start silent. */
function toVibratePattern(timings: number[], amplitudes: number[]): number[] {
  const out: number[] = [];
  let lastOn: boolean | null = null;
  for (let i = 0; i < timings.length; i++) {
    const ms = Math.max(0, Math.round(timings[i] ?? 0));
    if (ms === 0) continue;
    const on = (amplitudes[i] ?? 0) >= 1;
    if (lastOn === null && !on) out.push(0);
    if (on === lastOn) out[out.length - 1] = (out[out.length - 1] ?? 0) + ms;
    else out.push(ms);
    lastOn = on;
  }
  // A trailing pause does nothing.
  if (out.length > 0 && lastOn === false) out.pop();
  return out;
}

/** Play a raw on/off waveform on whatever motor exists. Does nothing where there is none. */
export async function playRaw(timings: number[], amplitudes: number[]): Promise<void> {
  if (timings.length === 0) return;
  if (isNativeApp()) {
    // Same plugin haptics.ts uses; Capacitor hands back the one existing proxy.
    haptics = haptics ?? registerPlugin<RawHapticsPlugin>('SparshHaptics');
    await haptics.play({ timings, amplitudes });
    return;
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function' && /Android/i.test(navigator.userAgent)) {
    const pattern = toVibratePattern(timings, amplitudes);
    if (pattern.length > 0 && pattern.some((ms, i) => i % 2 === 0 && ms > 0)) navigator.vibrate(pattern);
  }
}
