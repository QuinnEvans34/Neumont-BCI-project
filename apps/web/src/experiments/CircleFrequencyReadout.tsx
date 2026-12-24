import { useRef, useState } from "react";
import { isPosterior } from "./types";
import {
  amplitudeFor,
  meanSpectra,
  peak,
  responseAt,
  PEAK_RANGE_HZ,
  type LiveSpectrum,
} from "./circle";

type Props = {
  /** Latest spectrum from telemetry (kept after EEG pauses so the last view stays visible). */
  spectrum: LiveSpectrum | null;
  /** Spectrum is from fresh EEG right now. */
  live: boolean;
  electrodes: string[];
  flashHz: number;
  flashing: boolean;
  observedHz: number | null;
  refreshHz: number | null;
  source?: string;
  label?: string;
};

const AVERAGING = [
  { s: 0, label: "Off (2 s window)" },
  { s: 4, label: "Last 4 s" },
  { s: 10, label: "Last 10 s" },
];
const fmt = (v: number | null | undefined, d = 1) =>
  v == null || !Number.isFinite(v) ? "—" : v.toFixed(d);

/** Keeps recent spectra (deduplicated by sample_end) for time averaging. */
function useHistory(spectrum: LiveSpectrum | null) {
  const list = useRef<LiveSpectrum[]>([]);
  if (spectrum) {
    const last = list.current[list.current.length - 1];
    if (last && (spectrum.sample_end < last.sample_end || spectrum.freqs_hz.length !== last.freqs_hz.length))
      list.current = []; // new session or reconnect
    if (!last || spectrum.sample_end !== last.sample_end) list.current.push(spectrum);
    if (list.current.length > 80) list.current.splice(0, list.current.length - 80);
  }
  return list.current;
}

export default function CircleFrequencyReadout({
  spectrum, live, electrodes, flashHz, flashing, observedHz, refreshHz, source, label,
}: Props) {
  const posterior = electrodes.map((e, i) => (isPosterior(e) ? i : -1)).filter((i) => i >= 0);
  const [picked, setPicked] = useState<string | null>(null);
  const [avgS, setAvgS] = useState(4);
  const choice = picked ?? (posterior.length ? "posterior" : "all");
  const history = useHistory(spectrum);

  let amp: number[] | null = null;
  let averaged = 0;
  if (spectrum) {
    const rate = (spectrum.sample_end - spectrum.sample_start) / spectrum.window_s;
    const since = spectrum.sample_end - avgS * rate;
    const recent = history.filter((s) => s.sample_end > since);
    const rows = (recent.length ? recent : [spectrum])
      .map((s) => amplitudeFor(s, choice, posterior))
      .filter((a): a is number[] => a !== null);
    amp = meanSpectra(rows);
    averaged = rows.length;
  }
  const freqs = spectrum?.freqs_hz ?? [];
  const top = amp ? peak(freqs, amp) : null;
  const atFlash = amp ? responseAt(freqs, amp, flashHz) : null;
  const harmonic = amp && flashHz * 2 <= freqs[freqs.length - 1] ? responseAt(freqs, amp, flashHz * 2) : null;

  const sourceLabel = source === "replay" ? "Recorded EEG replay" : source === "simulated_eeg"
    ? "Simulated EEG" : source === "live" ? "Live Cyton EEG" : "EEG";
  const pickedChannels = choice === "all" ? spectrum?.channels.map((_, i) => i) ?? []
    : choice === "posterior" ? posterior : [Number(choice)];
  const artifacts = pickedChannels.filter((i) => spectrum?.channels[i]?.valid && spectrum.channels[i].reason);
  const invalid = pickedChannels.filter((i) => spectrum && !spectrum.channels[i]?.valid);
  const warnings = [
    !live && spectrum ? "EEG paused: showing the last spectrum. The circle keeps flashing." : null,
    live && spectrum?.gap ? `Packet gap in this window (${spectrum.gap}): peaks may be smeared. Still updating.` : null,
    artifacts.length ? `Large artifact on ${artifacts.map((i) => `CH${i + 1}`).join(", ")}.` : null,
    invalid.length && amp ? `Not used: ${invalid.map((i) => `CH${i + 1} (${spectrum!.channels[i]?.reason ?? "no data"})`).join(", ")}.` : null,
  ].filter(Boolean) as string[];
  const status = !spectrum ? "Waiting for 2 s of raw EEG. Connect Live Cyton, a recording or Simulated EEG."
    : !amp ? "No usable signal on the selected channel(s)."
    : `${live ? "Live" : "Paused"} · ${sourceLabel} · updates 4× per second`;

  return <section className="circle-comparison" aria-label={label ?? "Live brain frequency"}>
    <div className="circle-comparison-heading">
      <div><h2>{label ?? "Brain frequency"}</h2><p role="status">{status}</p></div>
      <div className="circle-readout-controls">
        <label>EEG channel
          <select value={choice} onChange={(e) => setPicked(e.target.value)}>
            {posterior.length > 0 && <option value="posterior">Average · O/PO ({posterior.map((i) => electrodes[i]).join(", ")})</option>}
            <option value="all">Average · all channels</option>
            {electrodes.map((name, i) => <option value={String(i)} key={i}>CH{i + 1} · {name || "Unmapped"}</option>)}
          </select>
        </label>
        <label>Averaging
          <select value={avgS} onChange={(e) => setAvgS(Number(e.target.value))}>
            {AVERAGING.map((a) => <option key={a.s} value={a.s}>{a.label}</option>)}
          </select>
        </label>
      </div>
    </div>

    <div className={`circle-frequency-values ${live ? "" : "paused"}`}>
      <div className="circle-brain-value"><small>STRONGEST PEAK · {PEAK_RANGE_HZ[0]}–{PEAK_RANGE_HZ[1]} HZ</small>
        <strong>{fmt(top?.hz)} <span>Hz</span></strong>
        <small>{top ? `${fmt(top.uv, 2)} µV` : "Needs usable EEG"}</small></div>
      <div className="circle-flash-response"><small>AT FLASH FREQUENCY · {fmt(flashHz)} HZ</small>
        <strong>{atFlash?.snr != null ? `${fmt(atFlash.snr)}×` : "—"} <span>SNR</span></strong>
        <small>{atFlash ? `${fmt(atFlash.uv, 2)} µV vs. bins 1–3 Hz away` : "Needs usable EEG"}
          {harmonic?.snr != null ? ` · 2× (${fmt(harmonic.hz)} Hz): ${fmt(harmonic.snr)}×` : ""}
          {!flashing && atFlash ? " · circle not flashing (baseline)" : ""}</small></div>
      <div><small>CIRCLE · MEASURED FLASH RATE</small>
        <strong>{flashing ? fmt(observedHz) : "—"} <span>Hz</span></strong>
        <small>{flashing ? `Requested ${fmt(flashHz)} Hz` : "Not flashing"} · display {refreshHz ? `≈${Math.round(refreshHz)} Hz` : "measuring…"}</small></div>
    </div>

    <SpectrumChart freqs={freqs} amp={amp} flashHz={flashHz} flashing={flashing} peakHz={top?.hz ?? null} live={live} />
    {warnings.map((w) => <p key={w} className="notice circle-warning">{w}</p>)}
    <p className="meter-note">Amplitude spectrum of the last 2 s of full-rate EEG (linear detrend, Hann window, 0.5 Hz bins),
      {averaged > 1 ? ` averaged over ${averaged} updates,` : ""} unfiltered. An SSVEP shows up as a peak at the flash
      frequency (and often its 2× harmonic): SNR well above 1 while flashing, near 1 when not. Packet loss and artifacts are
      flagged but never stop the display. A matching frequency alone does not prove an SSVEP response.</p>
  </section>;
}

