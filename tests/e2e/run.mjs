// End-to-end test of the built app in a real Chromium browser.
//
//   npm run build && npm run test:ui
//
// It serves dist/ with "vite preview", opens it as an Android phone would
// (mobile viewport, Android user agent) with navigator.vibrate replaced by a
// recorder, and then uses the app the way a person does. Because the recorder
// sees the exact arrays handed to the motor, the test can check the real
// output of the whole chain: button -> message -> compiler -> vibration.
//
// Set BROWSER_PATH to use a different Chromium-based browser.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const SHOTS = join(HERE, process.env.E2E_SHOTS || 'shots');
const PORT = Number(process.env.E2E_PORT || 4173);
// Build folder to serve; lets two runs work side by side (vite build --outDir dist-x).
const DIST = process.env.E2E_DIST || 'dist';
const BASE = `http://localhost:${PORT}/`;

const BROWSERS = [
  process.env.BROWSER_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

let passed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed++;
    console.log(`  ok    ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL  ${name}${detail ? `\n        ${detail}` : ''}`);
  }
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

async function waitForServer() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(BASE);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Preview server did not start');
}

/** A phone-like page whose vibration calls are recorded in window.__vib. */
async function phone(browser, { width = 360, scheme = 'dark', profile = null, vibrator = true } = {}) {
  const context = await browser.newContext({
    viewport: { width, height: 760 },
    deviceScaleFactor: 2,
    hasTouch: false,
    userAgent: vibrator ? ANDROID_UA : undefined,
    colorScheme: scheme,
    acceptDownloads: true,
  });
  await context.addInitScript(
    ({ profile, vibrator }) => {
      window.__vib = [];
      if (vibrator) {
        navigator.vibrate = (pattern) => {
          window.__vib.push(pattern);
          return true;
        };
        navigator.getBattery = async () => ({ level: 0.73 });
      }
      Math.random = () => 0.42;
      if (profile && !localStorage.getItem('sparsh.profile.v1')) {
        localStorage.setItem('sparsh.profile.v1', JSON.stringify(profile));
      }
    },
    { profile, vibrator },
  );
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return { context, page, errors };
}

// Compose, Reply and Lab live under More.
const tab = async (page, name) => {
  if (['Compose', 'Reply', 'Lab'].includes(name)) {
    await page.locator('nav.tabs button', { hasText: 'More' }).click();
    await page.locator('.more-item', { hasText: name }).click();
    return;
  }
  await page.locator('nav.tabs button', { hasText: name }).click();
};
const vib = (page) => page.evaluate(() => window.__vib);
const lastVib = async (page) => (await vib(page)).filter((v) => Array.isArray(v)).pop();
const idle = (page) => page.waitForFunction(() => !document.querySelector('.orb-live'), null, { timeout: 30000 });

// Timings on the web path with the default profile: 160 ms short, 480 ms long,
// 160 ms gap inside a glyph, 640 ms between glyphs.
const S = 160;
const L = 480;
const G = 160;
const F = 640;

async function feelScreen(browser) {
  console.log('\nFeel screen');
  const { context, page, errors } = await phone(browser);
  await page.goto(BASE);
  await page.waitForSelector('.big-battery');
  check('shows the motor badge for an Android browser', (await page.locator('.badge').textContent()) === 'Motor ready');

  await page.click('.big-battery');
  await page.waitForSelector('.answer');
  check('reads the battery level and shows it', (await page.locator('.answer').textContent()) === 'Battery 73 percent');
  // start L | battery SL | 7 = LSS | 3 = SSS
  const expected = [L, F, S, G, L, F, L, G, S, G, S, F, S, G, S, G, S];
  const got = await lastVib(page);
  check('sends exactly the compiled pattern for 73 to the motor', same(got, expected), `got ${JSON.stringify(got)}`);
  check('lights the orb while the pattern plays', (await page.locator('.orb-live').count()) === 1);
  check('disables the big buttons while playing', await page.locator('.big-time').isDisabled());

  await page.click('.btn-stop');
  check('stop cancels the vibration', (await vib(page)).some((v) => v === 0));
  check('stop re-enables the buttons', await page.locator('.big-time').isEnabled());

  await page.click('text=Hide the answer');
  check('can hide the answer', (await page.locator('.answer-hidden').count()) === 1);
  check('hidden ribbon carries no labels', (await page.locator('.ribbon-label').count()) === 0);
  await page.click('text=Show the answer');

  await page.click('text=Quick (about)');
  await page.click('.big-battery');
  await page.waitForFunction(() => document.querySelector('.answer')?.textContent?.includes('about'));
  check('quick mode says "about 70"', (await page.locator('.answer').textContent()) === 'Battery about 70 percent');
  check('quick mode plays one digit only', same(await lastVib(page), [L, F, S, G, L, F, L, G, S, G, S]));
  await page.click('.btn-stop');
  await page.click('text=Exact');

  await page.click('text=Pocket or walking');
  await page.click('.big-battery');
  await page.waitForSelector('.ribbon-repeat');
  const moving = await lastVib(page);
  check('pocket mode uses longer pulses', moving[0] === 600 && moving.includes(200), `got ${JSON.stringify(moving.slice(0, 6))}`);
  check('pocket mode plays the frame twice', moving.length === expected.length * 2 + 1);
  await page.click('.btn-stop');
  await page.click('text=Phone in hand');

  await page.click('.big-time');
  await page.waitForFunction(() => /^\d{1,2}:\d\d$/.test(document.querySelector('.answer')?.textContent ?? ''));
  check('plays the current time', /^\d{1,2}:\d\d$/.test(await page.locator('.answer').innerText()));
  const time = await lastVib(page);
  check('time starts with start knock, then the time class (long short)', same(time.slice(0, 5), [L, F, L, G, S]));
  await page.click('.btn-stop');

  await page.screenshot({ path: join(SHOTS, 'feel-dark.png'), fullPage: true });
  check('no console errors on the Feel screen', errors.length === 0, errors.join(' | '));
  await context.close();
}

