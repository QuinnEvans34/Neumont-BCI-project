import test from "node:test";
import assert from "node:assert/strict";
import {
  amplitudeFor, circleLit, maxCleanHz, meanSpectra, observedFrequency, peak, refreshRate, responseAt,
  FREQ_MAX, FREQ_MIN, FREQ_STEP, type LiveSpectrum,
} from "../apps/web/src/experiments/circle.ts";

/** Draw the circle at a display's frame times for two seconds; count onsets and lit frames. */
function render(hz: number, refresh: number, seconds = 2, jitterMs = 0) {
  const start = 1_000_000.25;
  const frames = Math.round(refresh * seconds);
  let rises = 0, lit = 0, prev = false;
  for (let i = 0; i < frames; i++) {
    const t = start + (i * 1000) / refresh + (i % 2 ? jitterMs : -jitterMs);
    const on = circleLit(t, start, hz);
    if (on && !prev) rises++;
    if (on) lit++;
    prev = on;
  }
  return { rises, duty: lit / frames };
}

test("flashing follows the clock, so any refresh rate shows the requested cycles", () => {
  for (const refresh of [30, 50, 59.94, 60, 75, 90, 100, 120, 144, 165, 240]) {
    for (let hz = FREQ_MIN; hz <= Math.min(FREQ_MAX, maxCleanHz(refresh)); hz += FREQ_STEP) {
      const { rises, duty } = render(hz, refresh);
      // Two seconds hold 2·hz cycles; sampling can move the very last onset by one frame.
      assert.ok(Math.abs(rises - 2 * hz) <= 1, `${hz} Hz at ${refresh} Hz refresh: ${rises} onsets`);
      assert.ok(Math.abs(duty - 0.5) <= hz / refresh + 0.02, `${hz} Hz at ${refresh} Hz duty ${duty}`);
    }
  }
});

test("frame jitter and variable refresh do not change the flash rate", () => {
  for (const refresh of [60, 144]) {
    const { rises } = render(10, refresh, 2, 2);
    assert.ok(Math.abs(rises - 20) <= 1, `${refresh}: ${rises}`);
  }
});

test("starts lit at its own start time", () => {
  assert.equal(circleLit(500, 500, 10), true);
  assert.equal(circleLit(549, 500, 10), true);
  assert.equal(circleLit(550, 500, 10), false);
  assert.equal(circleLit(600, 500, 10), true);
});

test("display rate is the median frame interval, robust to occasional slow frames", () => {
  assert.equal(refreshRate([]), null);
  const i144 = Array(100).fill(1000 / 144);
  i144[10] = 50;
  assert.ok(Math.abs(refreshRate(i144)! - 144) < 1e-6);
  assert.equal(maxCleanHz(60), 30);
});

test("observed rate uses actual callback timestamps and needs two onsets", () => {
  assert.equal(observedFrequency([]), null);
  assert.equal(observedFrequency([100]), null);
  assert.equal(observedFrequency([100, 200, 300, 400]), 10);
  assert.equal(observedFrequency([0, 100, 220]), 1000 / 110);
});

const freqs = Array.from({ length: 89 }, (_, i) => 1 + i * 0.5);
const flat = (v = 1) => freqs.map(() => v);
const bump = (hz: number, uv: number, base = 1) => freqs.map((f) => (f === hz ? uv : base));
const spec = (channels: (number[] | null)[]): LiveSpectrum => ({
  freqs_hz: freqs, sample_start: 0, sample_end: 500, window_s: 2, gap: null, method: "",
  channels: channels.map((a) => ({ valid: a !== null, reason: a ? null : "Flat signal", amplitude_uv: a, ptp_uv: 1 })),
});

test("peak skips slow drift and reports the strongest bin from 3 Hz", () => {
  const a = bump(12, 5);
  a[0] = 50; // 1 Hz drift
  assert.deepEqual(peak(freqs, a), { hz: 12, uv: 5 });
  assert.equal(peak([], []), null);
});

test("response at the flash frequency is SNR against bins 1–3 Hz away", () => {
  const a = bump(15, 6, 2);
  a[freqs.indexOf(15.5)] = 4; // leakage beside the peak is ignored
  const r = responseAt(freqs, a, 15)!;
  assert.equal(r.hz, 15);
  assert.equal(r.uv, 6);
  assert.equal(r.snr, 3);
  assert.equal(responseAt(freqs, flat(), 10)!.snr, 1);
  assert.equal(responseAt(freqs, flat(), 99), null);
});

test("channel averages use only valid channels; a single invalid channel gives nothing", () => {
  const s = spec([flat(2), null, flat(4), flat(6)]);
  assert.equal(amplitudeFor(s, "all", [])![0], 4);
  assert.equal(amplitudeFor(s, "posterior", [2, 3])![0], 5);
  assert.equal(amplitudeFor(s, "1", []), null);
  assert.equal(amplitudeFor(s, "posterior", [1]), null);
  assert.deepEqual(meanSpectra([[1, 2], [3, 4]]), [2, 3]);
  assert.equal(meanSpectra([]), null);
});
