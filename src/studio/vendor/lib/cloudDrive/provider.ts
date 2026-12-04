// Each provider's code (and Microsoft's library) is loaded only when it is used.

import type { DriveProvider, DriveProviderId } from "./types";

export async function driveProvider(id: DriveProviderId): Promise<DriveProvider> {
  if (id === "google") return (await import("./google/provider")).googleProvider;
  if (id === "dropbox") return (await import("./dropbox/provider")).dropboxProvider;
  return (await import("./microsoft/provider")).microsoftProvider;
}
