import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Telemetry } from "../SignalPanel";
import { ElectrodeMap, ExperimentHeader, SourceBanner, useEscape, useSetupMemory } from "./Shared";
import { setSimulatedGaze } from "./session";
import {
  CIRCLE_WAVEFORM, FREQ_MAX, FREQ_MIN, circleLit, circleColor, circlePhase, normalizeCircleSettings,
  maxCleanHz, observedFrequency, refreshRate, type CircleSettings, type CirclePhase, type LiveSpectrum,
} from "./circle";
import { browserNow, research, uuid } from "../research/logger";
import "./circle.css";
import CircleFrequencyReadout from "./CircleFrequencyReadout";
import CircleControls from "./CircleControls";

type Props = { telemetry: Telemetry | null; fresh: boolean; connected: boolean; onExit: () => void };
type Settings = { dual: boolean; circles: CircleSettings[] };
type Stretch = {
  id: string; index: number; settings: CircleSettings; start: number; colorStart: number; cycle: number;
  frames: number; rises: number[]; lit: boolean;
};
type Run = { start: number; circles: CircleSettings[] };
type View = { elapsed: number; phases: CirclePhase[]; observed: (number | null)[] };
const SETTINGS_KEY = "bci-experiments:circle:v3";
const GAME = "ssvep_circle";
const RADIUS = 0.19;
const BACKGROUND = "#070f12";

function loadSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null");
    if (raw) return { dual: raw.dual === true, circles: [
      normalizeCircleSettings(raw.circles?.[0]), normalizeCircleSettings(raw.circles?.[1], true),
    ] };
    const old = JSON.parse(localStorage.getItem("bci-experiments:circle:v2") ?? "null");
    return { dual: false, circles: [normalizeCircleSettings(old), normalizeCircleSettings(null, true)] };
  } catch { return { dual: false, circles: [normalizeCircleSettings(null), normalizeCircleSettings(null, true)] }; }
}

function useResearchOwned() {
  return useSyncExternalStore((fn) => research.subscribe(fn), () => research.active, () => false);
}

