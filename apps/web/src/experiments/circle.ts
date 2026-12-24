// SSVEP Circle: flashing schedule, display-rate estimate and live-spectrum math.
// Pure functions (no DOM) so they can be tested deterministically.

export type AutoSessionSettings = {
  enabled: boolean; off_s: number; start_on_s: number; added_on_s: number; cycles: number;
};
export type ColorCycleSettings = { enabled: boolean; from: string; to: string; sweep_s: number };
export type CircleSettings = {
  frequency_hz: number; color: string; auto: AutoSessionSettings; color_cycle: ColorCycleSettings;
};
export type CirclePhase = { phase: "on" | "off" | "complete"; cycle: number; remaining_s: number | null };

export function defaultCircleSettings(second = false): CircleSettings {
  const color = second ? "#ffb49d" : "#9db4ff";
  return { frequency_hz: second ? 15 : 10, color,
    auto: { enabled: false, off_s: 10, start_on_s: 5, added_on_s: 5, cycles: 10 },
    color_cycle: { enabled: false, from: color, to: second ? "#ff66a8" : "#8ff1d0", sweep_s: 5 } };
}

/** Validate persisted settings, including migration from the original single-circle format. */
export function normalizeCircleSettings(raw: unknown, second = false): CircleSettings {
  const d = defaultCircleSettings(second);
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<CircleSettings>;
  const num = (v: unknown, fallback: number, min: number, max: number, step: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= min && v <= max
      ? Number((Math.round(v / step) * step).toFixed(3)) : fallback;
  const color = (v: unknown, fallback: string) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : fallback;
  return {
    frequency_hz: num(r.frequency_hz, d.frequency_hz, 1, 30, 0.5), color: color(r.color, d.color),
    auto: { enabled: r.auto?.enabled === true,
      off_s: num(r.auto?.off_s, d.auto.off_s, 0, 3600, 0.1),
      start_on_s: num(r.auto?.start_on_s, d.auto.start_on_s, 0.1, 3600, 0.1),
      added_on_s: num(r.auto?.added_on_s, d.auto.added_on_s, 0, 3600, 0.1),
      cycles: num(r.auto?.cycles, d.auto.cycles, 1, 1000, 1) },
    color_cycle: { enabled: r.color_cycle?.enabled === true,
      from: color(r.color_cycle?.from, d.color_cycle.from), to: color(r.color_cycle?.to, d.color_cycle.to),
      sweep_s: num(r.color_cycle?.sweep_s, d.color_cycle.sweep_s, 0.1, 3600, 0.1) },
  };
}

/** Absolute elapsed time avoids accumulated timer drift, including skipped/hidden frames.
 * A cycle includes its final off interval. Search cumulative arithmetic-series durations.
 */
export function circlePhase(elapsed_s: number, config: AutoSessionSettings): CirclePhase {
  if (!config.enabled) return { phase: "on", cycle: 1, remaining_s: null };
  const elapsed = Math.max(0, elapsed_s);
  const end = (n: number) => n * (config.start_on_s + config.off_s) + config.added_on_s * n * (n - 1) / 2;
  if (elapsed >= end(config.cycles)) return { phase: "complete", cycle: config.cycles, remaining_s: 0 };
  let lo = 0, hi = config.cycles;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (end(mid) <= elapsed) lo = mid; else hi = mid;
  }
  const onEnd = end(lo) + config.start_on_s + lo * config.added_on_s;
  return elapsed < onEnd
    ? { phase: "on", cycle: lo + 1, remaining_s: onEnd - elapsed }
    : { phase: "off", cycle: lo + 1, remaining_s: end(lo + 1) - elapsed };
}

/** Linear sRGB interpolation, from → to → from. sweep_s is one direction. */
export function circleColor(elapsed_s: number, settings: CircleSettings) {
  const c = settings.color_cycle;
  if (!c.enabled) return settings.color;
  const phase = ((Math.max(0, elapsed_s) / c.sweep_s) % 2);
  const mix = phase <= 1 ? phase : 2 - phase;
  const rgb = [1, 3, 5].map((i) => {
    const a = parseInt(c.from.slice(i, i + 2), 16), b = parseInt(c.to.slice(i, i + 2), 16);
    return Math.round(a + (b - a) * mix).toString(16).padStart(2, "0");
  });
  return `#${rgb.join("")}`;
}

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
