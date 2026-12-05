// Messages as links, so any app, web page or QR code can make the phone speak
// by touch without knowing anything about vibration.
//
//   hapticlang://play?m=battery:73
//   hapticlang://play?m=time:14:35&d=coarse
//   hapticlang://play?m=nav:left:near&u=high
//   hapticlang://play?m=<base64url of the JSON message>
//
// The same "m", "u" and "d" parameters work on the web playground URL.

import { canonical } from './frame';
import type { Message } from './types';
import { HapticError } from './types';

export const APP_SCHEME = 'hapticlang://play';

function fromBase64Url(text: string): string {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  try {
    return decodeURIComponent(
      Array.from(atob(padded), (c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join(''),
    );
  } catch {
    throw new HapticError('The link payload is not valid base64');
  }
}

function numberPart(name: string, text: string | undefined): number {
  if (text === undefined || !/^\d{1,3}$/.test(text)) throw new HapticError(`${name} must be a number`);
  return Number(text);
}

/** Parse the short text form, for example "battery:73" or "nav:left:near". */
export function parseShorthand(text: string): Record<string, unknown> {
  const parts = text.trim().toLowerCase().split(':');
  switch (parts[0]) {
    case 'battery':
      return { type: 'battery', value: numberPart('Battery value', parts[1]) };
    case 'number':
      return { type: 'number', value: numberPart('Number value', parts[1]) };
    case 'time':
      return { type: 'time', hour: numberPart('Hour', parts[1]), minute: numberPart('Minute', parts[2]) };
    case 'nav':
      return parts[2] === undefined
        ? { type: 'nav', direction: parts[1] }
        : { type: 'nav', direction: parts[1], distance: parts[2] };
    default:
      throw new HapticError('Message must start with battery, time, number or nav');
  }
}

const URGENCY_CODES: Record<string, string> = { l: 'low', n: 'normal', h: 'high', low: 'low', normal: 'normal', high: 'high' };

function param(url: string, name: string): string | null {
  const match = new RegExp(`[?&#]${name}=([^&#]*)`).exec(url);
  if (!match) return null;
  try {
    return decodeURIComponent((match[1] ?? '').replace(/\+/g, ' '));
  } catch {
    throw new HapticError('The link is not correctly encoded');
  }
}

/**
 * Read a message from a link or from bare shorthand text. Everything that
 * arrives here is untrusted, so the result always passes through canonical().
 */
export function parseLink(input: string): Message {
  const text = input.trim();
  if (text.length > 2000) throw new HapticError('The link is too long');
  const m = /[?&#]m=/.test(text) ? param(text, 'm') : text;
  if (!m) throw new HapticError('The link has no message');

  let raw: Record<string, unknown>;
  if (m.startsWith('{')) {
    try {
      raw = JSON.parse(m) as Record<string, unknown>;
    } catch {
      throw new HapticError('The message is not valid JSON');
    }
  } else if (m.startsWith('eyJ')) {
    try {
      raw = JSON.parse(fromBase64Url(m)) as Record<string, unknown>;
    } catch (error) {
      if (error instanceof HapticError) throw error;
      throw new HapticError('The message is not valid JSON');
    }
  } else {
    raw = parseShorthand(m);
  }
  if (typeof raw !== 'object' || raw === null) throw new HapticError('Message must be a JSON object');

  const u = param(text, 'u');
  if (u !== null) {
    const urgency = URGENCY_CODES[u.toLowerCase()];
    if (!urgency) throw new HapticError('u must be low, normal or high');
    raw = { ...raw, urgency };
  }
  const d = param(text, 'd');
  if (d !== null) raw = { ...raw, detail: d.toLowerCase() };
  return canonical(raw);
}

/** Short text form of a message. */
export function toShorthand(input: unknown): string {
  const m = canonical(input);
  switch (m.type) {
    case 'battery':
      return `battery:${m.value}`;
    case 'number':
      return `number:${m.value}`;
    case 'time':
      return `time:${m.hour}:${m.minute}`;
    case 'nav':
      return m.distance ? `nav:${m.direction}:${m.distance}` : `nav:${m.direction}`;
  }
}

/** Build a link for a message. Use a web URL as base to make a browser link. */
export function toLink(input: unknown, base: string = APP_SCHEME): string {
  const m = canonical(input);
  let link = `${base}${base.includes('?') ? '&' : '?'}m=${toShorthand(m)}`;
  if (m.urgency && m.urgency !== 'low') link += `&u=${m.urgency}`;
  if ('detail' in m && m.detail === 'coarse') link += '&d=coarse';
  return link;
}
