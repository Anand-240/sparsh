// Shared app state: the detected device, the learner profile, settings, the
// study data, and the single player that all screens use to play a pattern.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { MOTION, MotionWatcher, NO_VIBRATOR, compile, recordOutcome, resolveTiming } from '../engine';
import type { CodebookId, DeviceProfile, LearnerProfile, Outcome, Pattern, TimingProfile, Trial } from '../engine';
import { detectDevice, startPattern } from '../platform/haptics';
import { startSensing } from '../platform/sense';
import {
  loadProfile,
  loadSettings,
  loadTrials,
  saveProfile,
  saveSettings,
  saveTrials,
} from '../platform/storage';
import type { Settings } from '../platform/storage';

export interface Playback {
  pattern: Pattern;
  /** performance.now() at the moment the pattern started. */
  startedAt: number;
  key: number;
}

interface AppState {
  device: DeviceProfile;
  deviceReady: boolean;
  profile: LearnerProfile;
  setProfile: (update: (p: LearnerProfile) => LearnerProfile) => void;
  /** Record a practice answer and adapt. Returns what changed, for a toast. */
  learn: (outcome: Outcome) => string[];
  settings: Settings;
  setSettings: (update: (s: Settings) => Settings) => void;
  trials: Trial[];
  setTrials: (update: (t: Trial[]) => Trial[]) => void;
  /** Timings for this person, place and device. */
  timing: TimingProfile;
  /** Compile a message with the personal timing. Throws HapticError when invalid. */
  build: (message: unknown, codebook?: CodebookId, timing?: TimingProfile) => Pattern;
  playback: Playback | null;
  /** The pattern played most recently, so a "repeat" reply can play it again. */
  last: Pattern | null;
  /** Play a pattern. Resolves true when it ran to the end, false when stopped. */
  play: (pattern: Pattern) => Promise<boolean>;
  stop: () => void;
  toast: string | null;
  showToast: (text: string) => void;
  /** Live spread of the acceleration (m/s^2) while the environment is detected, or null. */
  motionSpread: number | null;
  /** Why detection is not running, when it was asked for. */
  motionError: string | null;
  /** Screens that use the accelerometer themselves (Link) or need a fixed setup (Lab) pause detection. */
  setSensingPaused: (paused: boolean) => void;
}

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const value = useContext(Ctx);
  if (!value) throw new Error('useApp must be used inside AppProvider');
  return value;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [detected, setDetected] = useState<DeviceProfile>(NO_VIBRATOR);
  const [deviceReady, setDeviceReady] = useState(false);
  const [profile, setProfileState] = useState<LearnerProfile>(loadProfile);
  const [settings, setSettingsState] = useState<Settings>(loadSettings);
  const [trials, setTrialsState] = useState<Trial[]>(loadTrials);
  const [playback, setPlayback] = useState<Playback | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [last, setLast] = useState<Pattern | null>(null);

  useEffect(() => {
    let alive = true;
    void detectDevice().then((d) => {
      if (!alive) return;
      setDetected(d);
      setDeviceReady(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  // A user can raise the minimum pulse by hand after testing their own motor.
  const device = useMemo<DeviceProfile>(() => {
    if (settings.minPulseMs === null || !detected.hasVibrator) return detected;
    return { ...detected, minPulseMs: settings.minPulseMs, minGapMs: Math.max(detected.minGapMs, settings.minPulseMs) };
  }, [detected, settings.minPulseMs]);

  const setProfile = useCallback((update: (p: LearnerProfile) => LearnerProfile) => {
    setProfileState((p) => {
      const next = update(p);
      saveProfile(next);
      return next;
    });
  }, []);

  const setSettings = useCallback((update: (s: Settings) => Settings) => {
    setSettingsState((s) => {
      const next = update(s);
      saveSettings(next);
      return next;
    });
  }, []);

  const setTrials = useCallback((update: (t: Trial[]) => Trial[]) => {
    setTrialsState((t) => {
      const next = update(t);
      saveTrials(next);
      return next;
    });
  }, []);

  const toastTimer = useRef<number | null>(null);
  const showToast = useCallback((text: string) => {
    setToast(text);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 5000);
  }, []);

  const profileRef = useRef(profile);
  profileRef.current = profile;
  const learn = useCallback(
    (outcome: Outcome) => {
      const step = recordOutcome(profileRef.current, outcome, device);
      profileRef.current = step.profile;
      setProfileState(step.profile);
      saveProfile(step.profile);
      return step.changes;
    },
    [device],
  );

  // Environment detection: watch the accelerometer and switch between "still"
  // and "moving" by itself, when the user chose "Detect".
  const [motionSpread, setMotionSpread] = useState<number | null>(null);
  const [motionError, setMotionError] = useState<string | null>(null);
  const [sensingPaused, setSensingPaused] = useState(false);
  // While the app's own motor runs, the accelerometer feels it; Detect must not.
  const motorBusyUntil = useRef(0);
  // Android stops the sensor when the app leaves the screen; start again on return.
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  useEffect(() => {
    const onChange = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  useEffect(() => {
    if (!profile.autoEnvironment || sensingPaused || !visible) {
      setMotionSpread(null);
      return;
    }
    let alive = true;
    let stopSensing: (() => void) | undefined;
    let shown = -1;
    const watcher = new MotionWatcher(profileRef.current.environment);
    setMotionError(null);
    startSensing((samples) => {
      if (!alive) return;
      if (performance.now() < motorBusyUntil.current) {
        watcher.reset();
        return;
      }
      const reading = watcher.push(samples);
      if (reading.spread !== null) {
        const rounded = Math.round(reading.spread * 10) / 10;
        if (rounded !== shown) {
          shown = rounded;
          setMotionSpread(rounded);
        }
      }
      if (reading.environment !== profileRef.current.environment) {
        const environment = reading.environment;
        setProfile((p) => ({ ...p, environment }));
      }
    })
      .then((stop) => {
        if (alive) stopSensing = stop;
        else stop();
      })
      .catch((e: unknown) => {
        if (alive) setMotionError(e instanceof Error ? e.message : 'No motion sensor');
      });
    return () => {
      alive = false;
      stopSensing?.();
    };
  }, [profile.autoEnvironment, sensingPaused, visible, setProfile]);

  const timing = useMemo(() => resolveTiming(profile, device), [profile, device]);

  const build = useCallback(
    (message: unknown, codebook: CodebookId = 'bar5', custom?: TimingProfile) =>
      compile(message, {
        codebook,
        timing: custom ?? timing,
        device,
        fullStrength: profile.environment === 'moving',
      }),
    [timing, device, profile.environment],
  );

  // One pattern at a time. Starting a new one stops the old one.
  const current = useRef<{ stop: () => void; timer: number; resolve: (done: boolean) => void } | null>(null);
  const counter = useRef(0);

  const stop = useCallback(() => {
    const c = current.current;
    if (!c) return;
    current.current = null;
    window.clearTimeout(c.timer);
    c.stop();
    motorBusyUntil.current = performance.now() + MOTION.SETTLE_MS;
    c.resolve(false);
    setPlayback(null);
  }, []);

  const play = useCallback(
    (pattern: Pattern) => {
      stop();
      return new Promise<boolean>((resolve) => {
        const stopOutput = startPattern(pattern, device, { sound: settings.sound });
        const key = ++counter.current;
        motorBusyUntil.current = performance.now() + pattern.durationMs + MOTION.SETTLE_MS;
        setPlayback({ pattern, startedAt: performance.now(), key });
        setLast(pattern);
        const timer = window.setTimeout(() => {
          if (current.current?.timer !== timer) return;
          current.current = null;
          setPlayback(null);
          resolve(true);
        }, pattern.durationMs + 60);
        current.current = { stop: stopOutput, timer, resolve };
      });
    },
    [device, settings.sound, stop],
  );

  // Never leave the motor running when the app goes to the background.
  useEffect(() => {
    const onHide = () => {
      if (document.hidden) stop();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [stop]);

  const value: AppState = {
    device,
    deviceReady,
    profile,
    setProfile,
    learn,
    settings,
    setSettings,
    trials,
    setTrials,
    timing,
    build,
    playback,
    last,
    play,
    stop,
    toast,
    showToast,
    motionSpread,
    motionError,
    setSensingPaused,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