async function links(browser) {
  console.log('\nLinks');
  const { context, page, errors } = await phone(browser);
  await page.goto(`${BASE}?m=battery:42&u=high`);
  await page.waitForSelector('text=Message received');
  check('a link opens the message card', true);
  check('nothing vibrates before the user taps (browser rule)', (await vib(page)).length === 0);
  check('the linked message is shown', (await page.locator('.answer').textContent()) === 'Battery 42 percent (high urgency)');
  await page.click('text=Play it');
  // start LLL (high) | battery SL | 4 = SSSS | 2 = SS
  const got = await lastVib(page);
  check(
    'plays the linked message with three start knocks',
    same(got, [L, G, L, G, L, F, S, G, L, F, S, G, S, G, S, G, S, F, S, G, S]),
    `got ${JSON.stringify(got)}`,
  );
  await page.click('.btn-stop');

  await page.goto(`${BASE}#/play?m=nav:arrive`);
  await page.waitForSelector('text=Message received');
  check('a hash link works too', (await page.locator('.answer').textContent()) === 'You have arrived');

  await page.goto(`${BASE}?m=battery:999`);
  await page.waitForSelector('.toast');
  check('a bad link shows a clear message and plays nothing', (await page.locator('.toast').innerText()).startsWith('Link not understood'));
  check('a bad link shows no message card', (await page.locator('text=Message received').count()) === 0);

  await page.goto(`${BASE}?m=${encodeURIComponent('<img src=x onerror=alert(1)>')}`);
  await page.waitForSelector('.toast');
  check('a hostile link is rejected', (await page.locator('.toast').innerText()).startsWith('Link not understood'));
  check('no console errors from links', errors.length === 0, errors.join(' | '));
  await context.close();
}

async function compose(browser) {
  console.log('\nCompose screen');
  const { context, page, errors } = await phone(browser);
  await page.goto(BASE);
  await tab(page, 'Compose');
  await page.waitForSelector('textarea.code');
  check('starts with a valid message', (await page.locator('#json-status').innerText()) === 'Valid. Means: Battery 73 percent');
  check('the compiler check passes for the Sparsh code', (await page.locator('.card-good .status-good').innerText()).startsWith('Passed.'));

  await page.locator('.choice-row button', { hasText: 'Direction' }).click();
  check('switching kind rewrites the JSON', (await page.locator('#json-status').innerText()) === 'Valid. Means: Turn left, near (high urgency)');
  await page.waitForFunction(() => document.querySelector('.linkbox code')?.textContent?.includes('nav:left:near'));
  const link = await page.locator('.linkbox code').first().innerText();
  check('builds a web link with the message', link === `${BASE}?m=nav:left:near&u=high`, link);
  check('builds an app link', (await page.locator('.linkbox code').nth(1).innerText()) === 'hapticlang://play?m=nav:left:near&u=high');
  await page.waitForSelector('img.qr');
  check('draws a QR code', (await page.locator('img.qr').getAttribute('src')).startsWith('data:image/png'));

  await page.locator('.card', { hasText: '2. The pattern' }).locator('button', { hasText: 'Play' }).click();
  // start LLL | nav LL | left LS | near S
  check('plays the composed message', same(await lastVib(page), [L, G, L, G, L, F, L, G, L, F, L, G, S, F, S]));
  await page.waitForSelector('.pulse-now');
  check('the ribbon follows the pattern', true);
  await page.click('.btn-stop');

  await page.fill('textarea.code', '{"type":"battery","value":250}');
  check('explains an out-of-range value', (await page.locator('#json-status').innerText()) === 'battery value must be a whole number from 0 to 100');
  check('offers no link for an invalid message', (await page.locator('img.qr').count()) === 0);
  await page.fill('textarea.code', '{"type":');
  check('explains broken JSON', (await page.locator('#json-status').innerText()) === 'This is not valid JSON yet.');
  await page.fill('textarea.code', '{"type":"time","hour":9,"minute":5}');
  check('accepts hand-written JSON', (await page.locator('#json-status').innerText()) === 'Valid. Means: 9:05');

  await page.click('text=Naive (count pulses)');
  await page.waitForSelector('.card-warn');
  check('the compiler refuses the naive counting code', (await page.locator('.card-warn .status-bad').innerText()).startsWith('Refused:'));
  await page.screenshot({ path: join(SHOTS, 'compose-dark.png'), fullPage: true });
  check('no console errors on the Compose screen', errors.length === 0, errors.join(' | '));
  await context.close();
}

