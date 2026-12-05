// The lab: run the blind recognition study, read the results, and tune the
// app to this phone's motor.

import { useMemo, useState } from 'react';
import {
  compile,
  compileFrame,
  defaultProfile,
  formatProportion,
  makePlan,
  makeTiming,
  studyMessage,
  summarize,
  toCsv,
} from '../engine';
import type { CodebookId, ConditionSummary, Pattern, Proportion, StudyItem, Trial } from '../engine';
import { exportText } from '../platform/export';
import { loadSession, saveSession } from '../platform/storage';
import type { StudySession } from '../platform/storage';
import { Card, Choice, Keypad, Orb } from './parts';
import { useApp } from './state';
import './css/screens-b.css';

type Section = 'study' | 'results' | 'device';

const CODE_NAME: Record<string, string> = {
  bar5: 'Sparsh code (long = 5)',
  count: 'Counting code (baseline)',
};

const CODE_SHORT: Record<string, string> = {
  bar5: 'Sparsh code',
  count: 'Counting code',
};

/** Every participant gets the same tempo, so the two codes are compared fairly. */
const STUDY_UNIT_MS = 150;

export function LabScreen() {
  const [section, setSection] = useState<Section>('study');
  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Lab</h1>
        <p>Measure how well people read the patterns, and fit the app to this phone.</p>
      </header>
      <div className="b-seg b-seg-quiet">
        <Choice
          label="Section"
          value={section}
          options={[
            { value: 'study', label: 'Blind test' },
            { value: 'results', label: 'Results' },
            { value: 'device', label: 'This phone' },
          ]}
          onChange={setSection}
        />
      </div>
      {section === 'study' && <Study />}
      {section === 'results' && <Results onStart={() => setSection('study')} />}
      {section === 'device' && <Device />}
    </div>
  );
}

/* ------------------------------------------------------------------ study */

type Step = 'ready' | 'answer' | 'feedback';

function blockKey(item: StudyItem): string {
  return `${item.condition}-${item.phase}`;
}

