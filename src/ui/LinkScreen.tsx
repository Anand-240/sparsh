// Table link: one phone says a message by vibration, a second phone lying on
// the same table reads it with its accelerometer. No radio, no pairing, no
// network. The receiver uses the same blind decoder that reads a hand-felt
// pattern, so a person and a phone read one and the same language.
//
// Without a motion sensor (a laptop) the screen can run on a simulated table
// signal. Everything simulated is labelled as such and never mixed into the
// measured results without that label.

import { useEffect, useRef, useState } from 'react';
import {
  HapticError,
  Receiver,
  chooseSymbolMs,
  compile,
  describe,
  makeTiming,
  probeSegments,
  probeWaveform,
  readProbe,
  sense,
  simulateAccel,
  spell,
} from '../engine';
import type { AccelSample, Pattern, ProbeSpec, SenseResult } from '../engine';
import { exportText } from '../platform/export';
import { batteryLevel } from '../platform/haptics';
import { playRaw, senseInfo, startSensing } from '../platform/sense';
import type { SenseInfo } from '../platform/sense';
import { loadLinkRuns, saveLinkRuns } from '../platform/storage';
import type { LinkRun } from '../platform/storage';
import { Card, Choice, Ribbon } from './parts';
import { useApp } from './state';
import './css/screens-b.css';

type Role = 'receive' | 'send' | 'measure';
type Kind = 'code' | 'battery' | 'time';
/** Where the samples come from. Only "sensor" is ever reported as a measurement. */
type Source = 'sensor' | 'simulated' | 'replay';

const SOURCE_NOTE: Record<Source, string> = { sensor: '', simulated: 'Simulated. ', replay: 'Replayed recording. ' };

interface Heard {
  id: number;
  ok: boolean;
  title: string;
  json: string | null;
  spelled: string;
  snr: number;
  hz: number;
  source: Source;
}

const PROBE_BITS = 64;
const PROBE_SEED = 2026;
const SYMBOLS = ['240', '200', '160', '120', '90'] as const;
const TEMPOS = ['120', '150', '200', '240'] as const;

/** Feed a recording to a listener faster than real time, in sensor-sized batches. */
function replay(samples: AccelSample[], feed: (batch: AccelSample[]) => void, done: () => void): () => void {
  let i = 0;
  const id = window.setInterval(() => {
    const end = Math.min(samples.length, i + 80);
    feed(samples.slice(i, end));
    i = end;
    if (i >= samples.length) {
      window.clearInterval(id);
      done();
    }
  }, 20);
  return () => window.clearInterval(id);
}

/** The vibration the phone feels, drawn as a strip. Flat when the phone is lifted. */
function Scope({ view }: { view: SenseResult | null }) {
  const points = view?.envelope ?? [];
  const top = Math.max(view?.peak ?? 0, (view?.threshold ?? 0) * 1.5, 1e-9);
  const t0 = points[0]?.t ?? 0;
  const span = Math.max(1, (points[points.length - 1]?.t ?? 1) - t0);
  const line = points
    .map((p) => `${(((p.t - t0) / span) * 300).toFixed(1)},${(58 - Math.min(1, p.v / top) * 54).toFixed(1)}`)
    .join(' ');
  const mark = view && view.hasSignal ? 58 - Math.min(1, view.threshold / top) * 54 : null;
  return (
    <svg className="scope" viewBox="0 0 300 60" preserveAspectRatio="none" role="img" aria-label={view?.hasSignal ? 'Vibration is being felt' : 'No vibration felt'}>
      {mark !== null && <line className="scope-mark" x1="0" x2="300" y1={mark} y2={mark} />}
      {points.length > 1 && <polyline className="scope-line" points={line} />}
    </svg>
  );
}

