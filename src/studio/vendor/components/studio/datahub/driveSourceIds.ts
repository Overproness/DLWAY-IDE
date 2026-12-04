// The Add-data wizard's source for each cloud drive, so that a button elsewhere ("Dropbox" on the home screen, an account on the Connections screen) opens the right one.

import type { DriveProviderId } from "@/lib/cloudDrive/types";

export type DriveSourceId = "googledrive" | "onedrive" | "dropbox";

export const DRIVE_SOURCE_ID: Record<DriveProviderId, DriveSourceId> = { google: "googledrive", microsoft: "onedrive", dropbox: "dropbox" };
