// Small shared pieces: the pulse orb, the pattern ribbon, the keypad, a
// segmented choice control, cards and folded explanations.

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { spell } from '../engine';
import type { Pattern } from '../engine';
import type { Playback } from './state';

/** Where the playhead is inside a pattern. */
function locate(pattern: Pattern, elapsed: number): { index: number; on: boolean; strength: number } {
  let t = 0;
  for (let i = 0; i < pattern.segments.length; i++) {
    const s = pattern.segments[i]!;
    if (elapsed < t + s.ms) return { index: i, on: s.on, strength: s.amplitude / 255 };
    t += s.ms;
  }
  return { index: pattern.segments.length, on: false, strength: 0 };
}

/** Milliseconds since the pattern started, updated every animation frame while it plays. */
export function useElapsed(playback: Playback | null): number | null {
  const [elapsed, setElapsed] = useState<number | null>(null);
  useEffect(() => {
    if (!playback) {
      setElapsed(null);
      return;
    }
    let frame = 0;
    const tick = () => {
      setElapsed(performance.now() - playback.startedAt);
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [playback]);
  return elapsed;
}

/**
 * The orb is the motor made visible: it lights up exactly while the phone
 * vibrates. It gives nothing away about the meaning, so it is safe to show
 * during practice.
 */
export function Orb({ playback, idleLabel }: { playback: Playback | null; idleLabel: string }) {
  const elapsed = useElapsed(playback);
  const at = playback && elapsed !== null ? locate(playback.pattern, elapsed) : null;
  const on = at?.on ?? false;
  return (
    <div
      className={`orb${on ? ' orb-on' : ''}${playback ? ' orb-live' : ''}`}
      style={on ? { ['--strength' as string]: String(0.55 + 0.45 * (at?.strength ?? 1)) } : undefined}
      aria-hidden="true"
    >
      <div className="orb-core" />
      {!playback && <span className="orb-label">{idleLabel}</span>}
    </div>
  );
}

const PX_PER_MS = 0.11;

/**
 * The ribbon is the notation: one group per slot, a dot for a short pulse and
 * a bar for a long one, drawn to scale. While a pattern plays, the current
 * pulse glows and finished pulses fill in.
 */
export function Ribbon({
  pattern,
  playback,
  labels = true,
}: {
  pattern: Pattern;
  playback: Playback | null;
  labels?: boolean;
}) {
  const live = playback && playback.pattern === pattern ? playback : null;
  const elapsed = useElapsed(live);
  const repeat = pattern.timing.repeat;
  const perFrame = (pattern.segments.length - (repeat - 1)) / repeat;
  let localIndex = -1;
  if (live && elapsed !== null) {
    const global = locate(pattern, elapsed).index;
    localIndex = global >= pattern.segments.length ? perFrame : global % (perFrame + 1);
  }

  const slots = pattern.frame.slots.map((slot, slotIndex) => ({
    slot,
    pulses: pattern.segments
      .slice(0, perFrame)
      .map((segment, index) => ({ segment, index }))
      .filter((x) => x.segment.slot === slotIndex),
  }));

  const text = pattern.frame.slots.map((s) => `${s.label}: ${spell(s.glyph)}`).join('. ');

  return (
    <div className="ribbon" role="img" aria-label={labels ? `Pattern. ${text}` : 'Pattern, meaning hidden'}>
      {slots.map(({ slot, pulses }, i) => (
        <div className={`ribbon-slot ribbon-${slot.name}`} key={i}>
          <div className="ribbon-pulses">
            {pulses.map(({ segment, index }) =>
              segment.on ? (
                <span
                  key={index}
                  className={`pulse${index < localIndex ? ' pulse-done' : ''}${index === localIndex ? ' pulse-now' : ''}`}
                  style={{ width: Math.max(14, Math.round(segment.ms * PX_PER_MS)) }}
                />
              ) : (
                <span key={index} className="pulse-gap" style={{ width: Math.round(segment.ms * PX_PER_MS * 0.5) }} />
              ),
            )}
          </div>
          {labels && <div className="ribbon-label">{slot.label}</div>}
        </div>
      ))}
      {repeat > 1 && <div className="ribbon-repeat">x{repeat}</div>}
    </div>
  );
}

/** Number pad for entering what was felt. Large keys, usable without looking closely. */
export function Keypad({
  value,
  onChange,
  maxLength,
  onSubmit,
  submitLabel,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  onSubmit: () => void;
  submitLabel: string;
  disabled?: boolean;
}) {
  const press = (digit: string) => {
    if (value.length < maxLength) onChange(value + digit);
  };
  return (
    <div className="keypad" aria-label="Number pad">
      <output className="keypad-display" aria-live="polite" aria-label={`Entered: ${value || 'nothing'}`}>
        {value.padEnd(maxLength, '_').split('').map((ch, i) => (
          <span key={i} className={ch === '_' ? 'keypad-blank' : ''}>
            {ch === '_' ? '' : ch}
          </span>
        ))}
      </output>
      <div className="keypad-grid">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} type="button" className="key" onClick={() => press(d)} disabled={disabled}>
            {d}
          </button>
        ))}
        <button type="button" className="key key-quiet" onClick={() => onChange(value.slice(0, -1))} disabled={disabled || value.length === 0} aria-label="Delete last digit">
          &larr;
        </button>
        <button type="button" className="key" onClick={() => press('0')} disabled={disabled}>
          0
        </button>
        <button type="button" className="key key-go" onClick={onSubmit} disabled={disabled || value.length === 0}>
          {submitLabel}
        </button>
      </div>
    </div>
  );
}

/** A row of mutually exclusive choices. */
export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="choice" role="radiogroup" aria-label={label}>
      <span className="choice-label">{label}</span>
      <div className="choice-row">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            className={`chip${o.value === value ? ' chip-on' : ''}`}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Card({
  title,
  children,
  tone,
  aside,
  className,
}: {
  title?: string;
  children: ReactNode;
  tone?: 'plain' | 'warn' | 'good';
  /** Something small shown beside the title, such as a tag. */
  aside?: ReactNode;
  className?: string;
}) {
  return (
    <section className={`card${tone && tone !== 'plain' ? ` card-${tone}` : ''}${className ? ` ${className}` : ''}`}>
      {title &&
        (aside ? (
          <div className="a-head">
            <h2>{title}</h2>
            {aside}
          </div>
        ) : (
          <h2>{title}</h2>
        ))}
      {children}
    </section>
  );
}

/** Longer explanations, folded away at the foot of a card. */
export function HowItWorks({ label = 'How this works', children }: { label?: string; children: ReactNode }) {
  return (
    <details className="a-how">
      <summary>{label}</summary>
      <div className="a-how-body">{children}</div>
    </details>
  );
}
