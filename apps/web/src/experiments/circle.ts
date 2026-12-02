// SSVEP Circle: flashing schedule, display-rate estimate and live-spectrum math.
// Pure functions (no DOM) so they can be tested deterministically.

export type CircleSettings = { frequency_hz: number; color: string };

export const FREQ_MIN = 1;
export const FREQ_MAX = 30;
export const FREQ_STEP = 0.5;

/**
 * The square wave is defined by time, not frame count, so it works at any
 * refresh rate (60, 75, 144 Hz, variable): each frame shows the state at the
 * moment it is drawn. Frame rate only limits how finely edges can land.
 */
export function circleLit(tMs: number, startMs: number, hz: number) {
  return Math.floor((2 * hz * (tMs - startMs)) / 1000 + 1e-9) % 2 === 0;
}

/** Written into each research flash event so analysis can rebuild every frame. */
export const CIRCLE_WAVEFORM = {
  shape: "square",
  duty: 0.5,
  lit_when: "floor(2 * hz * (t_ms - start_ms) / 1000) mod 2 == 0",
  sampled_by: "display frame callbacks at whatever rate the display runs",
};

/** Flash rate from rising-edge times (ms); null until two rises are seen. */
export function observedFrequency(rises: number[]) {
  if (rises.length < 2) return null;
  return ((rises.length - 1) * 1000) / (rises[rises.length - 1] - rises[0]);
}

export function median(values: number[]) {
  const v = values.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Display refresh rate from recent frame intervals (ms), or null if unknown. */
export function refreshRate(intervals: number[]) {
  const m = median(intervals);
  return Number.isFinite(m) ? 1000 / m : null;
}

/** Highest flash rate a display can show with at least one frame on and one off per cycle. */
export const maxCleanHz = (refreshHz: number) => refreshHz / 2;

// ---------------------------------------------------------------- live spectrum (from telemetry)
export type SpectrumChannel = {
  valid: boolean;
  reason: string | null;
  amplitude_uv: number[] | null;
  ptp_uv: number | null;
};
export type LiveSpectrum = {
  freqs_hz: number[];
  channels: SpectrumChannel[];
  sample_start: number;
  sample_end: number;
  window_s: number;
  gap: string | null;
  method: string;
};

/** "all", "posterior" (O/PO average) or a channel index as a string. */
export type ChannelChoice = string;

/** Amplitude spectrum for a channel choice; averages take only valid channels. */
export function amplitudeFor(spec: LiveSpectrum, choice: ChannelChoice, posterior: number[]) {
  const pick =
    choice === "all"
      ? spec.channels.map((_, i) => i)
      : choice === "posterior"
        ? posterior
        : [Number(choice)];
  const rows = pick
    .map((i) => spec.channels[i])
    .filter((c): c is SpectrumChannel & { amplitude_uv: number[] } => Boolean(c?.valid && c.amplitude_uv));
  if (!rows.length) return null;
  return spec.freqs_hz.map((_, k) => rows.reduce((a, r) => a + r.amplitude_uv[k], 0) / rows.length);
}

/** Element-wise mean of equally long spectra (for time averaging). */
export function meanSpectra(list: number[][]) {
  if (!list.length) return null;
  const n = list[0].length;
  if (list.some((s) => s.length !== n)) return list[list.length - 1];
  return list[0].map((_, k) => list.reduce((a, s) => a + s[k], 0) / list.length);
}

export const PEAK_RANGE_HZ: [number, number] = [3, 45];

/** Strongest bin in a range (default 3–45 Hz, skipping slow drift). */
export function peak(freqs: number[], amp: number[], [lo, hi] = PEAK_RANGE_HZ) {
  let best = -1;
  freqs.forEach((f, i) => {
    if (f >= lo && f <= hi && (best < 0 || amp[i] > amp[best])) best = i;
  });
  return best < 0 ? null : { hz: freqs[best], uv: amp[best] };
}

/**
 * Response at a frequency: amplitude in its bin and SNR against neighbouring
 * bins 1–3 Hz away (the bins right beside it are skipped: Hann leakage).
 */
export function responseAt(freqs: number[], amp: number[], hz: number) {
  if (!freqs.length || !Number.isFinite(hz)) return null;
  let i = 0;
  freqs.forEach((f, k) => {
    if (Math.abs(f - hz) < Math.abs(freqs[i] - hz)) i = k;
  });
  if (Math.abs(freqs[i] - hz) > 0.5) return null;
  const nb = freqs
    .map((f, k) => (Math.abs(f - freqs[i]) >= 1 && Math.abs(f - freqs[i]) <= 3 ? amp[k] : NaN))
    .filter(Number.isFinite);
  const noise = nb.length ? nb.reduce((a, b) => a + b, 0) / nb.length : NaN;
  return { hz: freqs[i], uv: amp[i], snr: noise > 0 ? amp[i] / noise : null };
}
