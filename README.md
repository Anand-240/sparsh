# Sparsh

A haptic language layer for Android. Send the phone a small JSON message and it says it by touch. Tap a rhythm back and the app reads it. Save a place and the phone walks you back to it by touch: direction, distance, urgency, and a tap to confirm. Lay a second phone on the same table and it reads the message too, through the table, with no radio.

Built for SpectoV National Hackathon SNH'26, App Development track, challenge **SNH-AD-02 HapticLang**.

```json
{ "type": "battery", "value": 73 }
```

becomes: one long knock (start), short-long (battery), long-short-short (7), short-short-short (3).

## The problem

A blind person's phone speaks everything aloud through the screen reader, so people nearby hear it. The usual fix is to wear earphones all day, and many users do not want to.

In a four-week study of eight expert blind phone users in India (Jain, Diwakar and Swaminathan, "Smartphone Usage by Expert Blind Users", CHI 2021):

- three of the eight were not comfortable wearing headphones through the day, for health or safety reasons;
- participants checked the battery level about 10 times a day, and one asked for a dedicated gesture for it;
- participants wanted quicker ways to get the battery level and the time.

That study does **not** mention vibration. Giving these answers by touch is this project's proposal, not something those participants asked for.

## What it does

| Challenge output | Where it is in Sparsh |
|---|---|
| Semantic-to-haptic conversion | `src/engine/frame.ts` and `compile.ts`: JSON message to frame to on/off waveform |
| Multiple haptic patterns | Four message kinds (battery, time, number, direction), three urgency levels, exact and quick detail: over 5,000 distinct messages |
| Device capability adaptation | The Kotlin plugin reports `hasAmplitudeControl()`. Without it the pattern is rhythm only; with it short pulses also play softer. A motor test sets the shortest usable pulse |
| User personalisation | Learning profile: tempo, pair chunking and long-pulse length adapt to the mistakes a user makes. Environment: a pocket/walking mode with longer, repeated, full-strength pulses, set by hand or detected from the accelerometer ("Detect") |
| Haptic feedback decoding | `decode.ts` reads any waveform back into its message. `tap.ts` reads rhythms the user taps on screen (four replies, or a number). `sense.ts` reads a pattern another phone vibrates into the table, from the accelerometer alone (the Link tab) |
| Measurable recognition accuracy | A built-in blind test with a baseline, per-answer CSV export and an analysis script |

### The language

Every message is a frame: `START  KIND  payload`.

- **START** carries urgency: one, two or three long knocks.
- **KIND** says what follows: battery, time, number or direction.
- **Numbers** follow one rule: a long pulse is five, a short pulse is one, longs first. So 7 is long-short-short. Zero is two longs. No digit needs more than five pulses, and nobody counts past four.

Messages can arrive as a link or QR code, from any app or web page:

```
hapticlang://play?m=battery:73
hapticlang://play?m=time:14:35&d=coarse
hapticlang://play?m=nav:left:near&u=high
```

### Walk back: the navigation example, for real

The challenge text gives one example: instead of "Navigation alert", the phone should say *direction + urgency + distance + confirmation* by touch. The Walk tab does exactly that with real GPS and a real compass.

1. Stand somewhere you want to come back to (a bus stop, a hostel gate, where you parked) and tap **Save where I am**.
2. Later, tap **Guide me there**. Every cue is one Sparsh nav message:
   - **urgency** in the start knocks: low when you are going the right way, normal for a turn, high when you are walking away or have arrived;
   - **direction**: straight, left, right, back, or arrived, from the compass heading against the bearing to the place;
   - **distance**: near (under 30 m), mid (under 150 m) or far.
3. **Confirmation**: tap the big "Got it" button. A cue nobody confirms is played again one step more urgent, after 12 s, then 24 s, then 48 s, so a user who cannot answer is reminded, not buzzed nonstop.

Heading comes from the phone's rotation vector sensor (Kotlin plugin), or from the walking direction between two GPS fixes when there is no compass. Turns have 12 degrees of hysteresis so the cue does not flip back and forth. With "Detect" on, walking switches the language to longer, stronger, repeated pulses by itself. The screen stays on while guiding. Position never leaves the phone.

Each trip is saved (start distance, cues, how many were confirmed, median time to confirm, arrived or not) and exports as CSV. A scripted **simulated walk** shows the guide indoors; it is labelled simulated and never counted as a result.

