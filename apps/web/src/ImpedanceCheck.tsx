import { useChannels } from "./Settings";
import { useState } from "react";

type Props = {
  port: string;
  api: string;
  disabled: boolean;
  connected: boolean;
  setTesting: (active: boolean) => void;
};

export default function ImpedanceCheck({ port, api, disabled, connected, setTesting }: Props) {
  const channels = useChannels();
  const [active, setActive] = useState<number | null>(null);
  const [results, setResults] = useState<Record<number, number | undefined>>({});
  const [error, setError] = useState("");

  async function test(channel: number) {
    setActive(channel);
    setTesting(true);
    setError("");
    setResults(previous => ({ ...previous, [channel]: undefined }));
    try {
      const response = await fetch(`${api}/api/impedance`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serial_port: port, channel }),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.detail || "Test failed");
      setResults(previous => ({ ...previous, [channel]: result.kohm }));
    } catch (err) {
      setError(`CH${channel} · ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setActive(null);
      setTesting(false);
    }
  }

  return <details className="panel impedance">
    <summary>Electrode impedance · experimental</summary>
    {connected ? <p>Stop recording and disconnect the current input before testing.</p> : !port ? <p>Select Live headset and a Cyton dongle port on Connect first.</p> : <>
      <p>For an 8-channel Cyton with standard N inputs and SRB2 reference.
        Select a channel to apply the board’s lead-off signal for a few seconds. Stay still until it finishes.</p>
      <div className="impedance-grid">
        {Array.from({ length: 8 }, (_, i) => i + 1).map(ch =>
          <button key={ch} className="secondary" disabled={disabled || active !== null}
            onClick={() => void test(ch)}>
            <span><span className="wire" style={{ background: channels[ch - 1].color }} /> {channels[ch - 1].name}</span>
            {channels[ch - 1].name !== "CH" + ch && <small>CH{ch}</small>}
            <strong>{active === ch ? "Testing…" : results[ch] == null ? "Test" : `${results[ch].toFixed(1)} kΩ`}</strong>
          </button>)}
      </div>
      <p aria-live="polite">{active ? `Testing CH${active} on ${port}…` :
        "Last estimates only. Select a channel again to retest after adjusting contact. Results are not recorded."}</p>
      {error && <p className="notice" role="alert">{error}</p>}
    </>}
  </details>;
}
