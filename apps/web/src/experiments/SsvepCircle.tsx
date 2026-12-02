import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Telemetry } from "../SignalPanel";
import { ElectrodeMap, ExperimentHeader, SourceBanner, useEscape, useSetupMemory } from "./Shared";
import { setSimulatedGaze } from "./session";
import {
  CIRCLE_WAVEFORM, FREQ_MAX, FREQ_MIN, FREQ_STEP, circleLit, maxCleanHz, observedFrequency, refreshRate,
  type CircleSettings, type LiveSpectrum,
} from "./circle";
import { browserNow, research, uuid } from "../research/logger";
import "./circle.css";
import CircleFrequencyReadout from "./CircleFrequencyReadout";

type Props = { telemetry: Telemetry | null; fresh: boolean; connected: boolean; onExit: () => void };

/** One stretch of flashing at fixed settings; any change starts the next one. */
type Stretch = {
  id: string; hz: number; color: string; start: number; last: number;
  frames: number; rises: number[]; lit: boolean;
};

const SETTINGS_KEY = "bci-experiments:circle:v2";
const GAME = "ssvep_circle";
const RADIUS = 0.19; // fraction of the canvas's short side
const BACKGROUND = "#070f12";

function loadSettings(): CircleSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null");
    const hz = Number(raw?.frequency_hz);
    if (Number.isFinite(hz) && hz >= FREQ_MIN && hz <= FREQ_MAX && /^#[0-9a-f]{6}$/i.test(raw?.color))
      return { frequency_hz: hz, color: raw.color };
  } catch { /* storage unavailable */ }
  return { frequency_hz: 10, color: "#9db4ff" };
}

/** True while this tab owns an active site-wide research recording. */
function useResearchOwned() {
  return useSyncExternalStore((fn) => research.subscribe(fn), () => research.active, () => false);
}