async function learn(browser) {
  console.log('\nLearn screen');
  // A profile with seven wrong answers in a row: one more must slow the tempo.
  const wrong = { correct: false, countErrors: 0, lengthErrors: 0 };
  const profile = { unit: 160, recent: Array(7).fill(wrong), sinceTempoChange: 7 };
  const { context, page, errors } = await phone(browser, { profile });
  await page.goto(BASE);
  await tab(page, 'Learn');
  await page.waitForSelector('.digit-grid');

  await page.locator('.digit', { hasText: '7' }).click();
  check('tapping a digit plays just that digit (7 = long short short)', same(await lastVib(page), [L, G, S, G, S]));
  await idle(page);
  await page.locator('.word', { hasText: 'right' }).click();
  check('tapping a direction plays it (right = short long)', same(await lastVib(page), [S, G, L]));
  await idle(page);

  // Math.random is pinned, so "one digit" practice always plays 4.
  await page.click('text=Play a pattern');
  check('practice plays a full frame for the digit 4', same(await lastVib(page), [L, F, S, G, S, F, S, G, S, G, S, G, S]));
  check('practice does not show the pattern before the answer', (await page.locator('.ribbon').count()) === 0);
  await idle(page);
  await page.locator('.keypad .key', { hasText: '4' }).click();
  await page.locator('.keypad .key-go').click();
  await page.waitForSelector('.feedback');
  check('a right answer is confirmed', (await page.locator('.feedback-title').textContent()) === 'Right.');
  check('the pattern is revealed after answering', (await page.locator('.feedback .ribbon').count()) === 1);

  await page.click('text=Next pattern');
  await idle(page);
  await page.locator('.keypad .key', { hasText: '5' }).click();
  await page.locator('.keypad .key-go').click();
  await page.waitForSelector('.feedback-bad');
  check('a wrong answer shows what it was', (await page.locator('.feedback').innerText()).includes('It was: Number 4'));
  // Recent answers are now 7 wrong, 1 right, 1 wrong: not yet a full window since the seed.
  // The seeded profile had 7 since the last tempo change, so the first answer made 8 with 1 right.
  await page.waitForSelector('.log li');
  const log = await page.locator('.log li').first().innerText();
  check('the app slowed down after many wrong answers and says why', log.startsWith('Slowed down to 180 ms'), log);
  check('the profile card shows the new tempo', (await page.locator('.facts').innerText()).includes('180 ms short pulse'));

  await page.click('text=Next pattern');
  check('the next pattern is played at the slower tempo', (await lastVib(page))[0] === 540);
  await page.click('.link >> nth=0').catch(() => {});
  await page.screenshot({ path: join(SHOTS, 'learn-dark.png'), fullPage: true });
  check('no console errors on the Learn screen', errors.length === 0, errors.join(' | '));
  await context.close();
}

async function tapOut(page, glyphs) {
  const box = await page.locator('.pad').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let g = 0; g < glyphs.length; g++) {
    if (g > 0) await page.waitForTimeout(850);
    for (const pulse of glyphs[g]) {
      await page.mouse.down();
      await page.waitForTimeout(pulse === 'L' ? 520 : 70);
      await page.mouse.up();
      await page.waitForTimeout(140);
    }
  }
}

async function reply(browser) {
  console.log('\nReply screen');
  const { context, page, errors } = await phone(browser);
  await page.goto(BASE);
  await page.click('.big-battery');
  await page.click('.btn-stop');
  await tab(page, 'Reply');
  await page.waitForSelector('.pad');

  await tapOut(page, ['SS']);
  await page.waitForSelector('.reading-title');
  check('two short taps are read as "Got it"', (await page.locator('.reading-title').textContent()) === 'Got it');
  check('the reply is given back as JSON', (await page.locator('.code-inline').innerText()) === '{"type":"reply","value":"ack"}');

  await tapOut(page, ['LLL']);
  await page.waitForFunction(() => document.querySelector('.reading-title')?.textContent === 'Urgent, get help');
  check('three long presses are read as urgent', true);

  await tapOut(page, ['SL']);
  await page.waitForFunction(() => document.querySelector('.reading-title')?.textContent === 'Remind me later');
  check('short then long is read as "later"', true);

  await tapOut(page, ['LSL']);
  await page.waitForFunction(() => document.querySelector('.reading-title')?.textContent === 'Not a known reply');
  check('an unknown rhythm is not guessed at', (await page.locator('.code-inline').count()) === 0);

  const before = (await vib(page)).length;
  await tapOut(page, ['S']);
  await page.waitForFunction(() => document.querySelector('.reading-title')?.textContent === 'Say that again');
  const after = await vib(page);
  check('one short tap replays the last pattern', after.length === before + 1 && Array.isArray(after[after.length - 1]) && after[after.length - 1].length === 17);
  await idle(page);

  await page.click('text=A number');
  await tapOut(page, ['LSS', 'SSS']);
  await page.waitForFunction(() => document.querySelector('.reading-title')?.textContent === 'Number 73');
  check('a tapped number is read digit by digit (73)', (await page.locator('.code-inline').innerText()) === '{"type":"number","value":73}');

  // Keyboard users can tap with the space bar.
  await page.click('text=A reply');
  await page.locator('.pad').focus();
  for (let i = 0; i < 2; i++) {
    await page.keyboard.down('Space');
    await page.waitForTimeout(70);
    await page.keyboard.up('Space');
    await page.waitForTimeout(140);
  }
  await page.waitForFunction(() => document.querySelector('.reading-title')?.textContent === 'Got it');
  check('the pad works from the keyboard', true);

  // Calibration: a slow tapper teaches the app their rhythm.
  await page.click('text=Calibrate my taps');
  const box = await page.locator('.pad').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (const ms of [300, 300, 300, 1100, 1100, 1100]) {
    await page.mouse.down();
    await page.waitForTimeout(ms);
    await page.mouse.up();
    await page.waitForTimeout(160);
  }
  await page.waitForSelector('.toast');
  const toast = await page.locator('.toast').innerText();
  const border = Number(/(\d+) ms/.exec(toast)?.[1]);
  check('calibration sets a personal short/long border', border > 450 && border < 720, toast);
  await page.screenshot({ path: join(SHOTS, 'reply-dark.png'), fullPage: true });
  check('no console errors on the Reply screen', errors.length === 0, errors.join(' | '));
  await context.close();
}