function Study() {
  const app = useApp();
  const [session, setSessionState] = useState<StudySession | null>(loadSession);
  const [code, setCode] = useState('');
  const [first, setFirst] = useState<CodebookId | 'auto'>('auto');
  const [step, setStep] = useState<Step>('ready');
  const [entry, setEntry] = useState('');
  const [replays, setReplays] = useState(0);
  const [answerFrom, setAnswerFrom] = useState(0);
  const [introSeen, setIntroSeen] = useState<string | null>(null);
  const [lastTrial, setLastTrial] = useState<Trial | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);

  const timing = useMemo(() => makeTiming({ unit: STUDY_UNIT_MS }, app.device), [app.device]);
  const participants = useMemo(() => new Set(app.trials.map((t) => t.participant)), [app.trials]);

  function setSession(next: StudySession | null) {
    saveSession(next);
    setSessionState(next);
  }

  const item = session ? session.plan.items[session.cursor] ?? null : null;
  const pattern = useMemo<Pattern | null>(
    () => (item ? compile(studyMessage(item.target), { codebook: item.condition, timing, device: app.device }) : null),
    [item, timing, app.device],
  );

  function begin() {
    const participant = code.trim();
    if (!participant) return;
    // Alternate which code comes first, so practice effects cancel out across people.
    const orderIndex = first === 'auto' ? participants.size : first === 'bar5' ? 0 : 1;
    setSession({ plan: makePlan(participant, orderIndex), cursor: 0 });
    setStep('ready');
    setIntroSeen(null);
    setLastTrial(null);
  }

  async function playItem(isReplay: boolean) {
    if (!pattern) return;
    if (isReplay) setReplays((r) => r + 1);
    const finished = await app.play(pattern);
    if (finished) {
      setAnswerFrom(performance.now());
      setStep('answer');
    }
  }

  function submit(answer: number | null) {
    if (!session || !item || !pattern) return;
    const trial: Trial = {
      participant: session.plan.participant,
      condition: item.condition,
      phase: item.phase,
      index: item.index,
      target: item.target,
      heldOut: item.heldOut,
      answer,
      replays,
      responseMs: Math.round(performance.now() - answerFrom),
      patternMs: pattern.durationMs,
      unitMs: timing.unit,
      device: app.device.label,
      timestamp: new Date().toISOString(),
    };
    app.setTrials((t) => [...t, trial]);
    setLastTrial(trial);
    setEntry('');
    setReplays(0);
    if (item.phase === 'train') setStep('feedback');
    else advance();
  }

  function advance() {
    if (!session) return;
    setSession({ ...session, cursor: session.cursor + 1 });
    setStep('ready');
  }

  const busy = app.playback !== null;

  if (!session) {
    const duplicate = participants.has(code.trim());
    return (
      <>
        <Card title="Start a participant">
          {!app.device.hasVibrator && (
            <p className="status status-bad">This device cannot vibrate. Run the real test in the Android app; here you can only rehearse the steps.</p>
          )}
          <p className="note">About 15 minutes per person. Every answer is saved on this phone as it is given.</p>
          <label className="field">
            <span>Participant code (not a name)</span>
            <input value={code} onChange={(e) => setCode(e.target.value.slice(0, 12))} placeholder="P01" autoCapitalize="characters" autoCorrect="off" />
          </label>
          {duplicate && <p className="status status-bad">This code already has saved answers. Use a new code for a new person.</p>}
          <Choice
            label="Which code first"
            value={first}
            options={[
              { value: 'auto', label: 'Alternate (recommended)' },
              { value: 'bar5', label: 'Sparsh' },
              { value: 'count', label: 'Counting' },
            ]}
            onChange={setFirst}
          />
          <button type="button" className="btn btn-primary btn-wide" onClick={begin} disabled={!code.trim() || duplicate}>
            Start
          </button>
          <details className="b-help">
            <summary>How the test works</summary>
            <ol>
              <li>The participant is blindfolded and wears earphones playing noise, because a motor can be heard.</li>
              <li>You hold this screen. They hold the phone by its edges and say what they feel. You type it.</li>
              <li>Two codes are tested: Sparsh, and a baseline that just counts pulses.</li>
              <li>Each code: 10 training patterns with the answer told, then 12 test patterns with no feedback.</li>
              <li>Six of the 12 test values were never trained. They show whether the rule was learned.</li>
            </ol>
          </details>
        </Card>
      </>
    );
  }

  if (!item || !pattern) {
    return (
      <Card title="Participant finished" tone="good">
        <p className="lead">
          {session.plan.participant} is done. All {session.plan.items.length} answers are saved.
        </p>
        <button
          type="button"
          className="btn btn-primary btn-wide"
          onClick={() => {
            setSession(null);
            setCode('');
          }}
        >
          Next participant
        </button>
      </Card>
    );
  }

  const total = session.plan.items.length;
  const key = blockKey(item);
  const blockItems = session.plan.items.filter((i) => blockKey(i) === key);
  const blocks = session.plan.items.filter((i, n, all) => n === 0 || blockKey(all[n - 1]!) !== blockKey(i));
  const blockAt = blocks.findIndex((b) => blockKey(b) === key);

  if (item.index === 0 && introSeen !== key && step === 'ready') {
    return (
      <Card title={item.phase === 'train' ? 'Training block' : 'Test block'}>
        <p className="lead">{CODE_NAME[item.condition]}</p>
        <p>
          {item.phase === 'train'
            ? `${blockItems.length} patterns. After each answer, tell the participant the right value.`
            : `${blockItems.length} patterns. Give no feedback at all during this block.`}
        </p>
        {item.phase === 'train' && (
          <p className="note">
            {item.condition === 'bar5'
              ? 'Explain the rule first: a long pulse is five, a short pulse is one, two longs is zero. Tens come first, then ones.'
              : 'Explain the rule first: count the pulses. Ten pulses is zero. Tens come first, then ones.'}
          </p>
        )}
        <button type="button" className="btn btn-primary btn-wide" onClick={() => setIntroSeen(key)}>
          Begin block
        </button>
        <ol className="b-blocks" aria-label={`Block ${blockAt + 1} of ${blocks.length} for ${session.plan.participant}`}>
          {blocks.map((b, n) => (
            <li key={blockKey(b)} className={n < blockAt ? 'b-done' : n === blockAt ? 'b-now' : ''}>
              <span aria-hidden="true">{n + 1}</span>
              <span>
                {CODE_SHORT[b.condition] ?? b.condition}, {b.phase === 'train' ? 'training' : 'test'}
                {n < blockAt ? ' (done)' : ''}
              </span>
            </li>
          ))}
        </ol>
      </Card>
    );
  }

  return (
    <>
      <Card>
        <div className="b-trial-head">
          <strong>
            {item.phase === 'train' ? 'Training' : 'Test'} {item.index + 1} of {blockItems.length}
          </strong>
          <span className="note">
            Block {blockAt + 1} of {blocks.length}
          </span>
        </div>
        <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={session.cursor} aria-label="Study progress">
          <i style={{ width: `${(session.cursor / total) * 100}%` }} />
        </div>
        <p className="meta">
          {session.plan.participant}, {CODE_NAME[item.condition]}
        </p>

        <div className="stage stage-small">
          <Orb playback={app.playback} idleLabel={step === 'ready' ? 'Ready' : 'Answer now'} />
        </div>

        {step === 'ready' && (
          <button type="button" className="btn btn-primary btn-wide" onClick={() => void playItem(false)} disabled={busy}>
            Play pattern
          </button>
        )}

        {step === 'answer' && (
          <>
            <p className="lead">Type what the participant says.</p>
            <Keypad value={entry} onChange={setEntry} maxLength={2} onSubmit={() => submit(Number(entry))} submitLabel="Save" disabled={busy} />
            <div className="row">
              <button type="button" className="btn" onClick={() => void playItem(true)} disabled={busy}>
                Play again ({replays})
              </button>
              <button type="button" className="btn" onClick={() => submit(null)} disabled={busy}>
                No answer
              </button>
            </div>
          </>
        )}

        {step === 'feedback' && lastTrial && (
          <div className={`feedback ${lastTrial.answer === lastTrial.target ? 'feedback-good' : 'feedback-bad'}`} role="status">
            <p className="feedback-title">Tell them: it was {lastTrial.target}.</p>
            <p>They said: {lastTrial.answer === null ? 'no answer' : lastTrial.answer}</p>
            <button type="button" className="btn btn-primary btn-wide" onClick={advance}>
              Next
            </button>
          </div>
        )}
      </Card>

      <Card>
        {confirmStop ? (
          <div className="row">
            <button
              type="button"
              className="btn btn-stop"
              onClick={() => {
                app.stop();
                setSession(null);
                setConfirmStop(false);
              }}
            >
              Yes, end this session
            </button>
            <button type="button" className="btn" onClick={() => setConfirmStop(false)}>
              Keep going
            </button>
          </div>
        ) : (
          <button type="button" className="link" onClick={() => setConfirmStop(true)}>
            End this session early (answers so far stay saved)
          </button>
        )}
      </Card>
    </>
  );
}

