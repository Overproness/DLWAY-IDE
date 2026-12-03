"use client";

// Google's own window for choosing files. It is what lets the app work with the narrow `drive.file` permission: the files chosen here, and only those, become readable.
// Folders are not offered: whether choosing a folder gives access to the files inside it is not documented, so a folder is picked as its files.

import { googleConfig } from "../config";
import { DriveError } from "../types";
import { loadGooglePicker } from "./loadScripts";

export interface PickedDoc {
  id: string;
  name: string;
  mimeType?: string;
  resourceKey?: string;
}

interface DocsView {
  setIncludeFolders(value: boolean): DocsView;
  setSelectFolderEnabled(value: boolean): DocsView;
  setParent(id: string): DocsView;
  setOwnedByMe(value: boolean): DocsView;
  setEnableDrives(value: boolean): DocsView;
  setFileIds(ids: string): DocsView;
}

interface Picker {
  setVisible(value: boolean): void;
  dispose(): void;
}

interface Builder {
  addView(view: DocsView): Builder;
  setOAuthToken(token: string): Builder;
  setDeveloperKey(key: string): Builder;
  setAppId(id: string): Builder;
  setOrigin(origin: string): Builder;
  setTitle(title: string): Builder;
  enableFeature(feature: string): Builder;
  setCallback(callback: (data: { action?: string; docs?: PickedDoc[] }) => void): Builder;
  build(): Picker;
}

interface PickerApi {
  PickerBuilder: new () => Builder;
  DocsView: new (viewId?: string) => DocsView;
  ViewId: { DOCS: string };
  Feature: { MULTISELECT_ENABLED: string; SUPPORT_DRIVES: string };
  Action: { PICKED: string; CANCEL: string };
}

const pickerApi = (): PickerApi | null => (typeof window === "undefined" ? null : ((window as unknown as { google?: { picker?: PickerApi } }).google?.picker ?? null));

export const prepareGooglePicker = loadGooglePicker;

export interface OpenPickerOptions {
  token: string;
  /** Show just these files (a pasted link), so that confirming grants access to them. */
  fileIds?: string[];
}

/** Shows the picker and resolves with what was chosen, or null when it was closed. */
export async function openGooglePicker(options: OpenPickerOptions): Promise<PickedDoc[] | null> {
  const config = googleConfig();
  if (!config) throw new DriveError("unavailable", "Google Drive is not set up on this copy of DLWAY.");
  await loadGooglePicker();
  const api = pickerApi();
  if (!api) throw new DriveError("unavailable", "Google's picker couldn't be loaded.");

  return new Promise<PickedDoc[] | null>((resolve, reject) => {
    let picker: Picker | null = null;
    const finish = (result: PickedDoc[] | null) => {
      picker?.dispose();
      picker = null;
      resolve(result);
    };
    try {
      const builder = new api.PickerBuilder()
        .setOAuthToken(options.token)
        .setDeveloperKey(config.apiKey)
        .setAppId(config.appId)
        .setOrigin(`${window.location.protocol}//${window.location.host}`)
        .enableFeature(api.Feature.MULTISELECT_ENABLED)
        .enableFeature(api.Feature.SUPPORT_DRIVES)
        .setCallback((data) => {
          if (data.action === api.Action.PICKED) finish(data.docs ?? []);
          else if (data.action === api.Action.CANCEL) finish(null);
        });
      const view = () => new api.DocsView(api.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(false);
      if (options.fileIds?.length) {
        builder.setTitle("Confirm the file to open it in DLWAY").addView(new api.DocsView(api.ViewId.DOCS).setFileIds(options.fileIds.join(",")));
      } else {
        builder
          .setTitle("Choose files for DLWAY")
          .addView(view().setParent("root"))
          .addView(view().setOwnedByMe(false))
          .addView(view().setEnableDrives(true));
      }
      picker = builder.build();
      picker.setVisible(true);
    } catch (error) {
      reject(new DriveError("unavailable", `Google's picker couldn't be opened: ${error instanceof Error ? error.message : String(error)}`));
    }
  });
}
