import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** A button with a floating panel. Closes on Escape, on a press elsewhere, and when the page scrolls. */
export default function Menu({ label, text, className = "", children, title }: {
  label: string; text: ReactNode; className?: string; title?: string; children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: 0, top: 0 });
  useLayoutEffect(() => {
    if (!open) return;
    const b = button.current!.getBoundingClientRect(), p = panel.current!.getBoundingClientRect();
    setAt({ left: Math.max(8, Math.min(b.left, innerWidth - p.width - 8)),
      top: b.bottom + p.height + 8 > innerHeight ? Math.max(8, b.top - p.height - 4) : b.bottom + 4 });
    panel.current!.querySelector<HTMLElement>("input,select,button")?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => { if (!panel.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    addEventListener("pointerdown", outside, true); addEventListener("scroll", outside, true); addEventListener("keydown", key);
    return () => { removeEventListener("pointerdown", outside, true); removeEventListener("scroll", outside, true); removeEventListener("keydown", key); };
  }, [open]);
  return <>
    <button type="button" ref={button} className={className} aria-label={label} title={title} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>{text}</button>
    {open && <div className="vx-menu" ref={panel} role="dialog" aria-label={label} style={at}>{children(() => setOpen(false))}</div>}
  </>;
}
