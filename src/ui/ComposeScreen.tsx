// The playground: write a JSON message, see the pattern, play it, and get a
// link or QR code that makes any phone with the app play the same thing.

import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  APP_SCHEME,
  DIRECTIONS,
  DISTANCES,
  HapticError,
  URGENCIES,
  canonical,
  checkCodebook,
  describe,
  spell,
  toLink,
} from '../engine';
import type { CodebookId, Message, MessageType, Pattern } from '../engine';
import { isNativeApp } from '../platform/haptics';
import { Card, Choice, Ribbon } from './parts';
import { useApp } from './state';
import './css/screens-b.css';

const STARTERS: Record<MessageType, Record<string, unknown>> = {
  battery: { type: 'battery', value: 73 },
  time: { type: 'time', hour: 14, minute: 35 },
  number: { type: 'number', value: 42 },
  nav: { type: 'nav', direction: 'left', distance: 'near', urgency: 'high' },
};

function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function clampInt(text: string, min: number, max: number): number {
  const n = Math.round(Number(text));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
}

export function ComposeScreen() {
  const app = useApp();
  const [text, setText] = useState(() => pretty(STARTERS.battery));
  const [codebook, setCodebook] = useState<CodebookId>('bar5');
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const parsed = useMemo<{ message: Message; raw: Record<string, unknown> } | { error: string }>(() => {
    try {
      const raw = JSON.parse(text) as Record<string, unknown>;
      return { message: canonical(raw), raw };
    } catch (error) {
      return { error: error instanceof HapticError ? error.message : 'This is not valid JSON yet.' };
    }
  }, [text]);

  const message = 'message' in parsed ? parsed.message : null;
  const raw = 'raw' in parsed ? parsed.raw : null;

  const pattern = useMemo<Pattern | null>(() => {
    if (!raw) return null;
    try {
      return app.build(raw, codebook);
    } catch {
      return null;
    }
  }, [raw, codebook, app.build]);

  const report = useMemo(() => checkCodebook(codebook, app.timing, app.device), [codebook, app.timing, app.device]);

  const webBase = typeof location !== 'undefined' && !isNativeApp() ? `${location.origin}${location.pathname}` : null;
  const appLink = message ? toLink(message) : null;
  const webLink = message && webBase ? toLink(message, webBase) : null;
  const shareLink = webLink ?? appLink;

  useEffect(() => {
    let alive = true;
    setCopied(false);
    if (!shareLink) {
      setQr(null);
      return;
    }
    void QRCode.toDataURL(shareLink, { margin: 1, width: 220, color: { dark: '#14151b', light: '#ffffff' } })
      .then((url) => alive && setQr(url))
      .catch(() => alive && setQr(null));
    return () => {
      alive = false;
    };
  }, [shareLink]);

  function patch(change: Record<string, unknown>) {
    const base = raw ?? STARTERS.battery;
    setText(pretty({ ...base, ...change }));
  }

  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      app.showToast('Copy is not available here. Select the link and copy it by hand.');
    }
  }

  const type: MessageType = message?.type ?? 'battery';
  const busy = app.playback !== null;

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Compose</h1>
        <p>Write a message, feel its pattern, then share it as a link or QR code.</p>
      </header>

      <Card title="1. The message">
        <Choice
          label="Kind"
          value={type}
          options={[
            { value: 'battery', label: 'Battery' },
            { value: 'time', label: 'Time' },
            { value: 'number', label: 'Number' },
            { value: 'nav', label: 'Direction' },
          ]}
          onChange={(t) => setText(pretty(STARTERS[t]))}
        />

        {message?.type === 'battery' && (
          <label className="field">
            <span>Percent (0 to 100)</span>
            <input type="number" inputMode="numeric" min={0} max={100} value={String(raw?.value ?? '')} onChange={(e) => patch({ value: clampInt(e.target.value, 0, 100) })} />
          </label>
        )}
        {message?.type === 'number' && (
          <label className="field">
            <span>Number (0 to 999)</span>
            <input type="number" inputMode="numeric" min={0} max={999} value={String(raw?.value ?? '')} onChange={(e) => patch({ value: clampInt(e.target.value, 0, 999) })} />
          </label>
        )}
        {message?.type === 'time' && (
          <div className="field-row">
            <label className="field">
              <span>Hour (0 to 23)</span>
              <input type="number" inputMode="numeric" min={0} max={23} value={String(raw?.hour ?? '')} onChange={(e) => patch({ hour: clampInt(e.target.value, 0, 23) })} />
            </label>
            <label className="field">
              <span>Minute (0 to 59)</span>
              <input type="number" inputMode="numeric" min={0} max={59} value={String(raw?.minute ?? '')} onChange={(e) => patch({ minute: clampInt(e.target.value, 0, 59) })} />
            </label>
          </div>
        )}
        {message?.type === 'nav' && (
          <>
            <Choice
              label="Direction"
              value={message.direction}
              options={DIRECTIONS.map((d) => ({ value: d, label: d }))}
              onChange={(direction) => patch(direction === 'arrive' ? { direction, distance: undefined } : { direction, distance: message.distance ?? 'near' })}
            />
            {message.direction !== 'arrive' && (
              <Choice
                label="Distance"
                value={message.distance ?? 'near'}
                options={DISTANCES.map((d) => ({ value: d, label: d }))}
                onChange={(distance) => patch({ distance })}
              />
            )}
          </>
        )}
        {message && (
          <Choice
            label="Urgency"
            value={message.urgency ?? 'low'}
            options={URGENCIES.map((u) => ({ value: u, label: u }))}
            onChange={(urgency) => patch({ urgency })}
          />
        )}

        <label className="field">
          <span>The same message as JSON (you can edit it)</span>
          <textarea
            className="code"
            value={text}
            onChange={(e) => setText(e.target.value)}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            rows={6}
            aria-invalid={'error' in parsed}
            aria-describedby="json-status"
          />
        </label>
        <p id="json-status" className={'error' in parsed ? 'status status-bad' : 'status status-good'} role="status">
          {'error' in parsed ? parsed.error : `Valid. Means: ${describe(parsed.message)}`}
        </p>
      </Card>

      <Card title="2. The pattern">
        {pattern ? (
          <>
            <Ribbon pattern={pattern} playback={app.playback} />
            {busy ? (
              <button type="button" className="btn btn-stop btn-wide" onClick={app.stop}>
                Stop
              </button>
            ) : (
              <button type="button" className="btn btn-primary btn-wide" onClick={() => void app.play(pattern)}>
                Play
              </button>
            )}
            <dl className="facts b-facts2">
              <div>
                <dt>Length</dt>
                <dd>{(pattern.durationMs / 1000).toFixed(1)} s</dd>
              </div>
              <div>
                <dt>Short pulse</dt>
                <dd>{pattern.timing.unit} ms</dd>
              </div>
              <div>
                <dt>Long pulse</dt>
                <dd>{Math.round(pattern.timing.unit * pattern.timing.longRatio)} ms</dd>
              </div>
              <div>
                <dt>Gap between parts</dt>
                <dd>{pattern.timing.fieldGap} ms</dd>
              </div>
            </dl>
            <details className="b-help">
              <summary>Read it pulse by pulse</summary>
              <ol>
                {pattern.frame.slots.map((s, i) => (
                  <li key={i}>
                    <b>{s.label}</b>: {spell(s.glyph)}
                  </li>
                ))}
              </ol>
            </details>
            {pattern.notes.length > 0 && (
              <details className="b-help">
                <summary>How it is fitted to this phone</summary>
                <ul>
                  {pattern.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </details>
            )}
          </>
        ) : (
          <p className="note">Fix the message above to see its pattern.</p>
        )}
      </Card>

      <Card title="3. Share it">
        {shareLink && message ? (
          <div className="b-share">
            <p className="note">Scan this with a phone that has Sparsh, or open the link.</p>
            {qr && <img className="qr" src={qr} width={220} height={220} alt={`QR code for: ${describe(message)}`} />}
            {webLink && (
              <div className="linkbox">
                <span className="eyebrow">Web link</span>
                <code>{webLink}</code>
                <button type="button" className="btn" onClick={() => void copy(webLink)}>
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
            )}
            <div className="linkbox">
              <span className="eyebrow">App link ({APP_SCHEME})</span>
              <code>{appLink}</code>
              {!webLink && appLink && (
                <button type="button" className="btn" onClick={() => void copy(appLink)}>
                  {copied ? 'Copied' : 'Copy'}
                </button>
              )}
            </div>
          </div>
        ) : (
          <p className="note">A valid message gets a link and a QR code here.</p>
        )}
      </Card>

      <Card title="4. The compiler's check" tone={report.ok ? 'good' : 'warn'}>
        <Choice
          label="Number code"
          value={codebook}
          options={[
            { value: 'bar5', label: 'Sparsh (long = 5)' },
            { value: 'count', label: 'Naive (count pulses)' },
          ]}
          onChange={setCodebook}
        />
        {report.ok ? (
          <p className="status status-good" role="status">
            Passed. {report.pairsChecked} pairs checked on {app.device.label}. Longest count of equal pulses: {report.longestRun}.
          </p>
        ) : (
          <>
            <p className="status status-bad" role="status">
              Refused: {report.issues.length} problem{report.issues.length === 1 ? '' : 's'}. This code would not ship; it is kept only as the study baseline.
            </p>
            <details className="b-help">
              <summary>See the problems</summary>
              <ul>
                {report.issues.slice(0, 6).map((issue) => (
                  <li key={issue.message}>{issue.message}</li>
                ))}
                {report.issues.length > 6 && <li>and {report.issues.length - 6} more.</li>}
              </ul>
            </details>
          </>
        )}
        {report.weakest && (
          <p className="note">
            Closest pair: {report.weakest.slot} "{report.weakest.a}" and "{report.weakest.b}", differing in{' '}
            {Math.round(report.weakest.distance * 100)}% of their length. A good pair to practise.
          </p>
        )}
      </Card>
    </div>
  );
}
