import { FREQ_MAX, FREQ_MIN, FREQ_STEP, type CirclePhase, type CircleSettings } from "./circle";

type Props = {
  index: number; settings: CircleSettings; running: boolean; phase: CirclePhase | null;
  onChange: (settings: CircleSettings) => void;
};

export default function CircleControls({ index, settings: s, running, phase, onChange }: Props) {
  const name = `Circle ${index + 1}`;
  const auto = (patch: Partial<CircleSettings["auto"]>) => onChange({ ...s, auto: { ...s.auto, ...patch } });
  const color = (patch: Partial<CircleSettings["color_cycle"]>) => onChange({ ...s, color_cycle: { ...s.color_cycle, ...patch } });
  return <section className="circle-config" aria-label={`${name} settings`}>
    <div className="circle-config-heading"><h2>{name}{index === 0 ? " · left / single" : " · right"}</h2>
      <span>{phase ? phase.phase === "complete" ? "Complete"
        : `${phase.phase === "on" ? "ON" : "OFF"}${s.auto.enabled ? ` · cycle ${phase.cycle}/${s.auto.cycles} · ${phase.remaining_s!.toFixed(1)} s left` : " · continuous"}`
        : "Steady preview"}</span></div>
    <label className="circle-frequency">Flash frequency <strong>{s.frequency_hz.toFixed(1)} Hz</strong>
      <input aria-label={`${name} flash frequency`} type="range" min={FREQ_MIN} max={FREQ_MAX} step={FREQ_STEP}
        value={s.frequency_hz} onChange={(e) => onChange({ ...s, frequency_hz: Number(e.target.value) })} />
      <span className="circle-range-labels"><span>{FREQ_MIN} Hz</span><span>{FREQ_MAX} Hz</span></span>
    </label>
    <label className="circle-color">Circle color
      <input type="color" aria-label={`${name} color`} value={s.color}
        onChange={(e) => onChange({ ...s, color: e.target.value })} />
    </label>
    <label className="circle-toggle"><input type="checkbox" checked={s.color_cycle.enabled}
      onChange={(e) => color({ enabled: e.target.checked })} /> Color changing mode</label>
    {s.color_cycle.enabled && <div className="circle-numeric-fields">
      <label>Range start<input type="color" aria-label={`${name} range start`} value={s.color_cycle.from}
        onChange={(e) => color({ from: e.target.value })} /></label>
      <label>Range end<input type="color" aria-label={`${name} range end`} value={s.color_cycle.to}
        onChange={(e) => color({ to: e.target.value })} /></label>
      <NumberField label="Seconds per color sweep" name={`${name} seconds per color sweep`} value={s.color_cycle.sweep_s}
        min={0.1} max={3600} step={0.1} onChange={(sweep_s) => color({ sweep_s })} />
      <p className="meter-note">Moves from the start color to the end color and back. A smaller time is faster.
        The color sweep restarts at each on interval.</p>
    </div>}
    <fieldset className="circle-auto-fields" disabled={running}>
      <label className="circle-toggle"><input type="checkbox" checked={s.auto.enabled}
        onChange={(e) => auto({ enabled: e.target.checked })} /> Automatic start / stop</label>
      {s.auto.enabled && <div className="circle-numeric-fields">
        <NumberField label="Off time (s)" name={`${name} off time`} value={s.auto.off_s} min={0} max={3600} step={0.1}
          onChange={(off_s) => auto({ off_s })} />
        <NumberField label="Starting on time (s)" name={`${name} starting on time`} value={s.auto.start_on_s} min={0.1} max={3600} step={0.1}
          onChange={(start_on_s) => auto({ start_on_s })} />
        <NumberField label="Time added per cycle (s)" name={`${name} time added per cycle`} value={s.auto.added_on_s} min={0} max={3600} step={0.1}
          onChange={(added_on_s) => auto({ added_on_s })} />
        <NumberField label="Cycles" name={`${name} cycles`} value={s.auto.cycles} min={1} max={1000} step={1}
          onChange={(cycles) => auto({ cycles })} />
        <p className="meter-note">One cycle = on + off, including the last off interval.
          Starts with {s.auto.start_on_s} s on, {s.auto.off_s} s off
          {s.auto.cycles > 1 ? `; then ${s.auto.start_on_s + s.auto.added_on_s} s on, ${s.auto.off_s} s off` : ""}.
          {running ? " Stop to change session timing." : ""}</p>
      </div>}
    </fieldset>
  </section>;
}

function NumberField({ label, name, value, min, max, step, onChange }: {
  label: string; name: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void;
}) {
  // Keep drafts editable; commit valid values on blur, restore invalid/empty drafts.
  return <label>{label}<input aria-label={name} type="number" min={min} max={max} step={step}
    key={value} defaultValue={value} onBlur={(e) => {
      const v = e.currentTarget.valueAsNumber;
      if (e.currentTarget.validity.valid && Number.isFinite(v)) onChange(v);
      else e.currentTarget.value = String(value);
    }} /></label>;
}