/* ---------------------------------------------------------------- results */

function topConfusions(summary: ConditionSummary): { played: number; answered: number; count: number }[] {
  const out: { played: number; answered: number; count: number }[] = [];
  summary.confusion.forEach((row, played) =>
    row.forEach((count, answered) => {
      if (played !== answered && count > 0) out.push({ played, answered, count });
    }),
  );
  return out.sort((a, b) => b.count - a.count).slice(0, 5);
}

const pct = (v: number) => Math.round(v * 100);

/** One code's share of right answers as a bar, with its Wilson 95% interval drawn as a thin line. */
function Bar({ label, x, baseline }: { label: string; x: Proportion; baseline: boolean }) {
  const has = x.p !== null && x.low !== null && x.high !== null;
  return (
    <div className={`b-bar${baseline ? ' b-bar-base' : ''}`}>
      <div className="b-bar-label">
        <span>{label}</span>
        <b>{has ? `${pct(x.p!)}%` : 'no data'}</b>
      </div>
      <div className="b-bar-track" aria-hidden="true">
        {has ? (
          <>
            <div className="b-bar-fill" style={{ width: `${x.p! * 100}%` }} />
            <div className="b-bar-ci" style={{ left: `${x.low! * 100}%`, width: `${(x.high! - x.low!) * 100}%` }} />
          </>
        ) : (
          <span className="b-bar-empty">No test answers yet</span>
        )}
      </div>
      {has && (
        <p className="b-bar-meta">
          {x.k} of {x.n} right. 95% interval {pct(x.low!)} to {pct(x.high!)}%.
        </p>
      )}
    </div>
  );
}

const EMPTY: Proportion = { k: 0, n: 0, p: null, low: null, high: null };