async function lab(browser) {
  console.log('\nLab: blind test');
  const { context, page, errors } = await phone(browser);
  await page.goto(BASE);
  await tab(page, 'Lab');
  await page.waitForSelector('text=Start a participant');
  check('start is disabled without a participant code', await page.locator('button', { hasText: /^Start$/ }).isDisabled());
  await page.fill('.field input', 'P01');
  await page.locator('button', { hasText: /^Start$/ }).click();
  await page.waitForSelector('text=Training block');
  check('the first participant starts with the Sparsh code', (await page.locator('.card .lead').innerText()) === 'Sparsh code (long = 5)');
  await page.click('text=Begin block');

  await page.click('text=Play pattern');
  const first = await lastVib(page);
  check('a study pattern uses the fixed study tempo (150 ms)', first[0] === 450 && first.includes(150), JSON.stringify(first.slice(0, 6)));
  check('no keypad while the pattern is playing', (await page.locator('.keypad').count()) === 0);
  await page.waitForSelector('.keypad', { timeout: 20000 });
  await page.locator('.keypad .key', { hasText: '1' }).click();
  await page.locator('.keypad .key', { hasText: '2' }).click();
  await page.locator('.keypad .key-go').click();
  await page.waitForSelector('.feedback');
  check('training shows the right value to tell the participant', /^Tell them: it was \d+\.$/.test(await page.locator('.feedback-title').textContent()));
  await page.locator('.feedback button', { hasText: 'Next' }).click();

  await page.click('text=Play pattern');
  await page.waitForSelector('.keypad', { timeout: 20000 });
  await page.click('text=Play again (0)');
  await page.waitForSelector('text=Play again (1)', { timeout: 20000 });
  await page.waitForFunction(() => !document.querySelector('.orb-live'), null, { timeout: 20000 });
  await page.click('text=No answer');
  await page.waitForSelector('.feedback');
  check('"no answer" is recorded and shown', (await page.locator('.feedback').innerText()).includes('They said: no answer'));
  await page.locator('.feedback button', { hasText: 'Next' }).click();

  // An accidental reload must not lose the session.
  await page.reload();
  await tab(page, 'Lab');
  await page.waitForSelector('.progress');
  check('the session survives a reload at the right place', (await page.locator('.b-trial-head').innerText()).includes('Training 3 of 10'));

  await page.locator('.choice-row button', { hasText: 'Results' }).click();
  await page.waitForSelector('text=Recognition accuracy');
  check('results count participants and answers', (await page.locator('.card .lead').first().innerText()) === '1 participant, 2 answers on this phone.');
  check('results never invent test numbers', (await page.locator('.facts').first().innerText()).includes('no data'));
  await page.screenshot({ path: join(SHOTS, 'lab-results-dark.png'), fullPage: true });

  const [download] = await Promise.all([page.waitForEvent('download'), page.click('text=Export CSV')]);
  const csv = readFileSync(await download.path(), 'utf8').trim().split('\n');
  check('the CSV has a header and one row per answer', csv.length === 3 && csv[0].startsWith('participant,condition,phase,index,target'), csv[0]);
  check('the CSV row holds the typed answer', /^P01,bar5,train,0,\d+,false,12,0,\d+,\d+,150,/.test(csv[1]), csv[1]);
  check('the CSV row holds the empty answer and the replay', /^P01,bar5,train,1,\d+,false,,1,/.test(csv[2]), csv[2]);

  await page.locator('.choice-row button', { hasText: 'Blind test' }).click();
  await page.click('text=End this session early');
  await page.click('text=Yes, end this session');
  await page.waitForSelector('text=Start a participant');
  await page.fill('.field input', 'P01');
  check('a participant code cannot be reused', await page.locator('button', { hasText: /^Start$/ }).isDisabled());
  await page.fill('.field input', 'P02');
  await page.locator('button', { hasText: /^Start$/ }).click();
  await page.waitForSelector('text=Training block');
  check('the second participant starts with the baseline (counterbalanced)', (await page.locator('.card .lead').innerText()) === 'Counting code (baseline)');
  await page.screenshot({ path: join(SHOTS, 'lab-study-dark.png'), fullPage: true });

  console.log('\nLab: this phone');
  await page.locator('.choice-row button', { hasText: 'This phone' }).click();
  await page.waitForSelector('text=Motor test');
  await page.locator('.pulse-grid button', { hasText: '80 ms' }).click();
  check('the motor test plays three pulses of the chosen length', same(await lastVib(page), [80, 100, 80, 100, 80]));
  await idle(page);
  await page.locator('.card', { hasText: 'Motor test' }).locator('.choice-row button', { hasText: /^200$/ }).click();
  await page.waitForFunction(() => document.querySelector('.facts')?.textContent?.includes('200 ms'));
  check('choosing a minimum pulse changes the device profile', true);
  await tab(page, 'Feel');
  await page.click('.big-battery');
  const slow = await lastVib(page);
  check('the language then never uses a shorter pulse', Math.min(...slow) >= 200, JSON.stringify(slow.slice(0, 5)));
  await page.click('.btn-stop');
  await tab(page, 'Lab');
  await page.locator('.choice-row button', { hasText: 'This phone' }).click();
  await page.screenshot({ path: join(SHOTS, 'lab-device-dark.png'), fullPage: true });

  await page.locator('.choice-row button', { hasText: 'Results' }).click();
  await page.click('text=Delete all answers');
  await page.click('text=Yes, delete all answers');
  await page.waitForSelector('text=No results yet');
  check('data can be deleted after a confirmation', true);
  check('no console errors in the Lab', errors.length === 0, errors.join(' | '));
  await context.close();
}