export default function SsvepCircle({ telemetry, fresh, connected, onExit }: Props) {
  const [memory, setMemory] = useSetupMemory();
  const [settings, setSettings] = useState<CircleSettings>(loadSettings);
  const [acknowledged, setAcknowledged] = useState(false);
  const [flashing, setFlashing] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [observed, setObserved] = useState<number | null>(null);
  const [refreshHz, setRefreshHz] = useState<number | null>(null);
  const [simulate, setSimulate] = useState(true);
  const [spectrum, setSpectrum] = useState<LiveSpectrum | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const desired = useRef(settings);
  desired.current = settings;
  const flashingRef = useRef(false);
  flashingRef.current = flashing;
  const stretch = useRef<Stretch | null>(null);
  const flashStarted = useRef(0);
  const refreshNow = useRef<number | null>(null);
  const owned = useResearchOwned();

  // Keep the last spectrum: a stall or packet loss never blanks or stops anything.
  const liveSpectrum = (fresh ? (telemetry?.spectrum as LiveSpectrum | null | undefined) : null) ?? null;
  useEffect(() => { if (liveSpectrum) setSpectrum(liveSpectrum); }, [liveSpectrum]);
  // Only a different acquisition session clears it (a stall makes telemetry null, which must not).
  const lastSession = useRef<string | null>(null);
  useEffect(() => {
    const id = telemetry?.session_id;
    if (!id) return;
    if (lastSession.current && id !== lastSession.current) setSpectrum(null);
    lastSession.current = id;
  }, [telemetry?.session_id]);
  const eegLive = Boolean(liveSpectrum && connected && telemetry?.receiving_samples);

  useEffect(() => {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* ignore */ }
  }, [settings]);

  // ------------------------------------------------------------ research log (site-wide recording)
  function logStart(s: Stretch, at: number, partial: boolean) {
    const c = canvas.current;
    research.event("circle_flash_started", {
      game: GAME, t: at, payload: {
        flash_id: s.id, hz: s.hz, color: s.color, start_ms: s.start, waveform: CIRCLE_WAVEFORM,
        display_refresh_hz: refreshNow.current, partial_start: partial,
        geometry: c ? { width_px: c.width, height_px: c.height, device_pixel_ratio: window.devicePixelRatio,
          radius_px: Math.min(c.width, c.height) * RADIUS, background: BACKGROUND } : null,
        note: "Software frame timing; optical onset not verified.",
      },
    });
  }
  function endStretch(reason: string, at = browserNow()) {
    const s = stretch.current;
    if (!s) return;
    stretch.current = null;
    const ms = Math.max(0, at - s.start);
    research.event("circle_flash_ended", {
      game: GAME, t: at, reason, payload: {
        flash_id: s.id, hz: s.hz, color: s.color, duration_ms: Math.round(ms * 1000) / 1000,
        cycles: Math.round((ms / 1000) * s.hz * 1000) / 1000, frames: s.frames,
        observed_hz: observedFrequency(s.rises),
      },
    });
  }
  // A recording started mid-flash learns about the stretch already under way.
  useEffect(() => research.onBegin(() => {
    if (stretch.current) logStart(stretch.current, browserNow(), true);
  }), []);

  // ------------------------------------------------------------ one frame loop for the page's lifetime
  useEffect(() => {
    const c = canvas.current!;
    let raf = 0, prev: number | null = null, uiAt = 0, drawn = "";
    const intervals: number[] = [];
    const fit = () => {
      const box = c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.round(box.width * dpr);
      c.height = Math.round(box.height * dpr);
      drawn = "";
    };
    const draw = (lit: boolean, color: string) => {
      const key = `${lit}${color}${c.width}x${c.height}`;
      if (key === drawn) return;
      drawn = key;
      const ctx = c.getContext("2d");
      if (!ctx) return;
      ctx.fillStyle = BACKGROUND;
      ctx.fillRect(0, 0, c.width, c.height);
      if (lit) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(c.width / 2, c.height / 2, Math.min(c.width, c.height) * RADIUS, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      // Display rate, measured continuously from frame callbacks (whatever it is).
      if (prev !== null && now - prev < 1000) {
        intervals.push(now - prev);
        if (intervals.length > 120) intervals.shift();
      }
      prev = now;
      const at = performance.timeOrigin + now;
      const want = desired.current;
      if (flashingRef.current) {
        let s = stretch.current;
        if (s && (s.hz !== want.frequency_hz || s.color !== want.color)) {
          endStretch("settings_changed", at);
          s = null;
        }
        if (!s) {
          s = stretch.current = { id: uuid(), hz: want.frequency_hz, color: want.color, start: at, last: at,
            frames: 0, rises: [], lit: false };
          logStart(s, at, false);
        }
        const lit = circleLit(at, s.start, s.hz);
        draw(lit, s.color);
        if (lit && !s.lit) {
          s.rises.push(at);
          // Keep ~3 s of edges: the measured rate follows the display live.
          while (s.rises.length > 2 && s.rises[0] < at - 3000) s.rises.shift();
        }
        s.lit = lit;
        s.last = at;
        s.frames++;
      } else {
        draw(true, want.color); // steady preview, never flashing
      }
      if (now - uiAt > 250) {
        uiAt = now;
        refreshNow.current = refreshRate(intervals);
        setRefreshHz(refreshNow.current);
        if (flashingRef.current && stretch.current) {
          setObserved(observedFrequency(stretch.current.rises));
          setElapsed((at - flashStarted.current) / 1000);
        }
      }
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(c);
    raf = requestAnimationFrame(loop);
    // Hidden tabs draw nothing: close the stretch so the log matches the screen.
    // Flashing resumes with a new stretch on the next visible frame.
    const visibility = () => { if (document.hidden) { endStretch("tab_hidden"); prev = null; } };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      document.removeEventListener("visibilitychange", visibility);
      endStretch("left_page");
    };
  }, []);

  function start() {
    if (!acknowledged || flashing) return;
    flashStarted.current = browserNow();
    flashingRef.current = true;
    setElapsed(0);
    setObserved(null);
    setFlashing(true);
  }
  function stop(reason = "stopped") {
    flashingRef.current = false; // before the next frame, so no new stretch opens
    endStretch(reason);
    setFlashing(false);
    setObserved(null);
  }
  useEscape(flashing, () => stop("escape"));

  // Simulated EEG only: generate a response at the flash frequency so the pipeline can be seen working.
  const simulated = telemetry?.source === "simulated_eeg";
  const gazeSet = useRef(false);
  useEffect(() => {
    if (!simulated && !gazeSet.current) return;
    const hz = simulated && simulate && flashing ? settings.frequency_hz : null;
    gazeSet.current = hz !== null;
    void setSimulatedGaze(hz);
  }, [simulated, simulate, flashing, settings.frequency_hz]);
  useEffect(() => () => { if (gazeSet.current) void setSimulatedGaze(null); }, []);

  const tooFast = refreshHz !== null && settings.frequency_hz > maxCleanHz(refreshHz);
  const rec = telemetry?.research;
  const recording = rec?.state === "recording";
  const electrodes = memory.electrodes;

  return (
    <div className="experiment circle-experiment">
      <ExperimentHeader title="SSVEP Circle" lead="One flashing circle. Watch the brain's frequency respond, live."
        onExit={onExit} />
      <SourceBanner telemetry={telemetry} />
      <section className="circle-stage" aria-label="Single circle stimulus">
        <div className="stage-meta">
          <span>{flashing ? `● FLASHING · ${settings.frequency_hz.toFixed(1)} Hz` : "STEADY PREVIEW · NOT FLASHING"}
            {flashing && recording && owned ? " · LOGGED TO RECORDING" : ""}</span>
          <span>{flashing ? formatElapsed(elapsed) : "—"}</span>
        </div>
        <canvas ref={canvas} className="circle-canvas" aria-label="One circle that flashes on and off while running" />
        <div className="circle-controls">
          <label className="circle-frequency">Flash frequency <strong>{settings.frequency_hz.toFixed(1)} Hz</strong>
            <input aria-label="Circle flash frequency" type="range" min={FREQ_MIN} max={FREQ_MAX} step={FREQ_STEP}
              value={settings.frequency_hz}
              onChange={(e) => setSettings((s) => ({ ...s, frequency_hz: Number(e.target.value) }))} />
            <span className="circle-range-labels"><span>{FREQ_MIN} Hz</span><span>{FREQ_MAX} Hz</span></span>
          </label>
          <label className="circle-color">Circle color
            <input type="color" aria-label="Circle color" value={settings.color}
              onChange={(e) => setSettings((s) => ({ ...s, color: e.target.value }))} />
            <code>{settings.color.toUpperCase()}</code>
          </label>
          <div className="circle-timing"><small>DISPLAY</small>
            <strong>{refreshHz ? `≈${Math.round(refreshHz)} Hz` : "…"}</strong>
            <small>{tooFast ? `Too fast to show cleanly; max ≈${Math.floor(maxCleanHz(refreshHz!))} Hz`
              : "Any refresh rate works"}</small></div>
          {flashing
            ? <button className="circle-stop" onClick={() => stop()}>Stop · Esc</button>
            : <button className="circle-start" disabled={!acknowledged} onClick={start}
                title={acknowledged ? undefined : "Acknowledge the flashing notice below first"}>Start flashing</button>}
        </div>
        <CircleFrequencyReadout spectrum={spectrum} live={eegLive} electrodes={electrodes}
          flashHz={settings.frequency_hz} flashing={flashing} observedHz={observed} refreshHz={refreshHz}
          source={telemetry?.source} />
      </section>

      <div className="circle-setup">
        <section className="exp-panel">
          <h2>Before flashing</h2>
          <p className="circle-notice">This circle flashes at {FREQ_MIN}–{FREQ_MAX} Hz. Do not start if you or anyone
            watching has photosensitive epilepsy or light-triggered seizures or migraines. Stop immediately if
            uncomfortable: <b>Stop</b> or <kbd>Esc</kbd>.</p>
          <label className="circle-ack"><input type="checkbox" checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)} /> I understand and agree to the flashing stimulus.</label>
          <p className="meter-note">Runs until you stop it: no timer. Frequency and color can change while flashing.
            The flash follows the clock, so it works on any display; frames limit how sharply edges land, and
            frequencies above half the refresh rate alias. Packet loss or a stalled headset never stops the
            circle. The readout just shows the signal is paused or gappy. Optical timing is not verified.</p>
          {simulated && <label className="circle-ack"><input type="checkbox" checked={simulate}
            onChange={(e) => setSimulate(e.target.checked)} /> Simulated EEG: generate a response at the flash
            frequency on CH6–CH8 (pipeline test, not a brain).</label>}
          {!telemetry?.receiving_samples && <p className="hint">For brain frequency, connect Live Cyton, a recording or
            Simulated EEG on Connect. No alpha calibration needed. The circle works without it.</p>}
        </section>
        <section className="exp-panel">
          <h2>Recording</h2>
          <p className="circle-message" role="status">{recording
            ? owned
              ? `● Research recording is on${rec?.participant_id ? ` (${rec.participant_id})` : ""}. It captures full-rate EEG, and every flash start, stop and frequency/color change is logged with per-sample flags.`
              : "A research recording is running in another window. This tab's flashes are not logged to it; record from this window to capture them."
            : "Not recording. To record, turn on Research mode in the top bar and click Start…. That one recording captures EEG plus every flash start, stop and change from this page."}</p>
          <p className="meter-note">Events: <code>circle_flash_started</code> / <code>circle_flash_ended</code> (hz,
            color, start time and square-wave formula). EEG export adds <code>circle_flash_on</code>,
            <code> circle_flash_hz</code> and <code>circle_flash_id</code> to every sample in
            <code> eeg_flags.csv</code>.</p>
          <details><summary>Electrode labels (for the channel picker)</summary>
            <ElectrodeMap electrodes={memory.electrodes} reference={memory.reference}
              onChange={(e) => setMemory({ electrodes: e })} onReference={(reference) => setMemory({ reference })} />
          </details>
        </section>
      </div>
    </div>
  );
}

function formatElapsed(s: number) {
  const m = Math.floor(s / 60);
  return `${m}:${Math.floor(s % 60).toString().padStart(2, "0")}`;
}