export function LinkScreen() {
  const app = useApp();
  const [role, setRole] = useState<Role>('receive');
  const [info, setInfo] = useState<SenseInfo | null>(null);

  // Receive
  const [listening, setListening] = useState(false);
  const [view, setView] = useState<SenseResult | null>(null);
  const [heard, setHeard] = useState<Heard[]>([]);
  const [status, setStatus] = useState('');
  const receiver = useRef(new Receiver());
  const stopSource = useRef<(() => void) | null>(null);
  const lastDraw = useRef(0);
  const counter = useRef(0);
  const source = useRef<Source>('sensor');
  const [shownSource, setShownSource] = useState<Source>('sensor');
  /** The last minute of raw samples, so a real recording can be exported and studied. */
  const raw = useRef<AccelSample[]>([]);

  // Send
  const [kind, setKind] = useState<Kind>('code');
  const [code, setCode] = useState('472');
  const [tempo, setTempo] = useState<(typeof TEMPOS)[number]>('150');
  const [sent, setSent] = useState<{ pattern: Pattern; text: string } | null>(null);

  // Measure
  const [symbol, setSymbol] = useState<(typeof SYMBOLS)[number]>('200');
  const [surface, setSurface] = useState('');
  const [distance, setDistance] = useState('');
  const [runs, setRuns] = useState<LinkRun[]>(loadLinkRuns);
  const [probing, setProbing] = useState(false);
  const probe = useRef<{ spec: ProbeSpec; buffer: AccelSample[]; checkedAt: number } | null>(null);
  // The sensor callback outlives the render it was created in, so it reads these through refs.
  const place = useRef({ surface: '', distance: '' });
  place.current = { surface, distance };

  const noSensor = info !== null && !info.available;

  useEffect(() => {
    let alive = true;
    void senseInfo().then((i) => alive && setInfo(i));
    return () => {
      alive = false;
      stopSource.current?.();
    };
  }, []);

  // The native sensor stops when the app leaves the screen, so stop cleanly with it.
  useEffect(() => {
    const onHide = () => {
      if (!document.hidden || !stopSource.current) return;
      stopAll();
      setStatus('Stopped: the app left the screen');
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
    // stopAll only touches refs and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------------------------------------------------------------- receive

  function onMessageSamples(batch: AccelSample[]) {
    const events = receiver.current.push(batch);
    const now = performance.now();
    const lastEvent = events[events.length - 1];
    if (lastEvent) {
      // Keep the burst that was just read on the meter; the buffer is already empty again.
      lastDraw.current = now + 1500;
      setView(lastEvent.sense);
    } else if (now - lastDraw.current > 150) {
      lastDraw.current = now;
      setView(receiver.current.snapshot());
    }
    for (const e of events) {
      const base = { id: ++counter.current, snr: e.sense.snr, hz: e.sense.sampleRate, source: source.current };
      if (e.kind === 'message') {
        setHeard((h) => [
          {
            ...base,
            ok: true,
            title: describe(e.result.message),
            json: JSON.stringify(e.result.message),
            spelled: e.result.glyphs.map((g) => spell(g)).join(' / '),
          },
          ...h,
        ].slice(0, 8));
        setStatus(`${SOURCE_NOTE[source.current]}Message read from the table`);
      } else {
        setHeard((h) => [{ ...base, ok: false, title: 'Felt something, could not read it', json: null, spelled: e.reason }, ...h].slice(0, 8));
        setStatus('A vibration was felt but it was not a readable message');
      }
    }
  }

  function onProbeSamples(batch: AccelSample[]) {
    const p = probe.current;
    if (!p) return;
    p.buffer.push(...batch);
    const last = p.buffer[p.buffer.length - 1];
    if (!last || last.t - p.checkedAt < 300) return;
    p.checkedAt = last.t;
    const s = sense(p.buffer);
    setView(s);
    const first = p.buffer[0]!.t;
    const limit = PROBE_BITS * p.spec.symbolMs + 30_000;
    if (s.hasSignal && last.t - s.endT > 1500) {
      // A knock (the finger that pressed the button) is not a probe: drop it and keep waiting.
      const pulses = s.segments.filter((x) => x.on).length;
      if (pulses >= 8 || readProbe(s.segments, p.spec).synced) finishProbe(s);
      else {
        p.buffer = [];
        p.checkedAt = 0;
        setStatus('Felt a knock, not the probe. Still waiting.');
      }
    } else if (last.t - first > limit) {
      stopAll();
      setStatus('No probe was felt. Check that both phones lie flat on the same hard surface.');
    }
  }

  function feed(batch: AccelSample[]) {
    raw.current.push(...batch);
    if (raw.current.length > 14_000) raw.current.splice(0, raw.current.length - 12_000);
    if (probe.current) onProbeSamples(batch);
    else onMessageSamples(batch);
  }

  function stopAll() {
    stopSource.current?.();
    stopSource.current = null;
    probe.current = null;
    setListening(false);
    setProbing(false);
  }

  async function open(sim: boolean): Promise<boolean> {
    stopAll();
    receiver.current.reset();
    source.current = sim ? 'simulated' : 'sensor';
    setShownSource(source.current);
    raw.current = [];
    setView(null);
    if (sim) return true;
    try {
      stopSource.current = await startSensing(feed);
      return true;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'The motion sensor could not be started');
      return false;
    }
  }

  async function listen() {
    if (!(await open(false))) return;
    setListening(true);
    setStatus('Listening. Lay this phone flat on the table and keep the screen on.');
  }

  /** Run the full receive chain on a simulated table signal, so it can be tried with one device. */
  async function simulateMessage() {
    await open(true);
    const message = { type: 'number', value: 472 };
    const pattern = compile(message, { timing: makeTiming({ unit: 150, repeat: 2 }, app.device), device: app.device, fullStrength: true });
    setListening(true);
    setStatus('Simulated table signal playing');
    const samples = simulateAccel(pattern.segments, { leadMs: 800, tailMs: 3200, seed: 7 });
    stopSource.current = replay(samples, feed, () => {
      stopSource.current = null;
      setListening(false);
    });
  }

  // A recording can be replayed into the listener from the console or a test:
  //   window.__sparshLink.feed([{ t, x, y, z }, ...])
  useEffect(() => {
    const w = window as unknown as { __sparshLink?: { feed: (s: AccelSample[]) => void } };
    w.__sparshLink = {
      feed: (samples) => {
        if (source.current !== 'replay') {
          source.current = 'replay';
          setShownSource('replay');
        }
        feed(samples);
      },
    };
    return () => {
      delete w.__sparshLink;
    };
  });

  // ------------------------------------------------------------------- send

  async function send() {
    try {
      let message: unknown;
      if (kind === 'code') {
        if (!/^\d{1,3}$/.test(code)) throw new HapticError('Enter a code from 0 to 999');
        message = { type: 'number', value: Number(code) };
      } else if (kind === 'battery') {
        message = { type: 'battery', value: (await batteryLevel()) ?? 73 };
      } else {
        const now = new Date();
        message = { type: 'time', hour: now.getHours(), minute: now.getMinutes() };
      }
      const timing = makeTiming({ unit: Number(tempo), repeat: 2 }, app.device);
      const pattern = compile(message, { timing, device: app.device, fullStrength: true });
      setSent({ pattern, text: describe(message) });
      setStatus('Sending through the table');
      const done = await app.play(pattern);
      setStatus(done ? 'Sent' : 'Stopped');
    } catch (error) {
      setStatus(error instanceof HapticError ? error.message : 'Could not send this message');
    }
  }

  // ---------------------------------------------------------------- measure

  const spec: ProbeSpec = { symbolMs: Number(symbol), bits: PROBE_BITS, seed: PROBE_SEED };

  async function sendProbe() {
    const wave = probeWaveform(spec);
    const seconds = Math.round(wave.timings.reduce((a, b) => a + b, 0) / 1000);
    setStatus(`Sending ${PROBE_BITS} test bits, about ${seconds} seconds`);
    try {
      await playRaw(wave.timings, wave.amplitudes);
    } catch {
      setStatus('This device could not vibrate the test pattern');
    }
  }

  function finishProbe(s: SenseResult) {
    const p = probe.current;
    if (!p) return;
    const reading = readProbe(s.segments, p.spec);
    const run: LinkRun = {
      at: new Date().toISOString(),
      symbolMs: p.spec.symbolMs,
      bits: reading.expected.length,
      errors: reading.errors,
      ber: reading.ber,
      bitsPerSecond: reading.bitsPerSecond,
      synced: reading.synced,
      snr: s.snr,
      sampleRate: s.sampleRate,
      surface: place.current.surface.trim(),
      distanceCm: place.current.distance.trim(),
      source: source.current,
    };
    setRuns((r) => {
      const next = [run, ...r].slice(0, 200);
      saveLinkRuns(next);
      return next;
    });
    stopAll();
    setStatus(
      reading.synced
        ? `${SOURCE_NOTE[source.current]}Probe read: ${reading.errors} of ${reading.expected.length} bits wrong`
        : 'A vibration was felt but the start of the probe was not found',
    );
  }

  async function listenProbe(sim: boolean) {
    if (!(await open(sim))) return;
    probe.current = { spec, buffer: [], checkedAt: 0 };
    setProbing(true);
    if (!sim) {
      setStatus('Waiting for the probe. Now press "Send test bits" on the other phone.');
      return;
    }
    setStatus('Simulated probe playing');
    const samples = simulateAccel(probeSegments(spec), { leadMs: 800, tailMs: 2200, seed: 11 });
    stopSource.current = replay(samples, feed, () => {
      stopSource.current = null;
    });
  }

  async function exportRuns() {
    const head = 'at,source,surface,distance_cm,symbol_ms,bits_per_second,bits,errors,ber,synced,snr,sample_rate_hz';
    const quote = (text: string) => `"${text.replace(/"/g, '""')}"`;
    const lines = runs.map((r) =>
      [r.at, r.source, quote(r.surface), quote(r.distanceCm), r.symbolMs, r.bitsPerSecond.toFixed(2), r.bits, r.errors, r.ber.toFixed(4), r.synced, r.snr.toFixed(1), r.sampleRate.toFixed(0)].join(','),
    );
    const how = await exportText(`sparsh-link-${new Date().toISOString().slice(0, 10)}.csv`, [head, ...lines].join('\n') + '\n');
    app.showToast(how === 'shared' ? 'Link results shared' : 'Link results downloaded');
  }

  async function exportRaw() {
    const lines = raw.current.map((p) => `${p.t.toFixed(2)},${p.x.toFixed(4)},${p.y.toFixed(4)},${p.z.toFixed(4)}`);
    const how = await exportText(`sparsh-raw-${source.current}-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.csv`, ['t_ms,x,y,z', ...lines].join('\n') + '\n');
    app.showToast(how === 'shared' ? 'Raw recording shared' : 'Raw recording downloaded');
  }

  const real = runs.filter((r) => r.source === 'sensor' && r.synced);
  const best = chooseSymbolMs(real.map((r) => ({ symbolMs: r.symbolMs, ber: r.ber })));
  const busy = listening || probing;

  const scope = (
    <div className="b-scope-box">
      <div className="b-scope-head">
        <p className="b-sub">What this phone feels</p>
        {shownSource !== 'sensor' && <span className="b-tag">{shownSource === 'simulated' ? 'Simulated signal' : 'Replayed recording'}</span>}
      </div>
      <Scope view={view} />
      <dl className="facts b-facts2">
        <div>
          <dt>Signal</dt>
          <dd data-testid="link-signal">{view?.hasSignal ? `${view.snr.toFixed(0)}x over noise` : view && Number.isFinite(view.snr) && view.snr > 0 ? `none (${view.snr.toFixed(1)}x, too weak)` : 'none'}</dd>
        </div>
        <div>
          <dt>Sensor rate</dt>
          <dd>{view && view.sampleRate > 0 ? `${view.sampleRate.toFixed(0)} Hz` : '-'}</dd>
        </div>
      </dl>
    </div>
  );

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Link</h1>
        <p>Send a message from one phone to another through the table they lie on. No Wi-Fi, Bluetooth or internet.</p>
      </header>

      <Card>
        <div className="b-seg">
          <Choice
            label="This phone will"
            value={role}
            options={[
              { value: 'receive', label: 'Receive' },
              { value: 'send', label: 'Send' },
              { value: 'measure', label: 'Measure' },
            ]}
            onChange={(r) => {
              stopAll();
              app.stop();
              setStatus('');
              setRole(r);
            }}
          />
        </div>
        <p className="meta" data-testid="link-sensor">
          {info === null ? 'Checking the motion sensor...' : info.available ? `Motion sensor: ${info.label}` : 'No motion sensor here: only the simulated table can be tried.'}
        </p>
        <p className="status" role="status" aria-live="polite" data-testid="link-status" hidden={!status}>
          {status}
        </p>
      </Card>

      {role === 'receive' && (
        <>
          <Card title="Listen through the table">
            <p className="note">Lay both phones flat on the same hard table, 10 to 30 cm apart.</p>
            {listening ? (
              <button type="button" className="btn btn-stop btn-wide" onClick={() => { stopAll(); setStatus('Stopped listening'); }}>
                Stop listening
              </button>
            ) : (
              <button type="button" className="btn btn-primary btn-wide" onClick={() => void listen()} disabled={noSensor || info === null}>
                Start listening
              </button>
            )}
            <button type="button" className="btn btn-wide" onClick={() => void simulateMessage()} disabled={busy}>
              Try a simulated table
            </button>
            {scope}
            <details className="b-help">
              <summary>How this works</summary>
              <p>The sending phone vibrates. This phone feels that vibration through the table with its motion sensor and reads it with the same decoder that reads a pattern felt by hand.</p>
              <p>Lift this phone and it stops hearing: the message travels through the table, not the air.</p>
              <p>The simulated table is a software model of a motor and a sensor. It shows the decoder working; it is not a measurement.</p>
            </details>
          </Card>

          <Card title="Read from the table">
            {heard.length === 0 ? (
              <p className="note">Messages this phone reads appear here.</p>
            ) : (
              <ul className="heard" data-testid="link-heard">
                {heard.map((h) => (
                  <li key={h.id} className="reading b-heard-item">
                    <p className={`reading-title${h.ok ? '' : ' reading-miss'}`}>{h.title}</p>
                    <p className="meta">
                      {SOURCE_NOTE[h.source]}
                      {h.ok ? 'Felt' : 'Reason'}: {h.spelled}. Signal {h.snr.toFixed(0)}x, {h.hz.toFixed(0)} Hz.
                    </p>
                    {h.json && (
                      <details>
                        <summary>Show the JSON</summary>
                        <code className="code code-inline">{h.json}</code>
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}

      {role === 'send' && (
        <Card title="Send through the table">
          <p className="note">Lay this phone flat on the same table as the receiver.</p>
          <Choice
            label="Message"
            value={kind}
            options={[
              { value: 'code', label: 'A code' },
              { value: 'battery', label: 'Battery' },
              { value: 'time', label: 'Time' },
            ]}
            onChange={setKind}
          />
          {kind === 'code' && (
            <label className="field">
              <span>Code, 0 to 999</span>
              <input inputMode="numeric" maxLength={3} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} aria-label="Code to send" />
            </label>
          )}
          <Choice label="Short pulse, ms" value={tempo} options={TEMPOS.map((t) => ({ value: t, label: t }))} onChange={setTempo} />
          {app.playback ? (
            <button type="button" className="btn btn-stop btn-wide" onClick={app.stop}>
              Stop
            </button>
          ) : (
            <button type="button" className="btn btn-primary btn-wide" onClick={() => void send()}>
              Send it
            </button>
          )}
          {sent && (
            <div className="b-stack">
              <p className="reading-title">{sent.text}</p>
              <Ribbon pattern={sent.pattern} playback={app.playback} />
              <p className="meta">Takes {(sent.pattern.durationMs / 1000).toFixed(1)} seconds.</p>
            </div>
          )}
          <details className="b-help">
            <summary>How this works</summary>
            <p>Every pulse plays at full strength and the message is said twice. The receiver only accepts it when both copies agree.</p>
            <p>A slower pulse travels further. Use Measure to find what this table and this pair of phones can carry.</p>
          </details>
        </Card>
      )}

      {role === 'measure' && (
        <>
          <Card title="Measure this table">
            <p className="note">Pick the same bit length on both phones and start the listener first.</p>
            <Choice label="One bit lasts, ms" value={symbol} options={SYMBOLS.map((s) => ({ value: s, label: s }))} onChange={setSymbol} />
            <div className="field-row">
              <label className="field">
                <span>Surface</span>
                <input value={surface} maxLength={30} placeholder="wooden desk" onChange={(e) => setSurface(e.target.value)} />
              </label>
              <label className="field">
                <span>Distance, cm</span>
                <input inputMode="numeric" value={distance} maxLength={4} placeholder="20" onChange={(e) => setDistance(e.target.value.replace(/[^\d.]/g, ''))} />
              </label>
            </div>
            {probing ? (
              <button type="button" className="btn btn-stop btn-wide" onClick={() => { stopAll(); setStatus('Stopped'); }}>
                Stop
              </button>
            ) : (
              <button type="button" className="btn btn-primary btn-wide" onClick={() => void listenProbe(false)} disabled={noSensor || info === null}>
                Listen for test bits
              </button>
            )}
            <button type="button" className="btn btn-wide" onClick={() => void sendProbe()} disabled={busy}>
              Send test bits
            </button>
            <button type="button" className="btn btn-wide" onClick={() => void listenProbe(true)} disabled={busy}>
              Run on the simulated table
            </button>
            {scope}
            <details className="b-help">
              <summary>How this works</summary>
              <p>One phone vibrates {PROBE_BITS} known test bits. The other phone listens and counts how many it reads wrong.</p>
              <p>Shorter bits are faster but break sooner. Repeat at a few lengths to find the fastest one this table carries with few errors.</p>
              <p>Simulated runs are saved for comparison but never counted as measurements.</p>
            </details>
          </Card>

          <Card title="Link results">
            {runs.length === 0 ? (
              <p className="note">No runs yet. Results stay on this phone until you export them.</p>
            ) : (
              <>
                <p className="note" data-testid="link-best">
                  {best === null
                    ? 'No measured run with 5% errors or fewer yet. Simulated runs are not counted.'
                    : `Fastest measured speed with 5% errors or fewer: ${best} ms per bit (${(1000 / best).toFixed(1)} bits per second).`}
                </p>
                <div className="table-wrap">
                  <table className="table" data-testid="link-runs">
                    <thead>
                      <tr>
                        <th>ms/bit</th>
                        <th>Wrong</th>
                        <th>Signal</th>
                        <th>Where</th>
                      </tr>
                    </thead>
                    <tbody>
                      {runs.slice(0, 12).map((r) => (
                        <tr key={r.at}>
                          <td>{r.symbolMs}</td>
                          <td>{r.synced ? `${r.errors}/${r.bits}` : 'no sync'}</td>
                          <td>{r.snr.toFixed(0)}x</td>
                          <td>{r.source !== 'sensor' ? r.source : [r.surface, r.distanceCm && `${r.distanceCm} cm`].filter(Boolean).join(', ') || 'not noted'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="row">
                  <button type="button" className="btn" onClick={() => void exportRuns()}>
                    Export CSV
                  </button>
                  <button type="button" className="btn" onClick={() => void exportRaw()}>
                    Raw samples
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setRuns([]);
                      saveLinkRuns([]);
                    }}
                  >
                    Clear
                  </button>
                </div>
              </>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