async function link(browser) {
  console.log('\nLink screen (phone to phone through the table)');
  const { context, page, errors } = await phone(browser);
  await page.goto(BASE);
  await tab(page, 'Link');
  const status = () => page.locator('[data-testid=link-status]').textContent();

  // Receive, on the built-in simulated table.
  await page.click('text=Try a simulated table');
  await page.waitForSelector('[data-testid=link-heard] li', { timeout: 15000 });
  const first = page.locator('[data-testid=link-heard] li').first();
  check('simulated table: the receiver reads the message', (await first.locator('.reading-title').textContent()) === 'Number 472');
  check('simulated table: the decoded JSON is shown', (await first.locator('code').textContent()) === '{"type":"number","value":472,"urgency":"low"}');
  check('simulated table: the reading is labelled as simulated', (await first.locator('.meta').textContent()).startsWith('Simulated.'));
  check('signal meter shows a signal', /x over noise$/.test(await page.locator('[data-testid=link-signal]').textContent()));

  // Listening needs real motion data; a browser with no sensor must say so and not hang.
  await page.click('text=Start listening');
  await page.waitForFunction(() => /motion sensor/i.test(document.querySelector('[data-testid=link-status]').textContent), null, { timeout: 5000 });
  const refused = await status();
  check('no sensor: says so instead of pretending to listen', /motion sensor/i.test(refused) && !/^Listening/.test(refused), refused);

  // Send: the motor array must carry the code at full strength timing.
  await page.locator('.chip', { hasText: 'Send' }).click();
  await page.fill('input[aria-label="Code to send"]', '305');
  await page.click('text=Send it');
  await page.waitForSelector('.ribbon');
  const sentArray = await lastVib(page);
  check('send: shows what is being sent', (await page.locator('.card .reading-title').textContent()) === 'Number 305');
  check('send: hands an on/off pattern to the motor', Array.isArray(sentArray) && sentArray.length > 10 && sentArray.every((ms) => ms >= 150));
  await idle(page);
  await page.click('.btn-stop').catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.btn-stop'), null, { timeout: 30000 });

  // Loopback: the exact array given to the motor is turned into a synthetic
  // table vibration (175 Hz tone, 200 Hz sensor, gravity, noise) and fed to the
  // listener through the replay hook. The receiver must read the same code.
  await page.locator('.chip', { hasText: 'Receive' }).click();
  await page.evaluate(async (pattern) => {
    const samples = [];
    const dt = 5;
    let t = 0;
    let seed = 12345;
    const noise = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 4294967296 - 0.5) * 0.04;
    };
    const add = (ms, on) => {
      const end = t + ms;
      for (; t < end; t += dt) {
        const v = on ? 0.3 * Math.sin((2 * Math.PI * 175 * t) / 1000) : 0;
        samples.push({ t, x: v + noise(), y: 0.7 * v + noise(), z: 9.81 + 0.5 * v + noise() });
      }
    };
    add(1000, false);
    pattern.forEach((ms, i) => add(ms, i % 2 === 0));
    add(3500, false);
    for (let i = 0; i < samples.length; i += 20) {
      window.__sparshLink.feed(samples.slice(i, i + 20));
      if (i % 400 === 0) await new Promise((r) => setTimeout(r, 0));
    }
  }, sentArray);
  await page.waitForFunction(() => document.querySelectorAll('[data-testid=link-heard] li').length >= 2, null, { timeout: 15000 });
  const looped = page.locator('[data-testid=link-heard] li').first();
  check('loopback: the sent motor pattern is read back as the same code', (await looped.locator('.reading-title').textContent()) === 'Number 305');
  check('loopback: labelled as a replayed recording, not as a live reading', (await looped.locator('.meta').textContent()).startsWith('Replayed recording.'));
  await page.screenshot({ path: join(SHOTS, 'link-receive.png'), fullPage: true });

  // Measure.
  await page.locator('.chip', { hasText: 'Measure' }).click();
  await page.click('text=Run on the simulated table');
  await page.waitForSelector('[data-testid=link-runs] tbody tr', { timeout: 20000 });
  const row = await page.locator('[data-testid=link-runs] tbody tr').first().innerText();
  check('measure: simulated probe reads all 64 bits', /0\/64/.test(row), row);
  check('measure: the run is marked simulated', /simulated/i.test(row), row);
  check('measure: simulated runs are not reported as measured', /^No measured run/.test(await page.locator('[data-testid=link-best]').textContent()));
  const before = (await vib(page)).length;
  await page.click('text=Send test bits');
  await page.waitForTimeout(200);
  const probe = await lastVib(page);
  check('measure: sends the test bits to the motor', (await vib(page)).length === before + 1 && probe.every((ms) => ms % 200 === 0 && ms > 0));
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('text=Export CSV')]);
  const csv = readFileSync(await download.path(), 'utf8');
  check('measure: CSV has a header and the run', csv.startsWith('at,source,surface') && csv.includes(',simulated,') && csv.trim().split('\n').length === 2);
  await page.reload();
  await tab(page, 'Link');
  await page.locator('.chip', { hasText: 'Measure' }).click();
  check('measure: runs survive a reload', (await page.locator('[data-testid=link-runs] tbody tr').count()) === 1);
  await page.screenshot({ path: join(SHOTS, 'link-measure.png'), fullPage: true });
  check('no console errors on the Link screen', errors.length === 0, errors.join(' | '));
  await context.close();
}

