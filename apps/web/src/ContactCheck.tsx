import { useChannels } from "./Settings";
import { useState } from "react";
import SignalPanel, { SignalMetrics, type Recording, type Telemetry } from "./SignalPanel";
import { contactQuality, DEFAULT_HUM_ADVISORY_UV } from "./contactQuality";

const number = (v: number | null | undefined) => v != null && Number.isFinite(v) ? v.toFixed(1) : "—";

export default function ContactCheck({ t, preview, disabled, onSelect }: {
  t: Telemetry | null;
  preview: Recording | null;
  disabled: boolean;
  onSelect: (channels: number[]) => void;
}) {
  const electrodes = useChannels();
  const [humLimit, setHumLimit] = useState(DEFAULT_HUM_ADVISORY_UV);
  const selected = t?.scoring_channels ?? (t?.source === "live" || !t ? [] : electrodes.map((_, i) => i + 1));
  const current = !!t?.receiving_samples && t.packet_age_ms != null && t.packet_age_ms <= 2000;
  const gate = t?.gate_max_ptp_uv ?? 150;
  return <section className="panel contact-check" aria-labelledby="contact-heading">
    <div className="contact-heading">
      <h2 id="contact-heading">Calibrate electrodes
        <button className="info-button" aria-label="How to calibrate electrodes" popoverTarget="electrode-help">i</button>
      </h2>
      <SignalMetrics t={t} />
    </div>
    <div popover="auto" id="electrode-help">
      <button className="info-button" aria-label="Close help" popoverTarget="electrode-help">&times;</button>
      <h2>Calibrate electrodes</h2>
      <p>Check the wire colors and positions against your headset. The labels assume standard eight-channel Ultracortex Mark IV wiring unless a custom position is set.</p>
      <p>Select the back and side sensors to use for the baseline and calm score. Gray cards are excluded. Keep at least one selected. Changes save immediately and clear the baseline. All eight channels are still recorded.</p>
      <p>Watch for a steady reading while sitting still. Contact is not independently verified.</p>
      <p>Orange indicates high filtered amplitude or mains hum. Open the graphs to inspect the last few seconds of EEG. Adjust one contact at a time before starting the baseline.</p>
    </div>
    <div className="contact-grid">
      {electrodes.map(({ name, location, color }, i) => {
        const ch = i + 1;
        const c = t?.channels.find(c => c.channel === ch);
        const status = contactQuality(c, current, gate, humLimit, t?.signal_chain?.problem);
        const enabled = selected.includes(ch);
        const last = enabled && selected.length === 1;
        return <button key={ch} className={`contact-card tone-${status.tone}`} aria-pressed={enabled}
          disabled={disabled || t?.calibrating || last}
          title={last ? "Select another channel before removing the last one." : status.hint}
          onClick={() => onSelect(enabled ? selected.filter(n => n !== ch) : [...selected, ch].sort((a,b) => a-b))}>
          <span className="contact-card-title">
            <span>{name}{name !== "CH" + ch && <small>CH{ch}</small>}</span>
            <span className="wire" role="img" aria-label={color + " wire"} title={color + " wire"} style={{background: color}} />
            <span className="contact-dot" aria-hidden="true" />
          </span>
          <span className="contact-position">{location}</span>
          <strong className="contact-status">{status.label}</strong>
          <span className="contact-values">
            <span>Filtered p-p <b>{current ? number(c?.ptp_uv) : "—"} &micro;V</b></span>
            <span>60 Hz hum <b>{current ? number(c?.hum_rms_uv) : "—"} &micro;V RMS</b></span>
          </span>
          <span className="contact-role">{enabled ? <>
            <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
              <path d="m2 8 4 4 8-9" fill="none" stroke="currentColor" strokeWidth="2" />
            </svg> Included
          </> : "Excluded"}</span>
        </button>;
      })}
    </div>
    <div className="contact-footer">
      <span>{!t?.session_id ? "Connect an input to select channels" :
        !selected.length ? "Select at least one channel for the baseline" :
        `${selected.length} of 8 selected · ${t.calibrating ? "Locked during collection" : "Changes clear the baseline"}`}</span>
      {t?.source === "replay" && <span>Recorded EEG</span>}
      {t?.source === "simulated_eeg" && <span>Simulated EEG</span>}
    </div>
    <details className="contact-help">
      <summary>Signal graphs</summary>
      <SignalPanel telemetry={t} preview={preview} />
    </details>
    <details className="contact-help">
      <summary>What the checks mean & how to troubleshoot</summary>
      <p><b>Filtering and contact checks serve different purposes.</b> The score uses a 60 Hz notch and 1–40 Hz band-pass. Hum is measured on the raw signal, before those filters, so interference remains visible here.</p>
      <label>Hum advisory level (µV RMS)
        <select value={humLimit} onChange={e => setHumLimit(Number(e.target.value))}>
          {[5, 10, 20, 50].map(v => <option key={v} value={v}>{v} µV RMS</option>)}
        </select>
      </label>
      <p>The {humLimit} µV hum advisory is a provisional display threshold, not a validated contact test. It does not change the score or reject data. The filtered amplitude limit is {gate} µV peak-to-peak; adjust it separately below.</p>
      <ol>
        <li>For a single noisy channel, check its lead, move hair out of the contact area, and gently reseat the electrode.</li>
        <li>If many channels are noisy together, check reference/bias and shared connections before adjusting every electrode.</li>
        <li>Flat or saturated signals need attention even if the hum reading is small.</li>
        <li>For a Cyton impedance estimate, stop recording, disconnect and select your dongle on Connect. Open Impedance testing above before reconnecting.</li>
      </ol>
    </details>
  </section>;
}
