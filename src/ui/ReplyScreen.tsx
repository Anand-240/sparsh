// The way back: tap a rhythm on the pad and the app reads it as a message.

import { useEffect, useRef, useState } from 'react';
import {
  REPLIES,
  REPLY,
  calibrateLongFrom,
  decodeReply,
  decodeTappedNumber,
  spell,
} from '../engine';
import type { Glyph, ReplyValue, Tap } from '../engine';
import { Card, Choice, HowItWorks } from './parts';
import { useApp } from './state';

const MEANING: Record<ReplyValue, string> = {
  repeat: 'Say that again',
  ack: 'Got it',
  later: 'Remind me later',
  escalate: 'Urgent, get help',
};

/** Silence after the last tap that ends the reply. */
const DONE_AFTER_MS = 1300;

type Mode = 'reply' | 'number';
type Calibration = null | { step: 'short' | 'long'; short: number[]; long: number[] };

interface Reading {
  title: string;
  json: string | null;
  glyphs: Glyph[];
  confidence: number;
}

export function ReplyScreen() {
  const app = useApp();
  const [mode, setMode] = useState<Mode>('reply');
  const [taps, setTaps] = useState<Tap[]>([]);
  const [pressed, setPressed] = useState(false);
  const [reading, setReading] = useState<Reading | null>(null);
  const [calibration, setCalibration] = useState<Calibration>(null);

  const downAt = useRef<number | null>(null);
  const tapsRef = useRef<Tap[]>([]);
  const timer = useRef<number | null>(null);
  const padRef = useRef<HTMLButtonElement | null>(null);
  const longFrom = app.profile.tapLongFromMs;

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  function finish() {
    const all = tapsRef.current;
    tapsRef.current = [];
    setTaps([]);
    if (all.length === 0) return;

    if (mode === 'reply') {
      const r = decodeReply(all, { longFromMs: longFrom });
      setReading({
        title: r.reply ? MEANING[r.reply.value] : 'Not a known reply',
        json: r.reply ? JSON.stringify(r.reply) : null,
        glyphs: [r.glyph],
        confidence: r.confidence,
      });
      if (r.reply?.value === 'repeat' && app.last) void app.play(app.last);
    } else {
      const r = decodeTappedNumber(all, { longFromMs: longFrom });
      setReading({
        title: r.value === null ? 'Not a number' : `Number ${r.value}`,
        json: r.value === null ? null : JSON.stringify({ type: 'number', value: r.value }),
        glyphs: r.glyphs,
        confidence: r.confidence,
      });
    }
  }

  function calibrate(duration: number) {
    if (!calibration) return;
    if (calibration.step === 'short') {
      const short = [...calibration.short, duration];
      setCalibration(short.length >= 3 ? { step: 'long', short, long: [] } : { ...calibration, short });
      return;
    }
    const long = [...calibration.long, duration];
    if (long.length < 3) {
      setCalibration({ ...calibration, long });
      return;
    }
    const border = calibrateLongFrom(calibration.short, long);
    app.setProfile((p) => ({ ...p, tapLongFromMs: border }));
    app.showToast(`Your taps are now read with a ${border} ms border between short and long.`);
    setCalibration(null);
  }

  function down() {
    if (downAt.current !== null) return;
    downAt.current = performance.now();
    setPressed(true);
    setReading(null);
    if (timer.current !== null) window.clearTimeout(timer.current);
  }

  function up() {
    if (downAt.current === null) return;
    const tap: Tap = { down: downAt.current, up: performance.now() };
    downAt.current = null;
    setPressed(false);
    if (calibration) {
      calibrate(tap.up - tap.down);
      return;
    }
    tapsRef.current = [...tapsRef.current, tap];
    setTaps(tapsRef.current);
    timer.current = window.setTimeout(finish, DONE_AFTER_MS);
  }

  const live = taps.map((t) => (t.up - t.down >= longFrom ? 'L' : 'S')).join('');
  const padHint = calibration
    ? calibration.step === 'short'
      ? `Tap short, ${3 - calibration.short.length} more`
      : `Now hold long, ${3 - calibration.long.length} more`
    : pressed
      ? 'Holding...'
      : taps.length
        ? 'Keep going, or pause to finish'
        : 'Tap here';

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Reply</h1>
        <p>Answer without looking or speaking: tap a rhythm on the pad.</p>
      </header>

      <Card>
        <Choice
          label="What you are tapping"
          value={mode}
          options={[
            { value: 'reply', label: 'A reply' },
            { value: 'number', label: 'A number' },
          ]}
          onChange={(m) => {
            setMode(m);
            setReading(null);
          }}
        />
        <p className="note">A quick tap is short. A held press is long.</p>

        <button
          ref={padRef}
          type="button"
          className={`pad${pressed ? ' pad-down' : ''}${calibration ? ' pad-calibrating' : ''}`}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            down();
          }}
          onPointerUp={up}
          onPointerCancel={up}
          onKeyDown={(e) => {
            if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
              e.preventDefault();
              down();
            }
          }}
          onKeyUp={(e) => {
            if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault();
              up();
            }
          }}
          onContextMenu={(e) => e.preventDefault()}
          aria-label="Tap pad. Tap or hold to enter a rhythm."
        >
          <span className="pad-marks" aria-hidden="true">
            {live.split('').map((p, i) => (
              <i key={i} className={p === 'L' ? 'mini-long' : 'mini-short'} />
            ))}
          </span>
          <span className="pad-hint">{padHint}</span>
        </button>

        <div className="reading" role="status" aria-live="polite">
          {reading ? (
            <>
              <p className={`reading-title${reading.json ? '' : ' reading-miss'}`}>{reading.title}</p>
              <p className="meta">
                Heard: {reading.glyphs.map((g) => spell(g) || 'nothing').join(' / ')}.
                {reading.json && <> Confidence {Math.round(reading.confidence * 100)}%.</>}
              </p>
              {reading.json && <code className="code code-inline">{reading.json}</code>}
              {reading.json && reading.confidence < 0.35 && (
                <p className="note">One press was close to the border between short and long. If this happens often, calibrate your taps below.</p>
              )}
            </>
          ) : (
            <p className="note">Your reply appears here about a second after your last tap.</p>
          )}
        </div>
      </Card>

      {mode === 'reply' ? (
        <Card title="The four replies">
          <ul className="legend">
            {REPLIES.map((r) => (
              <li key={r}>
                <span className="mini" aria-hidden="true">
                  {REPLY[r].split('').map((p, i) => (
                    <i key={i} className={p === 'L' ? 'mini-long' : 'mini-short'} />
                  ))}
                </span>
                <span>
                  <b>{MEANING[r]}</b>
                  <small className="a-cap">{spell(REPLY[r])}</small>
                </span>
              </li>
            ))}
          </ul>
          <p className="note">"Say that again" replays the last pattern this phone played.</p>
        </Card>
      ) : (
        <Card title="Tapping a number">
          <p className="note">Same rule as feeling: long = 5, short = 1. Pause between digits.</p>
          <HowItWorks label="Example">
            <p>
              To tap 73: long, short, short (that is 7), pause, then short, short, short (that is 3). The reply appears about a
              second after your last tap.
            </p>
          </HowItWorks>
        </Card>
      )}

      <Card title="Fit it to your hand">
        <p className="note">Right now a press of {longFrom} ms or more counts as long.</p>
        <button
          type="button"
          className={`btn btn-wide${calibration ? ' btn-stop' : ''}`}
          onClick={() => {
            tapsRef.current = [];
            setTaps([]);
            setReading(null);
            setCalibration(calibration ? null : { step: 'short', short: [], long: [] });
            // The pad sits above this button: bring it back into view and focus it.
            if (!calibration) {
              padRef.current?.scrollIntoView({ block: 'center' });
              padRef.current?.focus({ preventScroll: true });
            }
          }}
        >
          {calibration ? 'Cancel calibration' : 'Calibrate my taps'}
        </button>
        <HowItWorks>
          <p>
            If your taps are read wrongly, teach the app your rhythm. Tap short three times on the pad, then hold long three
            times. The app then places the border between short and long to fit your own presses.
          </p>
        </HowItWorks>
      </Card>
    </div>
  );
}
