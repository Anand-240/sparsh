import { describe as group, expect, it } from 'vitest';
import {
  GUIDE,
  MotionWatcher,
  bearingDeg,
  classifyMotion,
  compile,
  confirmCue,
  courseFrom,
  decodeSegments,
  distanceM,
  guideReading,
  headingFromAlpha,
  newGuide,
  offset,
  simulatedStill,
  simulatedWalk,
  simulatedWalking,
  stepGuide,
  summarizeTrip,
  turnDeg,
} from '../../src/engine';
import type { Fix, GuideState, Heading } from '../../src/engine';

const GATE = { lat: 26.8467, lon: 80.9462 };
const at = (bearing: number, m: number, accuracyM = 5, t = 0): Fix => ({ ...offset(GATE, bearing, m), accuracyM, t });
const facing = (deg: number): Heading => ({ deg, source: 'compass' });

group('geometry', () => {
  it('distance and bearing agree with offset', () => {
    for (const [b, m] of [[0, 50], [90, 200], [225, 1000], [359, 12]] as const) {
      const p = offset(GATE, b, m);
      expect(distanceM(GATE, p)).toBeCloseTo(m, 0);
      expect(Math.abs(turnDeg(b, bearingDeg(GATE, p)))).toBeLessThan(0.5);
    }
  });
  it('turn is signed and wraps', () => {
    expect(turnDeg(350, 10)).toBeCloseTo(20);
    expect(turnDeg(10, 350)).toBeCloseTo(-20);
    expect(turnDeg(0, 180)).toBe(180);
    expect(turnDeg(90, 0)).toBe(-90);
  });
  it('compass heading from alpha', () => {
    expect(headingFromAlpha(0)).toBe(0);
    expect(headingFromAlpha(90)).toBe(270);
  });
  it('course needs real movement', () => {
    const a = at(180, 100, 5, 0);
    expect(courseFrom(a, { ...a, t: 1000 })).toBeNull();
    const b = { ...offset(a, 0, 20), accuracyM: 5, t: 9000 };
    expect(courseFrom(a, b)).toBeCloseTo(0, 0);
  });
});

group('guide reading', () => {
  // The place is north of the user (user stands 100 m south of it).
  const here = at(180, 100);
  it('straight, left, right, back from the heading', () => {
    expect(guideReading(here, GATE, facing(0)).message).toEqual({ type: 'nav', direction: 'straight', distance: 'mid', urgency: 'low' });
    expect(guideReading(here, GATE, facing(90)).message.direction).toBe('left');
    expect(guideReading(here, GATE, facing(270)).message.direction).toBe('right');
    expect(guideReading(here, GATE, facing(180)).message).toMatchObject({ direction: 'back', urgency: 'high' });
  });
  it('distance classes', () => {
    expect(guideReading(at(180, 20), GATE, facing(0)).message.distance).toBe('near');
    expect(guideReading(at(180, 140), GATE, facing(0)).message.distance).toBe('mid');
    expect(guideReading(at(180, 400), GATE, facing(0)).message.distance).toBe('far');
  });
  it('arrives within 10 m, widened by poor GPS but never past 25 m', () => {
    expect(guideReading(at(180, 8), GATE, facing(0)).arrived).toBe(true);
    expect(guideReading(at(180, 15), GATE, facing(0)).arrived).toBe(false);
    expect(guideReading(at(180, 15, 20), GATE, facing(0)).arrived).toBe(true);
    expect(guideReading(at(180, 28, 200), GATE, facing(0)).arrived).toBe(false);
    expect(guideReading(at(180, 8), GATE, facing(0)).message).toEqual({ type: 'nav', direction: 'arrive', urgency: 'high' });
  });
  it('hysteresis keeps a cue near its border', () => {
    // Turn of 35 degrees: right when fresh, but stays straight if it was straight.
    expect(guideReading(here, GATE, facing(-35 + 360)).message.direction).toBe('right');
    expect(guideReading(here, GATE, facing(-35 + 360), 'straight').message.direction).toBe('straight');
    expect(guideReading(here, GATE, facing(-50 + 360), 'straight').message.direction).toBe('right');
  });
  it('without a heading it gives distance only', () => {
    const r = guideReading(here, GATE, null);
    expect(r.turnDeg).toBeNull();
    expect(r.message.direction).toBe('straight');
  });
  it('every cue the guide can produce compiles and decodes back', () => {
    for (let b = 0; b < 360; b += 15) {
      for (const m of [5, 25, 90, 300]) {
        const msg = guideReading(at(b, m), GATE, facing((b + 97) % 360)).message;
        const p = compile(msg);
        expect(decodeSegments(p.segments).message).toEqual(msg);
      }
    }
  });
});

