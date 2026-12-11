"use client";

// The getting-started guide: what has been done in this project, where to do the rest, and the tour again.

import { useEffect } from "react";
import type { GuideItem } from "./types";
import "./tour.css";

export function Guide({ items, host, onReplay, onClose, extra }: { items: GuideItem[]; host: "web" | "ide"; onReplay(): void; onClose(): void; extra?: { label: string; run: () => void }[] }) {
  const done = items.filter((i) => i.done).length;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div className="dlway-tour" data-host={host}>
      <div className="tour-block tour-clear" onClick={onClose} />
      <aside className="tour-guide" role="dialog" aria-label="Getting started">
        <header>
          <div>
            <h2>Getting started</h2>
            <p>
              {done} of {items.length} done
            </p>
          </div>
          <button type="button" className="tour-x" onClick={onClose} aria-label="Close the guide">
            ×
          </button>
        </header>
        <div className="tour-bar">
          <span style={{ width: `${items.length ? (done / items.length) * 100 : 0}%` }} />
        </div>
        <ul>
          {items.map((item) => (
            <li key={item.id} data-done={item.done}>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  item.go();
                }}
              >
                <span className="tour-check" aria-label={item.done ? "Done" : "Not done"}>
                  {item.done ? "✓" : ""}
                </span>
                <span>
                  <strong>{item.title}</strong>
                  <small>{item.hint}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <footer>
          <button type="button" className="tour-button tour-primary" onClick={onReplay}>
            Take the tour again
          </button>
          {extra?.map((link) => (
            <button
              key={link.label}
              type="button"
              className="tour-button"
              onClick={() => {
                onClose();
                link.run();
              }}
            >
              {link.label}
            </button>
          ))}
        </footer>
      </aside>
    </div>
  );
}

export default Guide;