export default function SsvepCircle({ telemetry, fresh, connected, onExit }: Props) {
  const [memory, setMemory] = useSetupMemory();
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [acknowledged, setAcknowledged] = useState(false);
  const [running, setRunning] = useState(false);
  const [view, setView] = useState<View>({ elapsed: 0, phases: [], observed: [] });
  const [refreshHz, setRefreshHz] = useState<number | null>(null);
  const [simulate, setSimulate] = useState(true);
  const [simCircle, setSimCircle] = useState(0);
  const [spectrum, setSpectrum] = useState<LiveSpectrum | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const desired = useRef(settings);
  desired.current = settings;
  const run = useRef<Run | null>(null);
  const completed = useRef(false);
  const stretches = useRef<(Stretch | null)[]>([null, null]);
  const refreshNow = useRef<number | null>(null);
  const owned = useResearchOwned();
  const visibleCircles = settings.circles.slice(0, settings.dual ? 2 : 1);

  const liveSpectrum = (fresh ? (telemetry?.spectrum as LiveSpectrum | null | undefined) : null) ?? null;
  useEffect(() => { if (liveSpectrum) setSpectrum(liveSpectrum); }, [liveSpectrum]);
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

  function logStart(s: Stretch, at: number, partial: boolean) {
    const c = canvas.current;
    const count = run.current?.circles.length ?? 1;
    research.event("circle_flash_started", {
      game: GAME, t: at, payload: {
        circle_index: s.index + 1, flash_id: s.id, hz: s.settings.frequency_hz, color: s.settings.color,
        start_ms: s.start, waveform: CIRCLE_WAVEFORM, session_cycle: s.cycle,
        color_cycle: { ...s.settings.color_cycle, start_ms: s.colorStart, interpolation: "linear_srgb_ping_pong" },
        auto_session: s.settings.auto, display_refresh_hz: refreshNow.current, partial_start: partial,
        geometry: c ? { width_px: c.width, height_px: c.height, device_pixel_ratio: window.devicePixelRatio,
          center_x_px: c.width * (count === 1 ? 0.5 : s.index === 0 ? 0.28 : 0.72), center_y_px: c.height / 2,
          radius_px: Math.min(c.width / count, c.height) * RADIUS, background: BACKGROUND } : null,
        note: "Software frame timing; optical onset not verified.",
      },
    });
  }
  function endStretch(index: number, reason: string, at = browserNow()) {
    const s = stretches.current[index];
    if (!s) return;
    stretches.current[index] = null;
    const ms = Math.max(0, at - s.start);
    research.event("circle_flash_ended", {
      game: GAME, t: at, reason, payload: {
        circle_index: index + 1, flash_id: s.id, hz: s.settings.frequency_hz, color: s.settings.color,
        session_cycle: s.cycle, duration_ms: Math.round(ms * 1000) / 1000,
        cycles: Math.round((ms / 1000) * s.settings.frequency_hz * 1000) / 1000, frames: s.frames,
        observed_hz: observedFrequency(s.rises),
      },
    });
  }
  useEffect(() => research.onBegin(() => {
    stretches.current.forEach((s) => { if (s) logStart(s, browserNow(), true); });
  }), []);

  // One shared callback keeps both circles on the same display clock. Session
  // phases are computed from absolute time; missed frames cannot extend a cycle.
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
    const draw = (circles: { lit: boolean; color: string }[]) => {
      const key = JSON.stringify(circles) + `${c.width}x${c.height}`;
      if (key === drawn) return;
      drawn = key;
      const ctx = c.getContext("2d");
      if (!ctx) return;
      ctx.fillStyle = BACKGROUND;
      ctx.fillRect(0, 0, c.width, c.height);
      circles.forEach(({ lit, color }, i) => {
        if (!lit) return;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(c.width * (circles.length === 1 ? 0.5 : i === 0 ? 0.28 : 0.72), c.height / 2,
          Math.min(c.width / circles.length, c.height) * RADIUS, 0, Math.PI * 2);
        ctx.fill();
      });
    };
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (prev !== null && now - prev < 1000) {
        intervals.push(now - prev);
        if (intervals.length > 120) intervals.shift();
      }
      prev = now;
      const at = performance.timeOrigin + now;
      const want = desired.current;
      const activeRun = run.current;
      const circles = want.circles.slice(0, want.dual ? 2 : 1);
      const elapsed = activeRun ? Math.max(0, (at - activeRun.start) / 1000) : 0;
      const phases = activeRun ? activeRun.circles.map((s) => circlePhase(elapsed, s.auto)) : [];
      const pixels = circles.map((s, i) => {
        const phase = phases[i];
        let stretch = stretches.current[i];
        if (stretch && (phase?.phase !== "on" || phase.cycle !== stretch.cycle ||
          JSON.stringify(s) !== JSON.stringify(stretch.settings))) {
          endStretch(i, phase?.phase === "complete" ? "session_complete"
            : phase?.phase === "off" || phase?.cycle !== stretch.cycle ? "auto_off" : "settings_changed", at);
          stretch = null;
        }
        if (activeRun && phase?.phase === "on") {
          if (!stretch) {
            // Color timing is logged once per stretch; each frame can be reconstructed.
            const prior = phases[i].cycle;
            const config = activeRun.circles[i].auto;
            const cycleStart = config.enabled ? (prior - 1) * (config.start_on_s + config.off_s)
              + config.added_on_s * (prior - 1) * (prior - 2) / 2 : 0;
            stretch = stretches.current[i] = { id: uuid(), index: i, settings: s, start: at,
              colorStart: activeRun.start + cycleStart * 1000, cycle: phase.cycle, frames: 0, rises: [], lit: false };
            logStart(stretch, at, false);
          }
          const lit = circleLit(at, stretch.start, s.frequency_hz);
          if (lit && !stretch.lit) {
            stretch.rises.push(at);
            while (stretch.rises.length > 2 && stretch.rises[0] < at - 3000) stretch.rises.shift();
          }
          stretch.lit = lit;
          stretch.frames++;
          return { lit, color: circleColor((at - stretch.colorStart) / 1000, s) };
        }
        // Only idle preview is steady. Automatic rest and completion are blank.
        return { lit: !activeRun && !completed.current, color: circleColor(0, s) };
      });
      draw(pixels);
      const complete = activeRun && phases.every((p) => p.phase === "complete");
      if (complete) { completed.current = true; run.current = null; setRunning(false); }
      if (complete || now - uiAt > 100) {
        uiAt = now;
        refreshNow.current = refreshRate(intervals);
        setRefreshHz(refreshNow.current);
        // Preserve completion until the next manual start. The canvas also stays blank.
        if (activeRun) setView({ elapsed, phases,
          observed: circles.map((_, i) => stretches.current[i] ? observedFrequency(stretches.current[i]!.rises) : null) });
      }
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(c);
    raf = requestAnimationFrame(loop);
    const visibility = () => {
      if (document.hidden) { stretches.current.forEach((_, i) => endStretch(i, "tab_hidden")); prev = null; }
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      cancelAnimationFrame(raf); ro.disconnect();
      document.removeEventListener("visibilitychange", visibility);
      stretches.current.forEach((_, i) => endStretch(i, "left_page"));
    };
  }, []);

  function start() {
    if (!acknowledged || run.current) return;
    completed.current = false;
    run.current = { start: browserNow(), circles: visibleCircles };
    setView({ elapsed: 0, phases: visibleCircles.map((s) => circlePhase(0, s.auto)), observed: [] });
    setRunning(true);
  }
  function stop(reason = "stopped") {
    completed.current = false;
    run.current = null;
    stretches.current.forEach((_, i) => endStretch(i, reason));
    setRunning(false);
    setView((v) => ({ ...v, phases: [], observed: [] }));
  }
  useEscape(running, () => stop("escape"));

  // The simulator models one gaze target. Researchers select which circle is watched.
  const simulated = telemetry?.source === "simulated_eeg";
  const target = settings.dual ? simCircle : 0;
  const targetHz = running && view.phases[target]?.phase === "on" ? settings.circles[target].frequency_hz : null;
  const gazeSet = useRef(false);
  useEffect(() => {
    if (!simulated && !gazeSet.current) return;
    const hz = simulated && simulate ? targetHz : null;
    gazeSet.current = hz !== null;
    void setSimulatedGaze(hz);
  }, [simulated, simulate, targetHz]);
  useEffect(() => () => { if (gazeSet.current) void setSimulatedGaze(null); }, []);

  const tooFast = refreshHz !== null && visibleCircles.some((s) => s.frequency_hz > maxCleanHz(refreshHz));
  const rec = telemetry?.research;
  const recording = rec?.state === "recording";
  return <div className="experiment circle-experiment">
    <ExperimentHeader title="SSVEP Circle" lead="Independent flashing circles with live brain-frequency feedback."
      onExit={onExit} />
    <SourceBanner telemetry={telemetry} />
    <section className="circle-stage" aria-label="Circle stimuli">
      <div className="stage-meta"><span>{running ? "SESSION RUNNING" : view.phases.length ? "SESSION COMPLETE" : "STEADY PREVIEW · NOT FLASHING"}
        {running && recording && owned ? " · LOGGED TO RECORDING" : ""}</span>
        <span>{formatElapsed(view.elapsed)}</span></div>
      <canvas ref={canvas} className="circle-canvas" aria-label={`${settings.dual ? "Two circles with independent frequencies" : "One flashing circle"}`} />
      <div className="circle-controls">
        <label className="circle-toggle"><input type="checkbox" checked={settings.dual} disabled={running}
          onChange={(e) => { completed.current = false; setSettings((s) => ({ ...s, dual: e.target.checked })); setView((v) => ({ ...v, phases: [] })); }} /> Two circles</label>
        <div className="circle-timing"><small>DISPLAY</small><strong>{refreshHz ? `≈${Math.round(refreshHz)} Hz` : "…"}</strong>
          <small>{tooFast ? `Too fast to show cleanly; max ≈${Math.floor(maxCleanHz(refreshHz!))} Hz` : "Any refresh rate works"}</small></div>
        {running ? <button className="circle-stop" onClick={() => stop()}>Stop · Esc</button>
          : <button className="circle-start" disabled={!acknowledged} onClick={start}
            title={acknowledged ? undefined : "Acknowledge the flashing notice below first"}>Start flashing</button>}
      </div>
      <div className={`circle-configs ${settings.dual ? "dual" : ""}`}>
        {visibleCircles.map((s, i) => <CircleControls key={i} index={i} settings={s} running={running}
          phase={view.phases[i] ?? null} onChange={(updated) => setSettings((old) => ({ ...old,
            circles: old.circles.map((c, j) => i === j ? updated : c) }))} />)}
      </div>
      {visibleCircles.map((s, i) => <CircleFrequencyReadout key={i} spectrum={spectrum} live={eegLive} electrodes={memory.electrodes}
        label={settings.dual ? `Brain frequency · Circle ${i + 1}` : undefined}
        flashHz={s.frequency_hz} flashing={running && view.phases[i]?.phase === "on"}
        observedHz={view.observed[i] ?? null} refreshHz={refreshHz} source={telemetry?.source} />)}
    </section>
    <div className="circle-setup">
      <section className="exp-panel"><h2>Before flashing</h2>
        <p className="circle-notice">These circles flash at {FREQ_MIN}–{FREQ_MAX} Hz. Do not start if you or anyone
          watching has photosensitive epilepsy or light-triggered seizures or migraines. Stop immediately if
          uncomfortable: <b>Stop</b> or <kbd>Esc</kbd>.</p>
        <label className="circle-ack"><input type="checkbox" checked={acknowledged}
          onChange={(e) => setAcknowledged(e.target.checked)} /> I understand and agree to the flashing stimulus.</label>
        <p className="meter-note">With automatic start / stop off, flashing continues until stopped. Each enabled
          automatic session finishes after its configured cycles; the other circle can keep running.
          Frequency and color remain adjustable while running. Session timing and circle count can be changed after stopping.
          The flash follows the clock; frequencies above half the display refresh rate alias. Packet loss or a stalled
          headset never stops the circles. Optical timing is not verified.</p>
        {simulated && <>
          <label className="circle-ack"><input type="checkbox" checked={simulate} onChange={(e) => setSimulate(e.target.checked)} />
            Simulated EEG: generate a response to the selected circle on CH6–CH8 (pipeline test, not a brain).</label>
          {settings.dual && <label className="circle-sim-target">Simulated gaze target <select value={simCircle}
            onChange={(e) => setSimCircle(Number(e.target.value))}><option value={0}>Circle 1 (left)</option>
            <option value={1}>Circle 2 (right)</option></select></label>}
        </>}
        {!telemetry?.receiving_samples && <p className="hint">For brain frequency, connect Live Cyton, a recording or
          Simulated EEG on Connect. No alpha calibration needed. The circles work without it.</p>}
      </section>
      <section className="exp-panel"><h2>Recording</h2>
        <p className="circle-message" role="status">{recording ? owned
          ? "Research recording is on. It captures full-rate EEG and each circle's flash stretches, settings and color sweep."
          : "A research recording is running in another window. Record from this window to capture these circles."
          : "Not recording. Turn on Research mode in the top bar and click Start… to capture EEG and circle events."}</p>
        <p className="meter-note">Each flash event identifies the circle, frequency, session cycle, color range and timing.
          EEG export flags track Circle 1 and Circle 2 independently in <code>eeg_flags.csv</code>.</p>
        <details><summary>Electrode labels (for the channel picker)</summary>
          <ElectrodeMap electrodes={memory.electrodes} reference={memory.reference}
            onChange={(e) => setMemory({ electrodes: e })} onReference={(reference) => setMemory({ reference })} />
        </details>
      </section>
    </div>
  </div>;
}

function formatElapsed(s: number) {
  return `${Math.floor(s / 60)}:${Math.floor(s % 60).toString().padStart(2, "0")}`;
}
