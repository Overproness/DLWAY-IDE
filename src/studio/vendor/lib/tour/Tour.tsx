"use client";

// The guided tour of both apps: a welcome card with the whole journey on it, then one card per part of the screen with
// that part lit up. Arrow keys move, Escape leaves, and it can be replayed any time from the guide.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { TourStep, Welcome } from "./types";
import "./tour.css";

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const PAD = 6;
const CARD = 360;

function rectOf(selector: string | undefined): Rect | null {
  if (!selector) return null;
  const element = [...document.querySelectorAll<HTMLElement>(selector)].find((e) => e.offsetParent !== null || e.getClientRects().length > 0);
  if (!element) return null;
  const r = element.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  return { top: r.top - PAD, left: r.left - PAD, width: r.width + PAD * 2, height: r.height + PAD * 2 };
}

const same = (a: Rect | null, b: Rect | null) => a === b || (!!a && !!b && a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height);

/** Beside the lit part where there is room (right, left, below, above), else in the middle. Always on screen. */
function place(target: Rect | null, height: number): CSSProperties {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clamp = (n: number, max: number) => Math.max(12, Math.min(n, max));
  if (!target) return { top: clamp((vh - height) / 2, vh - height - 12), left: clamp((vw - CARD) / 2, vw - CARD - 12) };
  const gap = 14;
  if (target.left + target.width + gap + CARD < vw) return { left: target.left + target.width + gap, top: clamp(target.top, vh - height - 12) };
  if (target.left - gap - CARD > 0) return { left: target.left - gap - CARD, top: clamp(target.top, vh - height - 12) };
  if (target.top + target.height + gap + height < vh) return { top: target.top + target.height + gap, left: clamp(target.left, vw - CARD - 12) };
  if (target.top - gap - height > 0) return { top: target.top - gap - height, left: clamp(target.left, vw - CARD - 12) };
  return { top: clamp(vh - height - 20, vh), left: clamp(vw - CARD - 20, vw) };
}

export function Tour({ steps, welcome, host, onClose }: { steps: TourStep[]; welcome: Welcome; host: "web" | "ide"; onClose(finished: boolean): void }) {
  /** -1 is the welcome card. */
  const [index, setIndex] = useState(-1);
  const [target, setTarget] = useState<Rect | null>(null);
  const [height, setHeight] = useState(260);
  const card = useRef<HTMLDivElement>(null);
  const step = index >= 0 ? steps[index] : null;

  const go = useCallback(
    (to: number) => {
      if (to >= steps.length) return onClose(true);
      setTarget(null);
      setIndex(Math.max(-1, to));
    },
    [steps.length, onClose],
  );

  useEffect(() => {
    step?.before?.();
  }, [step]);

  // The screen may still be arriving (a module loading, a panel sliding): follow the target while the step is shown.
  useEffect(() => {
    let frame = 0;
    const follow = () => {
      const next = rectOf(step?.target);
      setTarget((before) => (same(before, next) ? before : next));
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, [step]);

  useLayoutEffect(() => {
    const measured = card.current?.offsetHeight;
    if (measured && measured !== height) setHeight(measured);
  }, [index, target, height]);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    return () => before?.focus?.();
  }, []);

  useEffect(() => {
    card.current?.querySelector<HTMLElement>("[data-primary]")?.focus({ preventScroll: true });
  }, [index]);

  useEffect(() => {
    // Capture: the tour owns the keyboard, so Escape does not also close what is behind it.
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose(false);
      else if (event.key === "ArrowRight") go(index + 1);
      else if (event.key === "ArrowLeft") go(index - 1);
      else if (event.key === "Tab") {
        const items = [...(card.current?.querySelectorAll<HTMLElement>("button") ?? [])];
        if (!items.length) return;
        const at = items.indexOf(document.activeElement as HTMLElement);
        items[(at + (event.shiftKey ? items.length - 1 : 1)) % items.length].focus();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [index, go, onClose]);

  return (
    <div className="dlway-tour" data-host={host}>
      {/* Clicks do not reach the app while the tour is up. */}
      <div className="tour-block" data-dim={!target} />
      {target && <div className="tour-light" style={target} />}
      <div ref={card} className={step ? "tour-card" : "tour-card tour-welcome"} style={step ? place(target, height) : undefined} role="dialog" aria-modal="true" aria-label={step?.title ?? welcome.title}>
        <button type="button" className="tour-x" onClick={() => onClose(false)} aria-label="Close the tour">
          ×
        </button>
        {step ? (
          <>
            <div className="tour-progress" aria-label={`Step ${index + 1} of ${steps.length}`}>
              {steps.map((s, i) => (
                <button key={s.id} type="button" data-state={i < index ? "done" : i === index ? "now" : "next"} onClick={() => go(i)} aria-label={`Go to ${s.title}`} title={s.title} />
              ))}
            </div>
            <h2>{step.title}</h2>
            <p>{step.body}</p>
            {step.points && (
              <ul>
                {step.points.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
            )}
            <div className="tour-buttons">
              <span className="tour-count">
                {index + 1} / {steps.length}
              </span>
              {step.action && (
                <button
                  type="button"
                  className="tour-button"
                  onClick={() => {
                    onClose(true);
                    step.action!.run();
                  }}
                >
                  {step.action.label}
                </button>
              )}
              <button type="button" className="tour-button" onClick={() => go(index - 1)}>
                Back
              </button>
              <button type="button" className="tour-button tour-primary" data-primary onClick={() => go(index + 1)}>
                {index === steps.length - 1 ? "Finish" : "Next"}
              </button>
            </div>
          </>
        ) : (
          <>
            <h2>{welcome.title}</h2>
            <p>{welcome.body}</p>
            <ol className="tour-journey">
              {welcome.stations.map((station, i) => (
                <li key={station.step} style={{ animationDelay: `${i * 70}ms` }}>
                  <button type="button" onClick={() => go(Math.max(0, steps.findIndex((s) => s.id === station.step)))}>
                    <span className="tour-number">{i + 1}</span>
                    <strong>{station.label}</strong>
                    <small>{station.hint}</small>
                  </button>
                </li>
              ))}
            </ol>
            <div className="tour-buttons">
              <span className="tour-count">Arrow keys move, Esc leaves</span>
              {welcome.action && (
                <button
                  type="button"
                  className="tour-button"
                  onClick={() => {
                    onClose(true);
                    welcome.action!.run();
                  }}
                >
                  {welcome.action.label}
                </button>
              )}
              <button type="button" className="tour-button" onClick={() => onClose(false)}>
                Explore on my own
              </button>
              <button type="button" className="tour-button tour-primary" data-primary onClick={() => go(0)}>
                Show me around
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default Tour;
