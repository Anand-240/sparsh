// Learning the language: one rule, ten digits to feel, then practice with
// feedback. Every answer feeds the learner profile, which adapts the tempo and
// the rendering to this person.

import { useMemo, useState } from 'react';
import {
  DIRECTION,
  DIRECTIONS,
  DISTANCE,
  DISTANCES,
  compareGlyphs,
  compileFrame,
  describe,
  digitGlyph,
  recentAccuracy,
  spell,
  toFrame,
} from '../engine';
import type { Direction, Distance, Glyph, Message, Pattern } from '../engine';
import { Card, Choice, HowItWorks, Keypad, Orb, Ribbon } from './parts';
import { useApp } from './state';

type Mode = 'digit' | 'battery' | 'nav';

function MiniGlyph({ glyph }: { glyph: Glyph }) {
  return (
    <span className="mini" aria-hidden="true">
      {glyph.split('').map((p, i) => (
        <i key={i} className={p === 'L' ? 'mini-long' : 'mini-short'} />
      ))}
    </span>
  );
}

function randomInt(max: number): number {
  return Math.floor(Math.random() * max);
}

function randomMessage(mode: Mode): Message {
  if (mode === 'digit') return { type: 'number', value: randomInt(10) };
  if (mode === 'battery') return { type: 'battery', value: randomInt(100) };
  const direction = DIRECTIONS[randomInt(DIRECTIONS.length)]!;
  if (direction === 'arrive') return { type: 'nav', direction };
  return { type: 'nav', direction, distance: DISTANCES[randomInt(DISTANCES.length)]! };
}

/** The glyphs after the start signal and the class: the part the user has to read. */
function payload(message: unknown): Glyph[] {
  return toFrame(message)
    .slots.slice(2)
    .map((s) => s.glyph);
}

interface Round {
  message: Message;
  pattern: Pattern;
  played: boolean;
  result: null | { correct: boolean; answerText: string };
}

