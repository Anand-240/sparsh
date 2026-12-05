// The only file that knows how a pattern reaches a real motor.
//
//   Android app  -> SparshHaptics Kotlin plugin -> VibrationEffect.createWaveform
//   Android web  -> navigator.vibrate (on/off only, needs a user tap first)
//   anything else-> no vibration: the pattern is shown on screen (and can beep)

import { Capacitor, registerPlugin } from '@capacitor/core';
import { DEFAULT_DEVICE, NO_VIBRATOR, toWaveform, toWebVibrate } from '../engine';
import type { DeviceProfile, Pattern } from '../engine';

interface NativeCapabilities {
  hasVibrator: boolean;
  hasAmplitudeControl: boolean;
  manufacturer: string;
  model: string;
  sdk: number;
}

interface SparshHapticsPlugin {
  capabilities(): Promise<NativeCapabilities>;
  play(options: { timings: number[]; amplitudes: number[] }): Promise<void>;
  cancel(): Promise<void>;
  battery(): Promise<{ level: number }>;
}

const Native = registerPlugin<SparshHapticsPlugin>('SparshHaptics');

export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

function isAndroidBrowser(): boolean {
  return typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
}

/** Ask the platform what its motor can do. Never throws. */
export async function detectDevice(): Promise<DeviceProfile> {
  if (isNativeApp()) {
    try {
      const c = await Native.capabilities();
      if (!c.hasVibrator) return { ...NO_VIBRATOR, label: `${c.manufacturer} ${c.model}: no vibrator` };
      return {
        hasVibrator: true,
        hasAmplitudeControl: c.hasAmplitudeControl,
        // Without amplitude control the motor is almost always a slow ERM type.
        minPulseMs: c.hasAmplitudeControl ? 80 : 120,
        minGapMs: c.hasAmplitudeControl ? 100 : 150,
        source: 'android',
        label: `${c.manufacturer} ${c.model} (Android API ${c.sdk})`,
      };
    } catch {
      return { ...DEFAULT_DEVICE, label: 'Android (capabilities not readable, assuming on/off motor)' };
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function' && isAndroidBrowser()) {
    return {
      ...DEFAULT_DEVICE,
      source: 'web',
      label: 'Android browser (web vibration, on/off only)',
    };
  }
  return NO_VIBRATOR;
}

let audio: AudioContext | null = null;

/** Play the rhythm as quiet beeps, for screens with no motor (laptops, iPhones). */
function beep(pattern: Pattern): () => void {
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return () => {};
    audio = audio ?? new Ctor();
    void audio.resume();
    const ctx = audio;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(ctx.destination);
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = 170;
    osc.connect(gain);
    let t = ctx.currentTime + 0.03;
    for (const s of pattern.segments) {
      if (s.on) {
        const level = 0.05 + 0.2 * (s.amplitude / 255);
        gain.gain.setValueAtTime(level, t);
        gain.gain.setValueAtTime(0, t + s.ms / 1000);
      }
      t += s.ms / 1000;
    }
    osc.start();
    osc.stop(t + 0.05);
    return () => {
      try {
        osc.stop();
        gain.disconnect();
      } catch {
        /* already stopped */
      }
    };
  } catch {
    return () => {};
  }
}

export interface PlayOptions {
  sound: boolean;
}

/**
 * Start a pattern on whatever output exists. Returns a function that stops it.
 * The visual playhead is driven separately by the UI, from the same pattern.
 */
export function startPattern(pattern: Pattern, device: DeviceProfile, options: PlayOptions): () => void {
  const stops: (() => void)[] = [];
  if (device.hasVibrator) {
    if (device.source === 'android' || isNativeApp()) {
      void Native.play(toWaveform(pattern)).catch(() => {});
      stops.push(() => void Native.cancel().catch(() => {}));
    } else if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(toWebVibrate(pattern));
      stops.push(() => navigator.vibrate(0));
    }
  }
  if (options.sound) stops.push(beep(pattern));
  return () => stops.forEach((stop) => stop());
}

/** Battery percent, or null when the platform will not say. */
export async function batteryLevel(): Promise<number | null> {
  try {
    if (isNativeApp()) {
      const { level } = await Native.battery();
      return level >= 0 && level <= 100 ? Math.round(level) : null;
    }
    const nav = navigator as Navigator & { getBattery?: () => Promise<{ level: number }> };
    if (typeof nav.getBattery === 'function') {
      const battery = await nav.getBattery();
      return Math.round(battery.level * 100);
    }
  } catch {
    /* fall through */
  }
  return null;
}