// Same formulas as src/engine/guide.ts, kept here so the test does not import app code.
function offsetPoint(p, bearing, metres) {
  const R = 6371000;
  const rad = (d) => (d * Math.PI) / 180;
  const d = metres / R;
  const b = rad(bearing);
  const lat1 = rad(p.lat);
  const lon1 = rad(p.lon);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lon2 = lon1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return { lat: (lat2 * 180) / Math.PI, lon: (lon2 * 180) / Math.PI };
}

async function walk(browser) {
  console.log('\nWalk screen (simulated walk, then a GPS walk with emulated position and compass)');
  const { context, page, errors } = await phone(browser);
  const GATE = { lat: 26.8467, lon: 80.9462 };
  await context.grantPermissions(['geolocation'], { origin: BASE.replace(/\/$/, '') });
  await context.setGeolocation({ latitude: GATE.lat, longitude: GATE.lon, accuracy: 5 });
  await page.goto(BASE);
  await tab(page, 'Walk');
  check('walk: empty state asks to save a place', (await page.locator('text=No saved places yet').count()) === 1);

  // 1. The scripted walk.
  const before = (await vib(page)).length;
  await page.click('text=Try a simulated walk');
  await page.waitForFunction(() => document.querySelector('[data-testid=walk-cue]')?.textContent?.includes('Turn back'), null, { timeout: 8000 });
  check('walk sim: first cue says turn back (walking away)', true);
  check('walk sim: the cue is labelled simulated', (await page.locator('[data-testid=walk-cue]').textContent()).startsWith('Simulated. '));
  check('walk sim: the cue goes to the motor', (await vib(page)).length > before);
  await page.click('[data-testid=walk-confirm]');
  check('walk sim: Got it confirms the cue', /1 confirmed/.test(await page.locator('[data-testid=walk-summary]').textContent()));
  await page.screenshot({ path: join(SHOTS, 'walk-guiding.png'), fullPage: true });
  await page.waitForFunction(() => /Turn right/.test(document.querySelector('[data-testid=walk-cue]')?.textContent ?? ''), null, { timeout: 30000 });
  check('walk sim: guided right after the side street', true);
  await page.waitForFunction(() => /Arrived at/.test(document.querySelector('[data-testid=walk-status]')?.textContent ?? ''), null, { timeout: 60000 });
  const cues = await page.locator('[data-testid=walk-cues]').innerText();
  check('walk sim: ends with an arrival cue', /You have arrived/.test(cues), cues);
  check('walk sim: unconfirmed cues were repeated', /not confirmed, repeated/.test(cues), cues);
  const simRow = await page.locator('[data-testid=walk-trips] tbody tr').first().innerText();
  check('walk sim: trip saved as simulated and arrived', /simulated/i.test(simRow) && /yes/i.test(simRow), simRow);
  check('walk sim: simulated trips are not counted as results', /^No real \(GPS\) trip yet/.test(await page.locator('[data-testid=walk-real]').textContent()));

  // 2. A GPS walk: save the gate, stand 100 m south facing south, then reach it.
  // Poor GPS (indoors): the place is not saved.
  await context.setGeolocation({ latitude: GATE.lat, longitude: GATE.lon, accuracy: 80 });
  await page.fill('input[aria-label="Name of this place"]', 'Indoors');
  await page.click('text=Save where I am');
  await page.waitForFunction(() => /Not saved: GPS is only accurate to about 80 m/.test(document.querySelector('[data-testid=walk-status]')?.textContent ?? ''), null, { timeout: 25000 });
  check('walk gps: refuses to save a place from a poor fix', (await page.locator('.chip', { hasText: 'Indoors' }).count()) === 0);
  await context.setGeolocation({ latitude: GATE.lat, longitude: GATE.lon, accuracy: 5 });
  // Poor GPS (indoors): the place is not saved.
  await context.setGeolocation({ latitude: GATE.lat, longitude: GATE.lon, accuracy: 80 });
  await page.fill('input[aria-label="Name of this place"]', 'Indoors');
  await page.click('text=Save where I am');
  await page.waitForFunction(() => /Not saved: GPS is only accurate to about 80 m/.test(document.querySelector('[data-testid=walk-status]')?.textContent ?? ''), null, { timeout: 25000 });
  check('walk gps: refuses to save a place from a poor fix', (await page.locator('.chip', { hasText: 'Indoors' }).count()) === 0);
  await context.setGeolocation({ latitude: GATE.lat, longitude: GATE.lon, accuracy: 5 });
  await page.fill('input[aria-label="Name of this place"]', 'Hostel gate');
  await page.click('text=Save where I am');
  await page.waitForFunction(() => /Saved Hostel gate/.test(document.querySelector('[data-testid=walk-status]')?.textContent ?? ''));
  check('walk gps: saves the current position as a place', (await page.locator('.chip', { hasText: 'Hostel gate' }).count()) === 1);
  const south = offsetPoint(GATE, 180, 100);
  await context.setGeolocation({ latitude: south.lat, longitude: south.lon, accuracy: 6 });
  // Facing south: alpha 180 means a compass heading of 180.
  await page.evaluate(() => {
    window.__compass = window.setInterval(() => {
      const e = new Event('deviceorientationabsolute');
      Object.assign(e, { alpha: 180, beta: 0, gamma: 0, absolute: true });
      window.dispatchEvent(e);
    }, 200);
  });
  const vibBefore = (await vib(page)).length;
  await page.click('text=Guide me there');
  await page.waitForFunction(() => /Turn back, mid/.test(document.querySelector('[data-testid=walk-cue]')?.textContent ?? ''), null, { timeout: 8000 });
  check('walk gps: facing away 100 m out gives "Turn back, mid"', true);
  check('walk gps: heading comes from the compass', /Heading from the compass/.test(await page.locator('[data-testid=walk-live]').innerText()));
  check('walk gps: the cue is played on the motor', (await vib(page)).length > vibBefore);
  await page.click('[data-testid=walk-confirm]');
  // Turn to face north: the cue changes to straight.
  await page.evaluate(() => {
    window.clearInterval(window.__compass);
    window.__compass = window.setInterval(() => {
      const e = new Event('deviceorientationabsolute');
      Object.assign(e, { alpha: 0, beta: 0, gamma: 0, absolute: true });
      window.dispatchEvent(e);
    }, 200);
  });
  await page.waitForFunction(() => /Go straight, mid/.test(document.querySelector('[data-testid=walk-cue]')?.textContent ?? ''), null, { timeout: 8000 });
  check('walk gps: turning to face the place gives "Go straight"', true);
  await context.setGeolocation({ latitude: GATE.lat, longitude: GATE.lon, accuracy: 6 });
  await page.waitForFunction(() => /Arrived at Hostel gate/.test(document.querySelector('[data-testid=walk-status]')?.textContent ?? ''), null, { timeout: 15000 });
  check('walk gps: reaching the place ends the trip', true);
  const gpsRow = await page.locator('[data-testid=walk-trips] tbody tr').first().innerText();
  check('walk gps: trip saved as gps and arrived', /gps/i.test(gpsRow) && /yes/i.test(gpsRow), gpsRow);
  check('walk gps: real trips are counted', /1 of 1 real trips arrived/.test(await page.locator('[data-testid=walk-real]').textContent()));
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('text=Export trips CSV')]);
  const csv = readFileSync(await download.path(), 'utf8');
  check('walk: trips CSV has a header and both trips', csv.startsWith('at,source,place') && csv.trim().split('\n').length === 3, csv);
  await page.reload();
  await tab(page, 'Walk');
  check('walk: places and trips survive a reload', (await page.locator('.chip', { hasText: 'Hostel gate' }).count()) === 1 && (await page.locator('[data-testid=walk-trips] tbody tr').count()) === 2);
  await page.screenshot({ path: join(SHOTS, 'walk.png'), fullPage: true });
  check('no console errors on the Walk screen', errors.length === 0, errors.join(' | '));
  await context.close();
}