function Results({ onStart }: { onStart: () => void }) {
  const app = useApp();
  const [confirmClear, setConfirmClear] = useState(false);
  const summaries = useMemo(() => summarize(app.trials), [app.trials]);
  const people = new Set(app.trials.map((t) => t.participant)).size;

  async function exportCsv() {
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      const how = await exportText(`sparsh-trials-${stamp}.csv`, toCsv(app.trials));
      app.showToast(how === 'downloaded' ? 'CSV downloaded.' : 'CSV ready to share.');
    } catch {
      app.showToast('Export did not complete.');
    }
  }

  if (app.trials.length === 0) {
    return (
      <Card title="No results yet">
        <p className="note">Run the blind test with at least two participants, so each code is played first once. Nothing here is filled in with sample numbers.</p>
        <button type="button" className="btn btn-primary btn-wide" onClick={onStart}>
          Open the blind test
        </button>
      </Card>
    );
  }

  const byCode = (id: string) => summaries.find((s) => s.condition === id);
  const metrics: { title: string; pick: (s: ConditionSummary) => Proportion }[] = [
    { title: 'Whole value right', pick: (s) => s.overall },
    { title: 'Values never trained', pick: (s) => s.heldOut },
  ];

  return (
    <>
      <Card title="Recognition accuracy">
        <p className="lead">
          {people} participant{people === 1 ? '' : 's'}, {app.trials.length} answers on this phone.
        </p>
        <p className="note">Test patterns only. The thin line on each bar is the 95% interval.</p>
        <div className="b-chart">
          {metrics.map((m) => (
            <div className="b-metric" key={m.title}>
              <h3 className="b-sub">{m.title}</h3>
              {['bar5', 'count'].map((id) => {
                const s = byCode(id);
                return <Bar key={id} label={CODE_NAME[id]!} x={s ? m.pick(s) : EMPTY} baseline={id === 'count'} />;
              })}
            </div>
          ))}
        </div>
        <details className="b-help">
          <summary>How to read this</summary>
          <p>Each bar is the share of test patterns where the participant gave the whole two-digit value right. Training answers are not counted.</p>
          <p>"Values never trained" uses only the six test values that were never played during training, so it shows whether the rule itself was learned.</p>
          <p>Intervals are Wilson 95% intervals. With few participants they are wide, and that width is the honest result.</p>
        </details>
      </Card>
      <Card title="Detail by code">
        {summaries.map((s) => (
          <div className="result" key={s.condition}>
            <h3>{CODE_NAME[s.condition] ?? s.condition}</h3>
            <dl className="facts">
              <div>
                <dt>Whole value right (test)</dt>
                <dd>{formatProportion(s.overall)}</dd>
              </div>
              <div>
                <dt>Values that were trained</dt>
                <dd>{formatProportion(s.seen)}</dd>
              </div>
              <div>
                <dt>Values never trained</dt>
                <dd>{formatProportion(s.heldOut)}</dd>
              </div>
              <div>
                <dt>Single digits right</dt>
                <dd>{formatProportion(s.perDigit)}</dd>
              </div>
              <div>
                <dt>Pattern length</dt>
                <dd>{s.meanPatternMs === null ? 'no data' : `${(s.meanPatternMs / 1000).toFixed(1)} s on average`}</dd>
              </div>
              <div>
                <dt>Time to answer</dt>
                <dd>{s.meanResponseMs === null ? 'no data' : `${(s.meanResponseMs / 1000).toFixed(1)} s on average`}</dd>
              </div>
            </dl>
            {topConfusions(s).length > 0 && (
              <p className="note">
                Most mixed up: {topConfusions(s).map((c) => `${c.played} heard as ${c.answered} (${c.count})`).join(', ')}.
              </p>
            )}
          </div>
        ))}
      </Card>
      <Card title="Data">
        <p className="note">The CSV has one row per answer. On a laptop, "npm run analyze file.csv" adds confusion matrices.</p>
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={() => void exportCsv()}>
            Export CSV
          </button>
          {confirmClear ? (
            <>
              <button
                type="button"
                className="btn btn-stop"
                onClick={() => {
                  app.setTrials(() => []);
                  setConfirmClear(false);
                }}
              >
                Yes, delete all answers
              </button>
              <button type="button" className="btn" onClick={() => setConfirmClear(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className="btn" onClick={() => setConfirmClear(true)}>
              Delete all answers
            </button>
          )}
        </div>
      </Card>
    </>
  );
}

/* ----------------------------------------------------------------- device */

const TEST_PULSES = [60, 80, 100, 120, 150, 200];

function Device() {
  const app = useApp();
  const busy = app.playback !== null;

  async function testPulse(ms: number) {
    // Three equal pulses with equal gaps, outside any codebook limits.
    const timing = { ...makeTiming({ unit: 150 }, app.device), unit: ms, intraGap: Math.max(ms, 100) };
    await app.play(compileFrame({ slots: [{ name: 'digit', glyph: 'SSS', label: `${ms} ms test` }] }, { timing, device: app.device }));
  }

  return (
    <>
      <Card title="What this phone can do">
        <dl className="facts">
          <div>
            <dt>Device</dt>
            <dd>{app.deviceReady ? app.device.label : 'checking...'}</dd>
          </div>
          <div>
            <dt>Vibration motor</dt>
            <dd>{app.device.hasVibrator ? 'yes' : 'no'}</dd>
          </div>
          <div>
            <dt>Strength control</dt>
            <dd>{app.device.hasAmplitudeControl ? 'yes: short pulses play softer' : 'no: rhythm only'}</dd>
          </div>
          <div>
            <dt>Shortest pulse used</dt>
            <dd>{app.device.minPulseMs} ms</dd>
          </div>
        </dl>
      </Card>

      <Card title="Motor test">
        <p className="note">Play each length, then pick the shortest you feel as three separate pulses.</p>
        <div className="pulse-grid">
          {TEST_PULSES.map((ms) => (
            <button key={ms} type="button" className="chip" onClick={() => void testPulse(ms)} disabled={busy || !app.device.hasVibrator}>
              {ms} ms
            </button>
          ))}
        </div>
        <Choice
          label="Shortest pulse I can feel"
          value={app.settings.minPulseMs === null ? 'auto' : String(app.settings.minPulseMs)}
          options={[{ value: 'auto', label: 'Automatic' }, ...TEST_PULSES.slice(1).map((ms) => ({ value: String(ms), label: `${ms}` }))]}
          onChange={(v) => app.setSettings((s) => ({ ...s, minPulseMs: v === 'auto' ? null : Number(v) }))}
        />
        <details className="b-help">
          <summary>How this works</summary>
          <p>Each button plays three equal pulses of one length. Motors differ: some cannot start and stop fast enough for very short pulses to feel separate.</p>
          <p>The language never uses a pulse shorter than the one you pick. Automatic uses the default for this phone.</p>
        </details>
      </Card>

      <Card title="Tempo and help">
        <label className="field">
          <span>Short pulse: {app.profile.unit} ms (playing at {app.timing.unit} ms)</span>
          <input
            type="range"
            min={120}
            max={260}
            step={10}
            value={app.profile.unit}
            onChange={(e) => app.setProfile((p) => ({ ...p, unit: Number(e.target.value), sinceTempoChange: 0 }))}
          />
        </label>
        <Choice
          label="Adapt to my mistakes"
          value={app.profile.autoAdapt ? 'on' : 'off'}
          options={[
            { value: 'on', label: 'On' },
            { value: 'off', label: 'Off' },
          ]}
          onChange={(v) => app.setProfile((p) => ({ ...p, autoAdapt: v === 'on' }))}
        />
        <Choice
          label="Chunk short pulses in pairs"
          value={app.profile.group ? 'on' : 'off'}
          options={[
            { value: 'on', label: 'On' },
            { value: 'off', label: 'Off' },
          ]}
          onChange={(v) => app.setProfile((p) => ({ ...p, group: v === 'on' }))}
        />
        <Choice
          label="Sound preview (for screens with no motor)"
          value={app.settings.sound ? 'on' : 'off'}
          options={[
            { value: 'on', label: 'On' },
            { value: 'off', label: 'Off' },
          ]}
          onChange={(v) => app.setSettings((s) => ({ ...s, sound: v === 'on' }))}
        />
        <p className="note">Keep sound off during the blind test.</p>
        <button
          type="button"
          className="btn"
          onClick={() => {
            app.setProfile(() => defaultProfile());
            app.showToast('Profile reset to defaults.');
          }}
        >
          Reset my profile
        </button>
      </Card>

      <Card title="About">
        <p className="note">Everything stays on this phone. The app has no account, no server and sends no data.</p>
        <p className="note">Not yet evaluated with blind users. The study here measures blindfolded sighted participants.</p>
        <details className="b-help">
          <summary>What Sparsh is</summary>
          <p>
            Sparsh is a haptic language layer: a JSON message becomes a vibration rhythm, and taps come back as JSON. It is designed for blind screen-reader users who want the battery level or the time without the phone speaking aloud.
          </p>
        </details>
      </Card>
    </>
  );
}