group('cue scheduling and confirmation', () => {
  const here = at(180, 100);
  it('plays once, then waits, then repeats unconfirmed cues more urgently', () => {
    let s: GuideState = newGuide();
    let r = stepGuide(s, guideReading(here, GATE, facing(0)), 0);
    expect(r.play?.reason).toBe('start');
    s = r.state;
    r = stepGuide(s, guideReading(here, GATE, facing(0)), 5000);
    expect(r.play).toBeNull();
    r = stepGuide(r.state, guideReading(here, GATE, facing(0)), GUIDE.CONFIRM_MS);
    expect(r.play).toMatchObject({ reason: 'unconfirmed', message: { urgency: 'normal' } });
    // The next repeat waits twice as long.
    const t1 = GUIDE.CONFIRM_MS;
    expect(stepGuide(r.state, guideReading(here, GATE, facing(0)), t1 + GUIDE.CONFIRM_MS).play).toBeNull();
    const r2 = stepGuide(r.state, guideReading(here, GATE, facing(0)), t1 + 2 * GUIDE.CONFIRM_MS);
    expect(r2.play).toMatchObject({ reason: 'unconfirmed', message: { urgency: 'high' } });
  });
  it('a confirmed cue stays quiet until it changes or needs a refresh', () => {
    let s = stepGuide(newGuide(), guideReading(here, GATE, facing(0)), 0).state;
    s = confirmCue(s, 2500);
    expect(stepGuide(s, guideReading(here, GATE, facing(0)), 20_000).play).toBeNull();
    expect(stepGuide(s, guideReading(here, GATE, facing(90)), 21_000).play?.reason).toBe('changed');
    expect(stepGuide(s, guideReading(here, GATE, facing(0)), GUIDE.REFRESH_MS).play?.reason).toBe('refresh');
    expect(summarizeTrip(s)).toMatchObject({ cues: 1, confirmed: 1, medianConfirmMs: 2500 });
  });
  it('stops after arriving', () => {
    let s = stepGuide(newGuide(), guideReading(at(0, 3), GATE, facing(0)), 0).state;
    expect(s.arrived).toBe(true);
    expect(stepGuide(s, guideReading(at(0, 3), GATE, facing(0)), 60_000).play).toBeNull();
    s = confirmCue(s, 1000);
    expect(summarizeTrip(s).arrived).toBe(true);
  });
  it('the simulated walk turns back, turns right, then arrives, with few cues', () => {
    const walk = simulatedWalk(GATE);
    let s = newGuide();
    const played: string[] = [];
    for (const step of walk) {
      const r = stepGuide(s, guideReading(step.fix, GATE, step.heading, s.lastDirection), step.fix.t);
      s = r.state;
      if (r.play) {
        played.push(r.play.message.direction);
        s = confirmCue(s, step.fix.t + 1500);
      }
    }
    expect(s.arrived).toBe(true);
    expect(played[0]).toBe('back');
    expect(played).toContain('right');
    expect(played[played.length - 1]).toBe('arrive');
    expect(played.length).toBeLessThan(12);
  });
});

group('environment detection', () => {
  it('a phone on a table is still, a walking person is moving', () => {
    expect(classifyMotion(simulatedStill(2000), 'still').environment).toBe('still');
    expect(classifyMotion(simulatedWalking(2000), 'still').environment).toBe('moving');
  });
  it('has hysteresis and needs enough samples', () => {
    expect(classifyMotion(simulatedStill(100), 'moving')).toEqual({ spread: null, environment: 'moving' });
    // A spread between the two borders keeps the previous decision.
    const mid = simulatedWalking(2000, 60, 1.8, 0.9);
    const spread = classifyMotion(mid, 'still').spread!;
    expect(spread).toBeGreaterThan(0.45);
    expect(spread).toBeLessThan(0.9);
    expect(classifyMotion(mid, 'still').environment).toBe('still');
    expect(classifyMotion(mid, 'moving').environment).toBe('moving');
  });
  it('the streaming watcher switches after a full window', () => {
    const w = new MotionWatcher('still');
    const walk = simulatedWalking(4000);
    expect(w.push(walk.slice(0, 30)).spread).toBeNull();
    w.push(walk.slice(30));
    expect(w.environment).toBe('moving');
    const still = simulatedStill(3000).map((s) => ({ ...s, t: s.t + 4100 }));
    w.push(still);
    expect(w.environment).toBe('still');
  });
  it('reset forgets the window but keeps the decision until a new full window', () => {
    const w = new MotionWatcher('still');
    const walk = simulatedWalking(4000);
    w.push(walk.slice(0, 60));
    w.reset();
    expect(w.push(walk.slice(60, 90)).spread).toBeNull();
    expect(w.environment).toBe('still');
  });
});