export function LearnScreen() {
  const app = useApp();
  const [mode, setMode] = useState<Mode>('digit');
  const [round, setRound] = useState<Round | null>(null);
  const [entry, setEntry] = useState('');
  const [direction, setDirection] = useState<Direction>('left');
  const [distance, setDistance] = useState<Distance>('near');

  const busy = app.playback !== null;
  const accuracy = recentAccuracy(app.profile);

  async function feel(glyph: Glyph, label: string) {
    const pattern = compileFrame(
      { slots: [{ name: 'digit', glyph, label }] },
      { timing: app.timing, device: app.device },
    );
    await app.play(pattern);
  }

  async function start() {
    const message = randomMessage(mode);
    const pattern = app.build(message);
    setEntry('');
    setRound({ message, pattern, played: true, result: null });
    await app.play(pattern);
  }

  function check() {
    if (!round || round.result) return;
    let answer: Message;
    if (mode === 'digit') answer = { type: 'number', value: Number(entry) };
    else if (mode === 'battery') answer = { type: 'battery', value: Number(entry) };
    else answer = direction === 'arrive' ? { type: 'nav', direction } : { type: 'nav', direction, distance };

    const outcome = compareGlyphs(payload(round.message), payload(answer));
    const changes = app.learn(outcome);
    if (changes.length) app.showToast(changes.join(' '));
    setRound({ ...round, result: { correct: outcome.correct, answerText: describe(answer) } });
  }

  const digits = useMemo(() => Array.from({ length: 10 }, (_, d) => ({ d, glyph: digitGlyph(d) })), []);
  const needed = mode === 'digit' ? 1 : 2;

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Learn</h1>
        <p>One rule covers every number: a long pulse is five, a short pulse is one.</p>
      </header>

      <Card title="Feel the digits">
        <ul className="rule">
          <li>
            <MiniGlyph glyph="S" /> Short = 1
          </li>
          <li>
            <MiniGlyph glyph="L" /> Long = 5
          </li>
          <li>
            <MiniGlyph glyph="LSS" /> Long, short, short = 7
          </li>
          <li>
            <MiniGlyph glyph="LL" /> Two longs = 0
          </li>
        </ul>
        <p className="note">Tap a digit to feel it.</p>
        <div className="digit-grid">
          {digits.map(({ d, glyph }) => (
            <button
              key={d}
              type="button"
              className="digit"
              onClick={() => void feel(glyph, `digit ${d}`)}
              disabled={busy}
              aria-label={`Feel ${d}: ${spell(glyph)}`}
            >
              <span className="digit-n">{d}</span>
              <MiniGlyph glyph={glyph} />
            </button>
          ))}
        </div>
        <HowItWorks>
          <p>Add the pulses up: each long is 5, each short is 1. So 8 is long, short, short, short.</p>
          <p>Zero is two longs: it counts as ten, as on a dial phone. You never count more than four pulses of one kind.</p>
        </HowItWorks>
      </Card>

      <Card title="Practice">
        <Choice
          label="What to practise"
          value={mode}
          options={[
            { value: 'digit', label: 'One digit' },
            { value: 'battery', label: 'Battery level' },
            { value: 'nav', label: 'Directions' },
          ]}
          onChange={(m) => {
            setMode(m);
            setRound(null);
            setEntry('');
          }}
        />

        <div className="stage stage-small">
          <Orb playback={app.playback} idleLabel={round ? 'Felt it?' : 'Press play'} />
        </div>

        {!round || round.result ? (
          <button type="button" className="btn btn-primary btn-wide" onClick={() => void start()} disabled={busy}>
            {round ? 'Next pattern' : 'Play a pattern'}
          </button>
        ) : (
          <button type="button" className="btn btn-wide" onClick={() => void app.play(round.pattern)} disabled={busy}>
            Play it again
          </button>
        )}

        {round && !round.result && (
          <div className="answer-zone">
            <p className="lead">What did you feel?</p>
            {mode === 'nav' ? (
              <>
                <Choice label="Direction" value={direction} options={DIRECTIONS.map((d) => ({ value: d, label: d }))} onChange={setDirection} />
                {direction !== 'arrive' && (
                  <Choice label="Distance" value={distance} options={DISTANCES.map((d) => ({ value: d, label: d }))} onChange={setDistance} />
                )}
                <button type="button" className="btn btn-primary btn-wide" onClick={check} disabled={busy}>
                  Check
                </button>
              </>
            ) : (
              <Keypad value={entry} onChange={setEntry} maxLength={needed} onSubmit={check} submitLabel="Check" disabled={busy} />
            )}
          </div>
        )}

        {round?.result && (
          <div className={`feedback ${round.result.correct ? 'feedback-good' : 'feedback-bad'}`} role="status">
            <p className="feedback-title">{round.result.correct ? 'Right.' : 'Not this time.'}</p>
            <p>
              It was: <b>{describe(round.message)}</b>
              {!round.result.correct && <> (you said: {round.result.answerText})</>}
            </p>
            <Ribbon pattern={round.pattern} playback={app.playback} />
          </div>
        )}
        {!round && <p className="note">Play one, then enter what you felt. The pattern stays hidden until you answer.</p>}
      </Card>

      <Card title="Directions and distances">
        <p className="note">Tap a word to feel it.</p>
        <div className="word-grid">
          {DIRECTIONS.map((d) => (
            <button key={d} type="button" className="word" onClick={() => void feel(DIRECTION[d], d)} disabled={busy} aria-label={`Feel ${d}: ${spell(DIRECTION[d])}`}>
              <span className="a-cap">{d}</span>
              <MiniGlyph glyph={DIRECTION[d]} />
            </button>
          ))}
          {DISTANCES.map((d) => (
            <button key={d} type="button" className="word" onClick={() => void feel(DISTANCE[d], d)} disabled={busy} aria-label={`Feel ${d}: ${spell(DISTANCE[d])}`}>
              <span className="a-cap">{d}</span>
              <MiniGlyph glyph={DISTANCE[d]} />
            </button>
          ))}
        </div>
        <HowItWorks>
          <p>Every message begins with a start knock, then says what kind of message it is. A direction message then gives the way to go, then how far.</p>
        </HowItWorks>
      </Card>

      <Card title="Your profile">
        <dl className="facts">
          <div>
            <dt>Recent accuracy</dt>
            <dd>{accuracy === null ? 'No answers yet' : `${Math.round(accuracy * 100)}% of last ${app.profile.recent.length}`}</dd>
          </div>
          <div>
            <dt>Tempo</dt>
            <dd>{app.timing.unit} ms short pulse</dd>
          </div>
          <div>
            <dt>Long pulse</dt>
            <dd>{app.timing.longRatio} x short</dd>
          </div>
          <div>
            <dt>Pair chunking</dt>
            <dd>{app.timing.group ? 'On' : 'Off'}</dd>
          </div>
        </dl>
        {app.profile.log.length > 0 ? (
          <>
            <h3>What changed, and why</h3>
            <ol className="log">
              {app.profile.log
                .slice()
                .reverse()
                .map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
            </ol>
          </>
        ) : (
          <p className="a-empty">Practise a few patterns. The app adjusts the tempo to your answers and lists each change here.</p>
        )}
      </Card>
    </div>
  );
}
