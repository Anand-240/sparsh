// Position and heading for the walking guide. The only file that touches GPS
// or the compass. Nothing leaves the phone.
//
//   position -> navigator.geolocation (the Android WebView asks for the
//               location permission through Capacitor's bridge)
//   heading  -> app: rotation vector sensor (SparshSense plugin);
//               browser: deviceorientationabsolute; else the GPS course
//               worked out by the screen from two fixes

import type { PluginListenerHandle } from '@capacitor/core';
import { headingFromAlpha } from '../engine';
import type { Fix } from '../engine';
import { isNativeApp } from './haptics';
import { sparshSense } from './sense';

export function hasGeolocation(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.geolocation;
}

/** Stream position fixes. Returns a stop function. Errors arrive as short readable text. */
export function watchFixes(onFix: (fix: Fix) => void, onError: (text: string) => void): () => void {
  if (!hasGeolocation()) {
    onError('This device does not share its location');
    return () => {};
  }
  const id = navigator.geolocation.watchPosition(
    (p) => onFix({ lat: p.coords.latitude, lon: p.coords.longitude, accuracyM: p.coords.accuracy, t: Date.now() }),
    (e) => {
      if (e.code === e.PERMISSION_DENIED) onError('Location permission was refused');
      else if (e.code === e.TIMEOUT) onError('Still waiting for a GPS fix (go outdoors if you can)');
      else onError('Location is not available right now');
    },
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 },
  );
  return () => navigator.geolocation.clearWatch(id);
}

/**
 * Get the best fix seen in up to waitMs, for saving a place. GPS improves over
 * the first seconds, so the first fix is often far worse than the tenth.
 * Resolves early once a fix is good enough.
 */
export function currentFix(waitMs = 15000, goodEnoughM = 12): Promise<Fix> {
  return new Promise((resolve, reject) => {
    if (!hasGeolocation()) {
      reject(new Error('This device does not share its location'));
      return;
    }
    let best: Fix | null = null;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      navigator.geolocation.clearWatch(id);
      clearTimeout(timer);
      if (best) resolve(best);
      else reject(new Error('Could not get a GPS fix. Go outdoors and try again'));
    };
    const id = navigator.geolocation.watchPosition(
      (p) => {
        const fix = { lat: p.coords.latitude, lon: p.coords.longitude, accuracyM: p.coords.accuracy, t: Date.now() };
        if (!best || fix.accuracyM < best.accuracyM) best = fix;
        if (fix.accuracyM <= goodEnoughM) finish();
      },
      (e) => {
        if (e.code === e.PERMISSION_DENIED) {
          done = true;
          navigator.geolocation.clearWatch(id);
          clearTimeout(timer);
          reject(new Error('Location permission was refused'));
        }
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: waitMs },
    );
    const timer = setTimeout(finish, waitMs);
  });
}

type OrientationWithCompass = DeviceOrientationEvent & { webkitCompassHeading?: number };

/**
 * Stream compass headings (degrees from north). Returns a stop function.
 * In the app: the rotation vector sensor through the SparshSense plugin. In a
 * browser: deviceorientationabsolute. Calls nothing when there is no compass;
 * the caller then falls back to the GPS course.
 */
export function watchCompass(onHeading: (deg: number) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  if (isNativeApp()) {
    const plugin = sparshSense;
    let handle: PluginListenerHandle | null = null;
    let stopped = false;
    void plugin
      .addListener('heading', (h) => onHeading(h.deg))
      .then((h) => {
        handle = h;
        if (stopped) void h.remove();
        return stopped ? undefined : plugin.startCompass();
      })
      .catch(() => {
        /* no compass: the guide uses the GPS course */
      });
    return () => {
      stopped = true;
      void plugin.stopCompass().catch(() => {});
      void handle?.remove();
    };
  }
  const onAbsolute = (e: DeviceOrientationEvent) => {
    if (e.alpha == null) return;
    onHeading(headingFromAlpha(e.alpha));
  };
  const onIos = (e: Event) => {
    const h = (e as OrientationWithCompass).webkitCompassHeading;
    if (typeof h === 'number') onHeading(h);
  };
  window.addEventListener('deviceorientationabsolute', onAbsolute as EventListener);
  window.addEventListener('deviceorientation', onIos);
  return () => {
    window.removeEventListener('deviceorientationabsolute', onAbsolute as EventListener);
    window.removeEventListener('deviceorientation', onIos);
  };
}

let wakeLock: { release: () => Promise<void> } | null = null;

/** Keep the screen on while guiding: GPS stops when the screen sleeps. */
export async function keepAwake(on: boolean): Promise<void> {
  try {
    if (isNativeApp()) {
      await sparshSense.keepAwake({ on });
      return;
    }
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
    if (on && nav.wakeLock && !wakeLock) wakeLock = await nav.wakeLock.request('screen');
    if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    /* best effort: the guide still works while the user keeps the screen on */
  }
}