**Status:** tested in unit tests, in the browser with an emulated GPS and compass, and indoors on a realme GT 7T (3 Dec 2026): the location permission prompt, the compass plugin (about 4 headings a second) and a guide to a place saved in the same room (arrived, 3 m away, GPS about 12 m) all worked. **Not yet walked outdoors.**

What the phone test changed: the first indoor fix was only 100 m accurate, and a phone lying still drifted 30 m from where it was saved, which produced a "Turn left" cue for no reason. Saving now waits up to 15 s for the best fix and refuses anything worse than 30 m, and no direction is given from a fix worse than 30 m.

### Table link: one language for a hand and for a phone

Link tab. Phone A vibrates a message. Phone B, lying on the same table, reads its own accelerometer, finds the on/off rhythm in the vibration energy and passes it to the same blind decoder that reads a tapped or felt pattern. No Wi-Fi, no Bluetooth, no pairing. Lift phone B off the table and it stops reading.

- **Receive** shows the vibration the phone feels and every message it reads.
- **Send** plays a code, the battery level or the time at full strength.
- **Measure** sends 64 known test bits at a chosen speed and counts how many the other phone reads wrong, so the usable speed for a given table, distance and pair of phones is measured, not assumed. Runs export as CSV.

The channel itself is not new: see Related work. What is added here is that the machine reads the same human-readable language, on an ordinary on/off motor, inside an ordinary app.

**Status: not yet run between two phones** (only one phone was available). It has been run on one real phone reading its own motor through its own body, which tests the real motor, the real sensor and the decoder, but is a much shorter and stronger path than a table.

Measured on a realme GT 7T, 3 Dec 2026, phone lying on a desk, its own motor read by its own accelerometer:

| Sent | Result |
|---|---|
| Code 305, 150 ms pulses, said twice | Read correctly in 1 of 2 runs; the failed recording was cut short (6.7 s of a 15 s capture) |
| Code 305, 120 ms pulses, said twice | Read correctly, 2 of 2 runs |
| 64 test bits, 200 ms symbols | 0 of 64 wrong in 1 run (4.4 bits/s); not synchronised in another, cause not checked |
| 64 test bits, 120 ms symbols | 0 of 64 wrong in one run, 21 of 64 in another |
| 64 test bits, 90 and 60 ms symbols | Not synchronised: the motor does not stop fast enough |

What the phone test changed: at Android's default 200 Hz cap, nothing decoded. The motor's vibration (about 191 or 203 Hz) folded down to a slow 6 Hz wobble at that sample rate, the failure the software model had predicted for a motor near the sample rate. The app now declares `HIGH_SAMPLING_RATE_SENSORS` (a normal permission, no prompt), which raised this phone's accelerometer to 395 Hz; every result above is at that rate. The app can run the receive chain on a "simulated table"; that is labelled as simulated everywhere and simulated runs are never counted as measurements.

### The compiler refuses bad codebooks

`checkCodebook` rejects a codebook when two patterns in the same position are identical, when a pattern makes the user count more than four equal pulses, or when two patterns differ by less than one pulse the motor can render. The naive "count the pulses" code fails this check; it is kept only as the study baseline.

These are design rules, not measured perceptual constants. The study is what measures real confusions.

## Try it

