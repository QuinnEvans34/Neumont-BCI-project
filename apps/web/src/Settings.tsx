import { createContext, useContext, useEffect, useRef, useState } from "react";

// Standard eight-channel Ultracortex Mark IV wiring.
const defaults = [
  ["Fp1", "Frontopolar", "#adb4bb"],
  ["Fp2", "Frontopolar", "#ca76ff"],
  ["C3", "Central", "#448fff"],
  ["C4", "Central", "#53da68"],
  ["P7", "Parietal", "#ffe543"],
  ["P8", "Parietal", "#ffa32e"],
  ["O1", "Occipital", "#ff514d"],
  ["O2", "Occipital", "#ba8151"],
].map(([site, region, color], i) => ({
  name: `CH${i + 1}`, location: `${region} · ${site}`, color, site,
}));

type Channel = Pick<typeof defaults[number], "name" | "color" | "location">;
const themes = ["System", "Light", "Dark"] as const;
type Preferences = { theme: typeof themes[number]; channels: Channel[] };
const key = "brain-games.display.v1";
const empty = defaults.map(({ color }) => ({ name: "", location: "", color }));

function readPreferences(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (themes.includes(saved?.theme) && Array.isArray(saved.channels)
      && saved.channels.length === defaults.length && saved.channels.every((c: Channel) =>
        typeof c.name === "string" && typeof c.location === "string" && /^#[0-9a-f]{6}$/i.test(c.color))) {
      return saved;
    }
  } catch { /* Storage can be unavailable in private browsing. */ }
  return { theme: "System", channels: empty };
}

export const ChannelContext = createContext<Channel[]>(defaults);
export const useChannels = () => useContext(ChannelContext);

export function useDisplay(electrodes?: string[]) {
  const [prefs, setPrefs] = useState(readPreferences);
  useEffect(() => {
    document.documentElement.style.colorScheme = prefs.theme === "System" ? "light dark" : prefs.theme.toLowerCase();
    try { localStorage.setItem(key, JSON.stringify(prefs)); } catch { /* Session only. */ }
  }, [prefs]);

  const locations = defaults.map(({ site, location }, i) => {
    const custom = electrodes?.[i]?.trim();
    return custom && custom.toLowerCase() !== site.toLowerCase() ? custom : location;
  });
  const channels = prefs.channels.map(({ name, location, color }, i) => ({
    name: name.trim() || defaults[i].name, location: location.trim() || locations[i], color,
  }));
  return { prefs, setPrefs, locations, channels };
}

export default function Settings({ display, dev, setDev }: {
  display: ReturnType<typeof useDisplay>;
  dev: boolean;
  setDev: (on: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { prefs, setPrefs, locations } = display;
  function update(i: number, patch: Partial<Channel>) {
    setPrefs(prev => ({ ...prev, channels: prev.channels.map((c, j) => j === i ? { ...c, ...patch } : c) }));
  }
  return <>
    <button className="settings-trigger secondary" aria-label="Settings" title="Settings"
      aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
        <path d="M10 2h4l.6 2.5 1.9.8 2.2-1.2 2.2 2.2-1.2 2.2.8 1.9L23 11v3l-2.5.6-.8 1.9 1.2 2.2-2.2 2.2-2.2-1.2-1.9.8L14 23h-4l-.6-2.5-1.9-.8-2.2 1.2-2.2-2.2 1.2-2.2-.8-1.9L1 14v-3l2.5-.6.8-1.9-1.2-2.2 2.2-2.2 2.2 1.2 1.9-.8Z"/>
        <circle cx="12" cy="12.5" r="3.6"/>
      </svg>
    </button>
    <dialog ref={dialog} className="settings" aria-labelledby="settings-title"
      onClick={e => {
        if (e.target !== e.currentTarget) return;
        const rect = e.currentTarget.getBoundingClientRect();
        if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
          e.currentTarget.close();
      }}>
      <div className="settings-row">
        <h2 id="settings-title">Settings</h2>
        <button className="secondary" onClick={() => dialog.current?.close()}>Done</button>
      </div>
      <button className={`switch ${dev ? "on" : ""}`} aria-pressed={dev} onClick={() => setDev(!dev)}
        title="Show recording controls and diagnostics. Turning this on does not start recording.">
        Research / Dev Mode <i aria-hidden="true" />
      </button>
      <label className="settings-row">Appearance
        <select value={prefs.theme} onChange={e => setPrefs({ ...prefs, theme: e.target.value as Preferences["theme"] })}>
          {themes.map(theme => <option key={theme}>{theme}</option>)}
        </select>
      </label>
      <div className="settings-row">
        <h3>Channel display</h3>
        <button className="secondary" onClick={() => setPrefs({ ...prefs, channels: empty })}>Reset channels</button>
      </div>
      <p>Changes save in this browser. Channel numbers and recording metadata stay unchanged. Clear a field to use its default.</p>
      <div className="channel-fields">
        <span>ID</span><span>Color</span><span>Name</span><span>Location</span>
        {prefs.channels.map((c, i) => {
          const id = defaults[i].name;
          return <div className="channel-row" key={id}>
            <b>{id}</b>
            <input type="color" aria-label={id + " color"} value={c.color} onChange={e => update(i, { color: e.target.value })} />
            <input aria-label={id + " name"} placeholder={id} maxLength={18} value={c.name} onChange={e => update(i, { name: e.target.value })} />
            <input aria-label={id + " location"} placeholder={locations[i]} maxLength={40} value={c.location} onChange={e => update(i, { location: e.target.value })} />
          </div>;
        })}
      </div>
    </dialog>
  </>;
}