async function detect(browser) {
  console.log('\nEnvironment detection from the motion sensor');
  const { context, page, errors } = await phone(browser);
  await context.grantPermissions(['accelerometer', 'gyroscope'], { origin: BASE.replace(/\/$/, '') });
  await page.goto(BASE);
  await page.waitForSelector('.big-battery');
  // Feed the page a walking person's acceleration: gravity plus a 1.8 Hz swing.
  await page.evaluate(() => {
    let t = 0;
    window.__walking = true;
    window.__motion = window.setInterval(() => {
      t += 1 / 60;
      const swing = window.__walking ? 2.2 * Math.sin(2 * Math.PI * 1.8 * t) : 0.01 * Math.sin(t * 97);
      window.dispatchEvent(new DeviceMotionEvent('devicemotion', { accelerationIncludingGravity: { x: 0.1, y: 9.81 + swing, z: 0.2 }, interval: 16 }));
    }, 1000 / 60);
  });
  await page.click('.chip >> text=Detect');
  await page.waitForFunction(() => /Detected: moving/.test(document.querySelector('[data-testid=env-note]')?.textContent ?? ''), null, { timeout: 8000 });
  check('detect: a walking motion switches to "moving"', true);
  await page.click('.big-battery');
  const moving = await lastVib(page);
  check('detect: moving plays longer pulses (200 ms short)', moving[0] === 600 && moving.includes(200), JSON.stringify(moving));
  check('detect: moving plays the frame twice', moving.length > 2 * 17, String(moving.length));
  await page.click('.btn-stop');
  await page.evaluate(() => {
    window.__walking = false;
  });
  await page.waitForFunction(() => /Detected: still/.test(document.querySelector('[data-testid=env-note]')?.textContent ?? ''), null, { timeout: 8000 });
  check('detect: lying still switches back to "still"', true);
  await page.click('.big-battery');
  check('detect: still plays the normal pattern again', same(await lastVib(page), [L, F, S, G, L, F, L, G, S, G, S, F, S, G, S, G, S]));
  // The phone's own motor shakes it. Shaking while a pattern plays must not
  // read as walking (found on the real phone: a still phone said "moving").
  await page.evaluate(() => {
    window.__walking = true;
  });
  await page.waitForTimeout(3500);
  check('detect: the app\'s own vibration is not read as walking', /Detected: still/.test(await page.locator('[data-testid=env-note]').textContent()));
  await page.evaluate(() => {
    window.__walking = false;
  });
  await page.click('.btn-stop');
  check('no console errors with detection on', errors.length === 0, errors.join(' | '));
  await context.close();
}