- **Android APK:** [Releases](https://github.com/Anand-240/sparsh/releases) (debug-signed, Android 7.0 or newer).
- **Web version** (no motor; patterns are drawn on screen): https://anand-240.github.io/sparsh/

## Run it

Requirements: Node 22 or newer. For the Android app also JDK 21 and the Android SDK (platform 36).

```bash
npm install
npm run dev          # web playground at http://localhost:5173
```

In a desktop browser there is no motor, so patterns are shown on screen. Turn on "Sound preview" under Lab > This phone to hear the rhythm.

### Android app

```bash
npm run android:apk
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

Android will ask once to allow installing from this source. To send a message from a laptop:

```bash
adb shell am start -a android.intent.action.VIEW -d "hapticlang://play?m=battery:73"
```

## Design

Built for people who read by touch and for low-vision readers:

- **Type:** Atkinson Hyperlegible, designed by the Braille Institute for low-vision readers, bundled with the app (works offline).
- **Colour:** indigo with turmeric yellow. Yellow on a dark ground is a high-contrast pairing that many low-vision readers find easiest; teal marks something received or correct. Light and dark themes follow the phone.
- **Shape:** large, raised, pressable controls (at least 44 px, most 56 px). A short pulse is drawn as a dot and a long pulse as a bar, the way they feel.
- **App icon and splash:** the mark is the rhythm long-short-short. Sources and the script that renders every size are in `assets/brand/`.

## Tests

```bash
npm run check        # type-check, engine tests, build, browser tests
```

- **Engine, 144 tests** (`tests/engine`). 18 cover the walk guide and environment detection: distance and bearing, the turn borders and their hysteresis, the arrival radius, every cue compiling and decoding back, the confirm-or-repeat schedule, a full simulated walk (turn back, turn right, arrive) and still/walking detection with hysteresis, and that detection forgets what it felt while the app's own motor ran. 58 cover the table link against a simulated motor and accelerometer: messages round-trip at 200 Hz and 60 Hz sampling, noise, a knock and tilt never produce a message, and the limits found in the model (signal strength, sample rate, a motor frequency within about 2 Hz of the sample rate, slow motor ring-down) are asserted, not hidden. A message sent once can be misread near those limits, so the Link tab sends every message twice and the receiver rejects it unless both copies agree. The other 68: every one of the 5,000+ messages round-trips through its frame and through a compiled waveform, with known timing and blind; no two messages share a frame; decoding survives 15% timing jitter; invalid messages, damaged patterns and hostile links fail with a readable error.
- **Browser, 205 checks** (`tests/e2e/run.mjs`). They include the Walk tab (a simulated walk, then a GPS walk with an emulated position and compass: "Turn back, mid" while facing away, "Go straight" after turning, arrival ends the trip, CSV export) and environment detection (a synthetic walking motion switches the pulses to the longer, repeated pattern; lying still switches back; shaking while the app's own pattern plays is not read as walking). The built app runs in a Chromium browser as an Android phone, with `navigator.vibrate` replaced by a recorder. The test presses the real buttons and checks the exact arrays sent to the motor, the link handling, the tap pad, the full study flow with CSV export, the Link tab (including a loopback: the exact array handed to the motor is turned into a synthetic table vibration and must be read back as the same code), and the layout at 320, 360 and 412 px.

### On the phone (5 Dec 2026)

Two scripted runs on the realme GT 7T drove the installed app through Chrome DevTools and read back what Android's vibrator service actually played.

- **Platform (22 checks):** native app detected, accelerometer at 394 Hz, compass about 4 headings a second, keep-screen-on, the motor badge, battery against `dumpsys battery`, time against the phone clock, Detect reading "still", a `hapticlang://` link opening and playing (also when the app was closed: opened in 763 ms), a simulated walk to arrival with a confirmed cue, every screen, Link listening on the real accelerometer, no console errors.
- **Motor and screens (34 checks), starting from empty app data:** the motor played exactly the compiled step list for the battery level (on/off times equal to the millisecond), with alarm usage; Stop cancels the motor; Quick mode plays only the tens; pocket mode plays 200 ms short pulses, twice; Learn plays 7 as long-short-short and 0 as two longs; Compose plays "turn left, near, high urgency" exactly; two real taps on the Reply pad (sent with `adb input`) read as "Got it"; the 80 ms motor test plays 80-100-80-100-80 (this phone swaps such short patterns for its own built-in effect of the same timing); a place saved indoors (GPS about 15 m) and a guide to it arrived.
- **Android Back (6 checks):** Back stops a playing pattern first, then goes from Compose, Reply or Lab to More, from any tab to Feel, and from Feel to the home screen.

What these runs changed:

- Detect said "moving" for a phone lying on a desk, just after the app had played a pattern: the phone had felt its own motor. Detection now ignores the sensor while the motor runs and for 0.5 s after.
- Android Back did nothing. It now works as above (it is also the TalkBack back gesture).
- The phone was in dark mode but the app showed the light theme: the WebView's `prefers-color-scheme` did not follow the phone. The Kotlin plugin now reports the phone's dark mode and the app sets the theme from it. Checked on a cold start in dark mode, and on 8 Dec 2026 by switching the phone between dark and light while the app was open (4 checks: the theme followed both ways without a reload).

### What is not tested yet

- **Walk back: never walked outdoors.** Indoors on one phone the permission prompt, compass and arrival worked; a real walk, and GPS drift near buildings, are untested.
- **Environment detection on a real walk.** On the real phone lying on a desk it correctly said "still". The thresholds (0.9 and 0.45 m/s^2 spread) come from a synthetic walking signal; a real walk is untested.

- **Table link: never run between two phones.** Only the one-phone self test above has been measured. A table and a second phone will give a weaker signal; no table speed or error rate is claimed until it is measured.
- **Share sheet and motor test by hand** have not been exercised on a device. (Vibration, deep links and the battery reading were verified on a realme GT 7T through device logs.)
- **No test with TalkBack turned on.** Controls have labels and roles, but screen-reader use is unverified. The tap pad in particular may need TalkBack's pass-through gesture.
- **No participants yet.** The app contains no results. Numbers will be added here only after the study is run.

## The study

Lab > Blind test runs this protocol and saves every answer on the phone.

1. The participant is blindfolded and wears earphones playing noise, because a vibration motor can be heard.
2. Two codes are tested in alternating order across participants: Sparsh, and a baseline that counts pulses.
3. For each code: 10 training values with feedback, then 12 test values with none.
4. The 10 training values use each digit once as tens and once as ones. Six of the 12 test values were never trained, so a correct answer on them shows the rule was learned, not a list.
5. Tempo is fixed at 150 ms for everyone; personalisation is off during the study.

Export the CSV from Lab > Results, then:

```bash
npm run analyze -- sparsh-trials-2026-12-03.csv
```

Accuracy is reported with Wilson 95% intervals.

**Results: none yet.**

## Limits and honest claims

- Designed for blind screen-reader users. Not yet evaluated with them. Participants in the planned study are sighted students, blindfolded.
- The pattern carries a 12-hour clock: the time 14:35 is felt as 2:35.
- An exact battery reading takes about 5 seconds at the default tempo. Quick mode (tens only) takes about 4.
- The Walk tab asks for location permission. The position is used on the phone only and never sent anywhere.
- On Android the app asks for the `INTERNET` permission because the WebView that hosts the bundled UI needs it. The app makes no network calls and stores everything on the device.
- In a browser, vibration needs a user tap first, so a link shows a "Play it" button instead of buzzing by itself.

## Related work

- Tactons (Brewster and Brown): structured vibrotactile messages.
- Apple Watch Taptic Time and Pixel Watch time-by-vibration: the time tapped out on a watch.
- TactileClock (Android): the time by vibration on a phone.
- Samsung Good Vibes: Morse by vibration for deafblind users.
- VibeComm (Hwang, Cho and Oh, Sensors 2014): on/off vibration from one phone read by another phone's accelerometer on the same surface. Ripple (Roy, Gowda and Roy Choudhury, NSDI 2015): faster vibration links. The table link here follows this line of work and does not claim the channel as new.

What Sparsh adds is a general message language with a compiler that checks its own codebook, a decoder, a tap reply channel, a second phone that reads the same language through a table, device and user adaptation, and a built-in measurement of whether people can read values they were never trained on.

## How it is built

```
src/engine/     pure TypeScript, no DOM, no Android: the language itself
src/platform/   the only code that touches a motor, a sensor, storage or files
src/ui/         React screens. Tabs: Feel, Walk, Learn, Link, More (Compose, Reply, Lab)
android/        Capacitor shell + SparshHapticsPlugin.kt (VibrationEffect.createWaveform) + SparshSensePlugin.kt (accelerometer up to 400 Hz on this phone, compass from the rotation vector, keep-screen-on)
scripts/        analyze.ts, the study analysis
tests/          engine unit tests and browser end-to-end tests
```

Stack: TypeScript, React, Vite, Vitest, Capacitor 8, Kotlin. Font: Atkinson Hyperlegible (SIL Open Font License) via @fontsource. No backend, no database, no paid service.

## Disclosure

- **Dates.** The build window is 1-6 December 2026. Work on this code began on 2nd December 2026, before the window. It was not under version control until the first commit on 5 December 2026, so the git history starts there.
- **AI assistance.** Code, tests and this document were written with an AI coding assistant (Claude Code). The author reviews the code and is responsible for explaining it.
- **Third-party software.** React, Vite, Vitest, Capacitor (core, app, filesystem, share), qrcode, @fontsource/atkinson-hyperlegible (OFL font), playwright-core (tests only). No external API, model or dataset is used.

## Licence

MIT. See `LICENSE`.
