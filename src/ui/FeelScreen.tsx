// The everyday screen: two big buttons. Ask for the battery level or the time
// and feel the answer, without the phone speaking.

import { useEffect, useState } from 'react';
import { HapticError, describe } from '../engine';
import type { Message, Pattern } from '../engine';
import { batteryLevel } from '../platform/haptics';
import { Card, Choice, HowItWorks, Orb, Ribbon } from './parts';
import './css/screens-a.css';
import { useApp } from './state';

interface Shown {
  pattern: Pattern;
  text: string;
  note?: string;
}

export function FeelScreen({ incoming, onIncomingDone }: { incoming: Message | null; onIncomingDone: () => void }) {
  const app = useApp();
  const [shown, setShown] = useState<Shown | null>(null);
  const [reveal, setReveal] = useState(true);
  const [status, setStatus] = useState('');

  async function run(message: unknown, note?: string) {
    try {
      const pattern = app.build(message);
      setShown({ pattern, text: describe(message), note });
      setStatus('Pattern playing');
      const finished = await app.play(pattern);
      setStatus(finished ? 'Pattern finished' : 'Pattern stopped');
    } catch (error) {
      setStatus(error instanceof HapticError ? error.message : 'Could not play this message');
    }
  }

  async function playBattery() {
    const level = await batteryLevel();
    if (level === null) {
      await run({ type: 'battery', value: 73, detail: app.profile.detail }, 'This browser does not share the battery level. You felt a sample value, not your battery.');
    } else {
      await run({ type: 'battery', value: level, detail: app.profile.detail });
    }
  }

  async function playTime() {
    const now = new Date();
    await run({ type: 'time', hour: now.getHours(), minute: now.getMinutes(), detail: app.profile.detail });
  }

  // A message that arrived by link or QR code.
  useEffect(() => {
    if (incoming) setShown({ pattern: app.build(incoming), text: describe(incoming) });
    // Rebuilding on every profile change is not wanted here: the link is shown once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incoming]);

  const busy = app.playback !== null;

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Feel it</h1>
        <p>Tap Battery or Time, then hold the phone. The answer comes as vibration, not voice.</p>
      </header>

      {incoming && (
        <Card title="Message received" tone="good">
          <p className="lead">A link sent this phone a message.</p>
          <div className="row">
            <button type="button" className="btn btn-primary" onClick={() => void run(incoming).then(onIncomingDone)} disabled={busy}>
              Play it
            </button>
            <button type="button" className="btn" onClick={onIncomingDone}>
              Dismiss
            </button>
          </div>
        </Card>
      )}

      <div className="stage">
        <Orb playback={app.playback} idleLabel="Ready" />
        <p className="sr-only" role="status" aria-live="polite">
          {status}
        </p>
      </div>

      <div className="big-row">
        <button type="button" className="big big-battery" onClick={() => void playBattery()} disabled={busy}>
          <span className="big-icon" aria-hidden="true">
            <i /><i /><i /><i />
          </span>
          <span className="big-title">Battery</span>
          <span className="big-sub">Feel the level</span>
        </button>
        <button type="button" className="big big-time" onClick={() => void playTime()} disabled={busy}>
          <span className="big-icon big-clock" aria-hidden="true" />
          <span className="big-title">Time</span>
          <span className="big-sub">Feel the hour</span>
        </button>
      </div>

      {busy && (
        <button type="button" className="btn btn-stop" onClick={app.stop}>
          Stop
        </button>
      )}

      {shown ? (
        <Card
          title="Last pattern"
          aside={
            <button type="button" className="link" onClick={() => setReveal((r) => !r)} aria-pressed={reveal}>
              {reveal ? 'Hide the answer' : 'Show the answer'}
            </button>
          }
        >
          {reveal ? <p className="answer">{shown.text}</p> : <p className="answer answer-hidden">Hidden. Trust your hand.</p>}
          <Ribbon pattern={shown.pattern} playback={app.playback} labels={reveal} />
          <p className="meta">
            Lasts {(shown.pattern.durationMs / 1000).toFixed(1)} s. Short pulse {shown.pattern.timing.unit} ms.
          </p>
          {shown.note && <p className="note">{shown.note}</p>}
          <button type="button" className="btn" onClick={() => void app.play(shown.pattern)} disabled={busy}>
            Play again
          </button>
        </Card>
      ) : (
        <p className="a-empty">The last pattern you felt shows here, drawn as dots and bars, so you can check it by sight.</p>
      )}

      <Card title="Settings">
        <Choice
          label="Where is the phone?"
          value={app.profile.autoEnvironment ? 'auto' : app.profile.environment}
          options={[
            { value: 'still', label: 'Phone in hand' },
            { value: 'moving', label: 'Pocket or walking' },
            { value: 'auto', label: 'Detect' },
          ]}
          onChange={(v) =>
            app.setProfile((p) => (v === 'auto' ? { ...p, autoEnvironment: true } : { ...p, autoEnvironment: false, environment: v }))
          }
        />
        <Choice
          label="How much detail"
          value={app.profile.detail}
          options={[
            { value: 'exact', label: 'Exact' },
            { value: 'coarse', label: 'Quick (about)' },
          ]}
          onChange={(detail) => app.setProfile((p) => ({ ...p, detail }))}
        />
        <p className="note" data-testid="env-note">
          {app.profile.autoEnvironment &&
            (app.motionError
              ? `Cannot detect: ${app.motionError}. `
              : app.motionSpread === null
                ? 'Checking the motion sensor for 2 seconds. Until then: '
                : `Detected: ${app.profile.environment === 'moving' ? 'moving' : 'still'} (shake ${app.motionSpread.toFixed(1)} m/s\u00b2). `)}
          {app.profile.environment === 'moving' ? 'Longer, full-strength pulses, played twice.' : 'Normal pulses, played once.'}
        </p>
        <HowItWorks>
          <p>
            <b>In a pocket or while walking</b>, a short buzz is easy to miss. Pulses get longer, play at full strength, and the
            whole pattern plays twice.
          </p>
          <p>
            <b>Detect</b> reads the motion sensor on this phone and switches between the two for you. Nothing leaves the
            phone.
          </p>
          <p>
            <b>Quick</b> plays only the tens, so the answer is shorter: a battery at 73 percent is felt as about 70, and 9:47 as
            about 9:40.
          </p>
        </HowItWorks>
      </Card>
    </div>
  );
}
