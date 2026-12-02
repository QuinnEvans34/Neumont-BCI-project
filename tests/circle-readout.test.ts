import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import CircleFrequencyReadout from "../apps/web/src/experiments/CircleFrequencyReadout.tsx";
import type { LiveSpectrum } from "../apps/web/src/experiments/circle.ts";

const electrodes = ["Fp1", "Fp2", "C3", "C4", "P3", "O1", "Oz", "O2"];
const freqs = Array.from({ length: 89 }, (_, i) => 1 + i * 0.5);
const withPeak = (hz: number, uv = 8) => freqs.map((f) => (f === hz ? uv : 1));
// Frontal channels peak at 6 Hz; the occipital ones respond at 12 Hz.
const spectrum: LiveSpectrum = {
  freqs_hz: freqs, sample_start: 0, sample_end: 500, window_s: 2, gap: null, method: "",
  channels: electrodes.map((_, i) => ({ valid: true, reason: null, ptp_uv: 40,
    amplitude_uv: i >= 5 ? withPeak(12) : withPeak(6, 3) })),
};
const render = (props: Partial<Parameters<typeof CircleFrequencyReadout>[0]> = {}) =>
  renderToStaticMarkup(createElement(CircleFrequencyReadout, {
    spectrum, live: true, electrodes, flashHz: 12, flashing: true, observedHz: 11.98, refreshHz: 144,
    source: "live", ...props,
  }));

test("defaults to the O/PO average and shows the peak, flash response and measured flash rate", () => {
  const html = render();
  assert.match(html, /Average · O\/PO \(O1, Oz, O2\)/);
  assert.match(html, /12.0 <span>Hz/);
  assert.match(html, /8.0× <span>SNR/);
  assert.match(html, /<strong>12.0 <span>Hz<\/span><\/strong><small>Requested 12.0 Hz/);
  assert.match(html, /display ≈144 Hz/);
  assert.match(html, /Live · Live Cyton EEG/);
  assert.match(html, /<path d="M/);
  assert.match(html, /flash 12.0 Hz/);
});

test("with no O/PO labels it averages all channels", () => {
  const html = render({ electrodes: Array(8).fill("") });
  assert.doesNotMatch(html, /O\/PO/);
  assert.match(html, /<option value="all" selected="">Average · all channels/);
});

test("packet gaps and paused EEG are flagged but the readout keeps its numbers", () => {
  const gappy = render({ spectrum: { ...spectrum, gap: "Cyton packet counter skipped 7 packets" } });
  assert.match(gappy, /Packet gap in this window/);
  assert.match(gappy, /12.0 <span>Hz/);
  const paused = render({ live: false });
  assert.match(paused, /EEG paused: showing the last spectrum. The circle keeps flashing./);
  assert.match(paused, /Paused · Live Cyton EEG/);
  assert.match(paused, /12.0 <span>Hz/);
});

test("not flashing: no flash rate, response labelled as baseline", () => {
  const html = render({ flashing: false, observedHz: null });
  assert.match(html, /Not flashing/);
  assert.match(html, /circle not flashing \(baseline\)/);
});

test("no EEG or no usable channel shows no numbers and never NaN", () => {
  const none = render({ spectrum: null });
  assert.match(none, /Waiting for 2 s of raw EEG/);
  assert.doesNotMatch(none, /NaN|<path d="M/);
  const dead: LiveSpectrum = { ...spectrum, channels: spectrum.channels.map(() =>
    ({ valid: false, reason: "Flat signal", amplitude_uv: null, ptp_uv: null })) };
  const html = render({ spectrum: dead });
  assert.match(html, /No usable signal/);
  assert.doesNotMatch(html, /NaN|Infinity|<path d="M/);
});