async function noMotor(browser) {
  console.log('\nScreen-only device (laptop or iPhone)');
  const { context, page, errors } = await phone(browser, { vibrator: false, scheme: 'light' });
  await page.goto(BASE);
  await page.waitForSelector('.big-time');
  check('shows the "screen only" badge', (await page.locator('.badge').textContent()) === 'Screen only');
  await page.click('.big-time');
  await page.waitForSelector('.orb-on', { timeout: 5000 });
  check('still shows the pattern on the orb', true);
  await page.waitForSelector('.pulse-now');
  check('still shows the pattern on the ribbon', true);
  await page.click('.btn-stop');
  await page.screenshot({ path: join(SHOTS, 'feel-light.png'), fullPage: true });
  await tab(page, 'Lab');
  check('warns that a real test needs the Android app', (await page.locator('.status-bad').innerText()).startsWith('This device cannot vibrate'));
  check('no console errors without a motor', errors.length === 0, errors.join(' | '));
  await context.close();
}

async function layout(browser) {
  console.log('\nLayout on small and large phones');
  for (const width of [320, 360, 412]) {
    const { context, page, errors } = await phone(browser, { width });
    await page.goto(`${BASE}?m=battery:88`);
    for (const name of ['Feel', 'Walk', 'Learn', 'Link', 'More', 'Compose', 'Reply', 'Lab']) {
      await tab(page, name);
      await page.waitForTimeout(250);
      const report = await page.evaluate(() => {
        const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
        const small = [];
        const outside = [];
        for (const el of document.querySelectorAll('button, input:not([type=range]), textarea, summary')) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          if (r.height < 44) small.push(`${el.className || el.tagName}:${Math.round(r.height)}`);
          if (r.left < -1 || r.right > window.innerWidth + 1) outside.push(el.className || el.tagName);
        }
        return { overflow, small, outside };
      });
      check(`${width}px ${name}: no sideways scroll`, report.overflow <= 0, `overflow ${report.overflow}px`);
      check(`${width}px ${name}: every control is at least 44px tall`, report.small.length === 0, report.small.join(', '));
      check(`${width}px ${name}: nothing is cut off at the edges`, report.outside.length === 0, report.outside.join(', '));
      if (width === 320) await page.screenshot({ path: join(SHOTS, `narrow-${name.toLowerCase()}.png`), fullPage: true });
    }
    check(`${width}px: no console errors`, errors.length === 0, errors.join(' | '));
    await context.close();
  }
}

async function main() {
  if (!existsSync(join(ROOT, DIST, 'index.html'))) {
    console.error('dist/ is missing. Run "npm run build" first.');
    process.exit(2);
  }
  const executablePath = BROWSERS.find((p) => existsSync(p));
  if (!executablePath) {
    console.error('No Chromium-based browser found. Set BROWSER_PATH.');
    process.exit(2);
  }
  mkdirSync(SHOTS, { recursive: true });

  const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--outDir', DIST], { cwd: ROOT, stdio: 'ignore' });
  let browser;
  try {
    await waitForServer();
    browser = await chromium.launch({ executablePath, headless: true });
    console.log(`Browser: ${executablePath}`);
    for (const suite of [feelScreen, links, compose, learn, reply, lab, link, walk, detect, noMotor, layout]) {
      try {
        await suite(browser);
      } catch (error) {
        failures.push(`${suite.name} crashed`);
        console.log(`  FAIL  ${suite.name} crashed: ${String(error).split('\n')[0]}`);
      }
    }
  } finally {
    await browser?.close();
    server.kill();
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const f of failures) console.log(`  - ${f}`);
    process.exit(1);
  }
}

await main();
