// Walk: the challenge's navigation example, built for real.
//
// Save a place (a bus stop, a hostel gate). Later, the phone guides the user
// back to it by touch: direction + distance + urgency in one Sparsh nav
// message, and a "Got it" tap to confirm each cue. A cue nobody confirms is
// played again, one step more urgent. Position and heading never leave the
// phone. A scripted, clearly labelled simulated walk lets the guide be seen
// without going outdoors.

import { useEffect, useRef, useState } from 'react';
import {
  GUIDE,
  confirmCue,
  courseFrom,
  describe,
  guideReading,
  newGuide,
  simulatedWalk,
  stepGuide,
  summarizeTrip,
} from '../engine';
import type { Cue, Fix, GuideReading, GuideState, Heading } from '../engine';
import { exportText } from '../platform/export';
import { currentFix, keepAwake, watchCompass, watchFixes } from '../platform/geo';
import { loadPlaces, loadTrips, savePlaces, saveTrips } from '../platform/storage';
import type { Place, Trip } from '../platform/storage';
import { Card, Choice, HowItWorks } from './parts';
import { useApp } from './state';

type Source = Trip['source'];

/** The simulated walk runs five times faster than real time. */
const SIM_STEP_MS = 1000;
const SIM_SPEED = 5;
/** A compass reading older than this is not trusted. */
const COMPASS_FRESH_MS = 2000;

interface Live {
  reading: GuideReading;
  heading: Heading | null;
  accuracyM: number;
}

function cueText(cue: Cue): string {
  return describe(cue.message);
}

const REASON: Record<Cue['reason'], string> = {
  start: 'first cue',
  changed: 'changed',
  unconfirmed: 'not confirmed, repeated',
  refresh: 'reminder',
};

function tripsCsv(trips: Trip[]): string {
  const head = 'at,source,place,start_m,final_m,duration_s,cues,confirmed,median_confirm_ms,repeated_unconfirmed,arrived';
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const rows = trips.map((t) =>
    [t.at, t.source, q(t.place), t.startDistanceM.toFixed(0), t.finalDistanceM.toFixed(0), t.durationS.toFixed(0), t.cues, t.confirmed, t.medianConfirmMs ?? '', t.repeatedUnconfirmed, t.arrived].join(','),
  );
  return [head, ...rows].join('\n') + '\n';
}