function SpectrumChart({ freqs, amp, flashHz, flashing, peakHz, live }: {
  freqs: number[]; amp: number[] | null; flashHz: number; flashing: boolean; peakHz: number | null; live: boolean;
}) {
  const W = 1000, H = 220, lo = 1, hi = 45;
  const x = (f: number) => ((f - lo) / (hi - lo)) * W;
  // Scale to the largest bin from 3 Hz up (and the flash bin), so slow drift cannot flatten the view.
  const scaleBins = amp ? amp.filter((_, i) => freqs[i] >= PEAK_RANGE_HZ[0] || Math.abs(freqs[i] - flashHz) < 0.3) : [];
  const yMax = Math.max(0.5, ...scaleBins) * 1.15;
  const y = (v: number) => H - Math.min(1, v / yMax) * (H - 8);
  const d = amp ? amp.map((v, i) => `${i ? "L" : "M"}${x(freqs[i]).toFixed(1)},${y(v).toFixed(1)}`).join("") : "";
  return <svg viewBox={`0 0 ${W} ${H + 22}`} className={`circle-spectrum ${live ? "" : "paused"}`} role="img"
    aria-label={`EEG amplitude spectrum 1–45 Hz${amp ? `, peak ${peakHz} Hz` : ", no data"}; flash frequency ${flashHz} Hz`}>
    {[10, 20, 30, 40].map((f) => <g key={f}>
      <line x1={x(f)} x2={x(f)} y1={0} y2={H} stroke="#1d3238" />
      <text x={x(f)} y={H + 16} textAnchor="middle">{f} Hz</text></g>)}
    <line x1={0} x2={W} y1={H} y2={H} stroke="#29434a" />
    <line x1={x(flashHz)} x2={x(flashHz)} y1={0} y2={H} className={`flash-marker ${flashing ? "on" : ""}`} />
    {flashHz * 2 <= hi && <line x1={x(flashHz * 2)} x2={x(flashHz * 2)} y1={0} y2={H} className="flash-marker harmonic" />}
    <text x={Math.min(W - 4, x(flashHz) + 6)} y={14} className="flash-label">flash {flashHz.toFixed(1)} Hz</text>
    {d && <path d={d} fill="none" stroke="#8ff1d0" strokeWidth="2" vectorEffect="non-scaling-stroke" />}
    {amp && peakHz !== null && <circle cx={x(peakHz)} cy={y(amp[freqs.indexOf(peakHz)])} r="5" fill="#8ff1d0" />}
    <text x={4} y={14} className="scale-label">{yMax.toFixed(1)} µV</text>
  </svg>;
}
