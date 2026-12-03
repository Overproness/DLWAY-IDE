"use client";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { EditorHistory } from "@/lib/pipelines/editorHistory";
import type { EditorState } from "./editorState";

/** A drag or a burst of typing is one step, not hundreds: a change becomes an undo entry once the editor has been quiet this long. */
export const HISTORY_QUIET_MS = 400;

interface Options {
  /** False while a pipeline is loading: nothing is recorded until it has loaded, and the loaded pipeline is where history starts. */
  ready: boolean;
  state: EditorState;
  /** The content key of `state` (see snapshotOf). */
  stateKey: string;
  /** Puts a state back on screen. */
  apply: (state: EditorState) => void;
}

/** Undo and redo for the editor, over lib/pipelines/editorHistory. Changes are grouped by time; undo/redo flush the pending group first. */
export function useEditorHistory({ ready, state, stateKey, apply }: Options) {
  const [history] = useState(() => new EditorHistory<EditorState>());
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const latest = useRef({ state, stateKey });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    latest.current = { state, stateKey };
    if (!ready) return;
    if (!history.started) {
      history.reset(state, stateKey);
      return;
    }
    if (history.present?.key === stateKey) {
      history.record(state, stateKey); // same content: only refreshes what undo would hand back
      return;
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (history.record(latest.current.state, latest.current.stateKey)) rerender();
    }, HISTORY_QUIET_MS);
  }, [ready, state, stateKey, history]);

  useEffect(() => () => clearTimeout(timer.current), []);

  /** Records what is pending right now, rather than after the quiet period. */
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    if (history.started) history.record(latest.current.state, latest.current.stateKey);
  }, [history]);

  const undo = useCallback(() => {
    flush();
    const previous = history.undo();
    if (previous) apply(previous);
    rerender();
  }, [flush, history, apply]);

  const redo = useCallback(() => {
    flush();
    const next = history.redo();
    if (next) apply(next);
    rerender();
  }, [flush, history, apply]);

  // `canUndo` also counts a change still waiting out the quiet period.
  const pending = history.started && history.present?.key !== stateKey;
  return { undo, redo, canUndo: history.canUndo || pending, canRedo: history.canRedo };
}
