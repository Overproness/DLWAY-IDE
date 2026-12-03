"use client";

// Which of the two labs is open, and on what. A lab is a window over data the project already holds, opened from where the data is
// made (the recorder's "saved" screen, the camera) or from the Data Hub. One small store so any screen can open one.

import { create } from "zustand";

export interface ImageLabRequest {
  /** Start with the camera running. */
  camera?: boolean;
}

interface LabsState {
  /** The sensor dataset the Signal Lab shows, or null when it is closed. */
  signalDatasetId: string | null;
  image: ImageLabRequest | null;
  /** A lab stays mounted, closed, once it has been opened, so what was chosen in it is still there next time. */
  signalSeen: boolean;
  imageSeen: boolean;
  openSignal(datasetId: string): void;
  closeSignal(): void;
  openImage(request?: ImageLabRequest): void;
  closeImage(): void;
}

export const useLabs = create<LabsState>((set) => ({
  signalDatasetId: null,
  image: null,
  signalSeen: false,
  imageSeen: false,
  openSignal: (datasetId) => set({ signalDatasetId: datasetId, signalSeen: true }),
  closeSignal: () => set({ signalDatasetId: null }),
  openImage: (request = {}) => set({ image: request, imageSeen: true }),
  closeImage: () => set({ image: null }),
}));