export function WalkScreen() {
  const app = useApp();
  const [places, setPlaces] = useState<Place[]>(loadPlaces);
  const [trips, setTrips] = useState<Trip[]>(loadTrips);
  const [selected, setSelected] = useState<string>(() => loadPlaces()[0]?.id ?? '');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [source, setSource] = useState<Source | null>(null);
  const [live, setLive] = useState<Live | null>(null);
  const [guide, setGuide] = useState<GuideState>(newGuide);
  const [status, setStatus] = useState('');

  const guideRef = useRef<GuideState>(guide);
  const stopRef = useRef<(() => void) | null>(null);
  const tripRef = useRef<{ place: Place; source: Source; startedAt: number; startM: number | null; lastM: number } | null>(null);
  /** The guide's clock: real time for GPS, script time for the simulated walk. */
  const nowRef = useRef(0);
  const appRef = useRef(app);
  appRef.current = app;

  const target = places.find((p) => p.id === selected) ?? null;
  const running = source !== null;

  function setGuideState(next: GuideState) {
    guideRef.current = next;
    setGuide(next);
  }

  function finish(arrived: boolean, now: number) {
    const trip = tripRef.current;
    stopRef.current?.();
    stopRef.current = null;
    void keepAwake(false);
    setSource(null);
    if (!trip) return;
    tripRef.current = null;
    const s = summarizeTrip(guideRef.current);
    if (s.cues === 0) return;
    const record: Trip = {
      at: new Date().toISOString(),
      place: trip.place.name,
      source: trip.source,
      startDistanceM: trip.startM ?? trip.lastM,
      finalDistanceM: trip.lastM,
      durationS: (now - trip.startedAt) / 1000,
      cues: s.cues,
      confirmed: s.confirmed,
      medianConfirmMs: s.medianConfirmMs,
      repeatedUnconfirmed: s.repeatedUnconfirmed,
      arrived,
    };
    setTrips((t) => {
      const next = [record, ...t].slice(0, 50);
      saveTrips(next);
      return next;
    });
    setStatus(arrived ? `${trip.source === 'simulated' ? 'Simulated. ' : ''}Arrived at ${trip.place.name}.` : 'Guiding stopped.');
  }

  /** One step of the guide: a reading in, maybe a cue out. */
  function advance(fix: Fix, heading: Heading | null, now: number) {
    const trip = tripRef.current;
    if (!trip) return;
    nowRef.current = now;
    if (fix.accuracyM > GUIDE.MAX_ACCURACY_M) {
      setLive(null);
      setStatus(`GPS is too weak right now (about ${Math.round(fix.accuracyM)} m). No direction until it improves.`);
      return;
    }
    const reading = guideReading(fix, trip.place, heading, guideRef.current.lastDirection);
    trip.lastM = reading.distanceM;
    if (trip.startM === null) trip.startM = reading.distanceM;
    setLive({ reading, heading, accuracyM: fix.accuracyM });
    const step = stepGuide(guideRef.current, reading, now);
    setGuideState(step.state);
    if (step.play) {
      const a = appRef.current;
      const done = a.play(a.build(step.play.message));
      if (step.state.arrived) void done.then(() => finish(true, now));
    }
  }

  function startGps() {
    if (!target) return;
    app.stop();
    setGuideState(newGuide());
    setLive(null);
    setStatus('Waiting for the first GPS fix...');
    tripRef.current = { place: target, source: 'gps', startedAt: Date.now(), startM: null, lastM: 0 };
    setSource('gps');
    void keepAwake(true);

    let fix: Fix | null = null;
    let moved: Fix | null = null;
    let course: number | null = null;
    let compass: { deg: number; at: number } | null = null;

    const stopFixes = watchFixes(
      (f) => {
        fix = f;
        if (!moved) moved = f;
        const c = courseFrom(moved, f);
        if (c !== null) {
          course = c;
          moved = f;
        }
        setStatus('');
      },
      (text) => setStatus(text),
    );
    const stopCompass = watchCompass((deg) => {
      compass = { deg, at: Date.now() };
    });
    // Tick every second so an unconfirmed cue repeats even while standing still.
    const timer = window.setInterval(() => {
      if (!fix) return;
      const now = Date.now();
      const heading: Heading | null =
        compass && now - compass.at < COMPASS_FRESH_MS
          ? { deg: compass.deg, source: 'compass' }
          : course !== null
            ? { deg: course, source: 'gps-course' }
            : null;
      advance(fix, heading, now);
    }, 1000);
    stopRef.current = () => {
      stopFixes();
      stopCompass();
      window.clearInterval(timer);
    };
  }

  function startSimulated() {
    app.stop();
    // A fixed place, so the walk is the same every time.
    const place: Place = target ?? { id: 'sim', name: 'Simulated gate', lat: 26.8467, lon: 80.9462, accuracyM: 5, at: '' };
    const steps = simulatedWalk(place);
    setGuideState(newGuide());
    setLive(null);
    setStatus('Simulated walk: the phone moves along a scripted path, faster than real time.');
    tripRef.current = { place, source: 'simulated', startedAt: 0, startM: null, lastM: 0 };
    setSource('simulated');
    let i = 0;
    const timer = window.setInterval(() => {
      const step = steps[i++];
      if (!step || !tripRef.current) {
        window.clearInterval(timer);
        if (tripRef.current && !guideRef.current.arrived) finish(false, (steps[steps.length - 1]?.fix.t ?? 0));
        return;
      }
      advance(step.fix, step.heading, step.fix.t);
    }, SIM_STEP_MS / SIM_SPEED);
    stopRef.current = () => window.clearInterval(timer);
  }

  function confirm() {
    setGuideState(confirmCue(guideRef.current, source === 'simulated' ? nowRef.current : Date.now()));
  }

  async function savePlace() {
    setSaving(true);
    setStatus('Finding your position. This takes up to 15 seconds...');
    try {
      const fix = await currentFix();
      if (fix.accuracyM > GUIDE.SAVE_MAX_ACCURACY_M) {
        setStatus(
          `Not saved: GPS is only accurate to about ${Math.round(fix.accuracyM)} m here. Step outdoors, away from tall walls, and try again.`,
        );
        return;
      }
      const place: Place = {
        id: `p${Date.now()}`,
        name: name.trim() || `Place ${places.length + 1}`,
        lat: fix.lat,
        lon: fix.lon,
        accuracyM: fix.accuracyM,
        at: new Date().toISOString(),
      };
      const next = [place, ...places].slice(0, 20);
      setPlaces(next);
      savePlaces(next);
      setSelected(place.id);
      setName('');
      setStatus(`Saved ${place.name} (GPS accurate to about ${Math.round(fix.accuracyM)} m).`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Could not get a GPS fix');
    } finally {
      setSaving(false);
    }
  }

  function removePlace() {
    if (!target) return;
    const next = places.filter((p) => p.id !== target.id);
    setPlaces(next);
    savePlaces(next);
    setSelected(next[0]?.id ?? '');
  }

  // Stop everything when leaving the screen.
  useEffect(
    () => () => {
      stopRef.current?.();
      void keepAwake(false);
    },
    [],
  );

  const last = guide.cues[guide.cues.length - 1] ?? null;
  const unconfirmed = last !== null && last.confirmedAt === null && !guide.arrived;
  const turn = live?.reading.turnDeg ?? null;
  const summary = summarizeTrip(guide);
  const realTrips = trips.filter((t) => t.source === 'gps');
  const goingTo = tripRef.current?.place.name ?? target?.name ?? '';

  const cueLog = guide.cues.length > 0 && (
    <>
      <p className="meta" data-testid="walk-summary">
        {summary.cues} {summary.cues === 1 ? 'cue' : 'cues'}, {summary.confirmed} confirmed
        {summary.medianConfirmMs !== null ? `, median ${(summary.medianConfirmMs / 1000).toFixed(1)} s to confirm` : ''}
        {summary.repeatedUnconfirmed ? `, ${summary.repeatedUnconfirmed} repeated` : ''}.
      </p>
      <ol className="cue-list" data-testid="walk-cues">
        {guide.cues
          .slice()
          .reverse()
          .slice(0, 8)
          .map((c) => (
            <li key={c.at + c.reason}>
              <strong>{cueText(c)}</strong> <span className="meta">({REASON[c.reason]}{c.confirmedAt !== null ? ', confirmed' : ''})</span>
            </li>
          ))}
      </ol>
    </>
  );

  const howGuiding = (
    <HowItWorks label="How guiding works">
      <p>
        Hold the phone flat with the top pointing where you walk, so the compass knows your heading. Without a compass, walk a
        few steps and the phone learns your direction from GPS.
      </p>
      <p>
        Each cue is one Sparsh message: the start knocks say how urgent it is, then comes the direction, then the distance:
        near (under {GUIDE.NEAR_M} m), mid (under {GUIDE.MID_M} m) or far.
      </p>
      <p>Tap Got it after each cue. A cue you do not confirm plays again after {GUIDE.CONFIRM_MS / 1000} s, one step more urgent.</p>
      <p>
        The screen stays on while guiding. GPS is often 5 to 15 m off, so the last few metres are up to you. Your position never
        leaves the phone.
      </p>
    </HowItWorks>
  );

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Walk back</h1>
        <p>Save a place now. Later the phone guides you back to it by touch.</p>
      </header>

      <p className="status" role="status" aria-live="polite" data-testid="walk-status" hidden={!status}>
        {status}
      </p>

      {running ? (
        <Card title={`Guiding to ${goingTo}`} aside={source === 'simulated' ? <span className="a-tag">Simulated</span> : undefined}>
          {live ? (
            <div className="a-nav" data-testid="walk-live">
              <svg viewBox="0 0 100 100" className="a-nav-arrow" aria-hidden="true">
                <circle cx="50" cy="50" r="46" fill="none" stroke="currentColor" strokeWidth="2" opacity="0.35" />
                {turn !== null && !live.reading.arrived ? (
                  <path d="M50 12 L64 46 L54 42 L54 84 L46 84 L46 42 L36 46 Z" fill="currentColor" transform={`rotate(${turn.toFixed(0)} 50 50)`} />
                ) : (
                  <circle cx="50" cy="50" r="12" fill="currentColor" />
                )}
              </svg>
              <p className="a-nav-cue" data-testid="walk-cue">
                {source === 'simulated' ? <span className="a-nav-sim">Simulated. </span> : ''}
                {describe(live.reading.message)}
              </p>
              <p className="a-nav-dist">
                {live.reading.arrived ? (
                  <b>Here</b>
                ) : (
                  <>
                    <b>{Math.round(live.reading.distanceM)} m</b>
                    <span>to go</span>
                  </>
                )}
              </p>
              <p className="meta">
                GPS accurate to about {Math.round(live.accuracyM)} m.{' '}
                {live.heading?.source === 'compass'
                  ? 'Heading from the compass.'
                  : live.heading?.source === 'gps-course'
                    ? 'Heading from your walking direction (no compass).'
                    : 'No heading yet: walk a few steps so the phone learns your direction.'}
              </p>
            </div>
          ) : (
            <p className="a-nav a-nav-wait">No cue yet</p>
          )}

          <button
            type="button"
            className="big big-confirm"
            data-testid="walk-confirm"
            onClick={confirm}
            disabled={!unconfirmed}
            aria-label={unconfirmed ? 'Got it: confirm the last cue' : 'Nothing to confirm'}
          >
            <span className="big-title">{unconfirmed ? 'Got it' : guide.arrived ? 'Arrived' : 'Confirmed'}</span>
            <span className="big-sub">{unconfirmed ? `Plays again in ${GUIDE.CONFIRM_MS / 1000} s if not confirmed` : 'Waiting for the next cue'}</span>
          </button>
          <button type="button" className="btn btn-stop btn-wide" onClick={() => finish(false, source === 'simulated' ? nowRef.current : Date.now())}>
            Stop guiding
          </button>
          {cueLog}
          {howGuiding}
        </Card>
      ) : (
        <>
          <Card title="Go to a saved place">
            {places.length > 0 ? (
              <>
                <Choice
                  label="Guide me to"
                  value={selected}
                  options={places.map((p) => ({ value: p.id, label: p.name }))}
                  onChange={(id) => !running && setSelected(id)}
                />
                <button type="button" className="btn btn-primary btn-wide" onClick={startGps} disabled={!target}>
                  Guide me there
                </button>
                <button type="button" className="btn btn-wide" onClick={startSimulated}>
                  Try a simulated walk
                </button>
              </>
            ) : (
              <>
                <p className="a-empty">No saved places yet. Stand where you want to come back to, then save it below.</p>
                <button type="button" className="btn btn-wide" onClick={startSimulated}>
                  Try a simulated walk
                </button>
              </>
            )}
            {howGuiding}
          </Card>

          <Card title="Save this spot">
            <label className="field">
              <span>Name</span>
              <input value={name} maxLength={30} placeholder="Bus stop" onChange={(e) => setName(e.target.value)} aria-label="Name of this place" />
            </label>
            <button type="button" className="btn btn-primary btn-wide" onClick={() => void savePlace()} disabled={saving}>
              {saving ? 'Getting GPS...' : 'Save where I am'}
            </button>
            {places.length > 0 && (
              <button type="button" className="btn btn-wide" onClick={removePlace} disabled={!target}>
                Forget {target ? target.name : 'this place'}
              </button>
            )}
          </Card>

          {guide.cues.length > 0 && <Card title="Last walk">{cueLog}</Card>}
        </>
      )}

      <Card title="Trips" className="a-trips">
        {trips.length === 0 ? (
          <p className="a-empty">No trips yet. Each walk you finish, real or simulated, is listed here.</p>
        ) : (
          <>
            <p className="meta" data-testid="walk-real">
              {realTrips.length === 0
                ? 'No real (GPS) trip yet. Simulated trips are not results.'
                : `${realTrips.filter((t) => t.arrived).length} of ${realTrips.length} real trips arrived. Simulated trips are not results.`}
            </p>
            <div className="table-wrap">
              <table className="table" data-testid="walk-trips">
                <thead>
                  <tr>
                    <th>Place</th>
                    <th>Start</th>
                    <th>Got it</th>
                    <th>Arrived</th>
                  </tr>
                </thead>
                <tbody>
                  {trips.slice(0, 10).map((t) => (
                    <tr key={t.at}>
                      <td>
                        {t.place}
                        <br />
                        <span className="meta">{t.source === 'gps' ? 'GPS' : 'Simulated'}</span>
                      </td>
                      <td>{Math.round(t.startDistanceM)} m</td>
                      <td>
                        {t.confirmed} of {t.cues}
                      </td>
                      <td>{t.arrived ? 'Yes' : `No, ${Math.round(t.finalDistanceM)} m left`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button type="button" className="btn btn-wide" onClick={() => void exportText(`sparsh-trips-${new Date().toISOString().slice(0, 10)}.csv`, tripsCsv(trips))}>
              Export trips CSV
            </button>
          </>
        )}
      </Card>
    </div>
  );
}
