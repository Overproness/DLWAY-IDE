// Where a run was made, in the words the Runs tab uses. Its own file so a view that only lists runs does not load the code that reads them
// (lib/portable/read.ts brings in the schemas and the model builder).

/** A short name for the machine and the app a run came from: “RTX 3050 Laptop GPU · Desktop”, “CPU · Python runner”, “Browser”. */
export function describeRunPlace(run: { runtime: string; hardware: { device?: string; name?: string } | null; writerApp?: string | null }): string {
  if (run.runtime === "browser-tfjs") return "Browser";
  const device = run.hardware?.device;
  // A processor's name is whatever the platform reports ("x86_64", "Intel64 Family 6 Model 140 Stepping 1, GenuineIntel"), which says nothing a person
  // wants on a badge; the tooltip has it. A graphics card's name is what identifies the machine.
  const name = device === "cpu" ? "" : run.hardware?.name?.replace(/^NVIDIA GeForce\s+/i, "").replace(/^NVIDIA\s+/i, "").replace(/^AMD\s+/i, "").trim();
  const chip = name || (device ? (device === "cpu" ? "CPU" : device.toUpperCase()) : "native");
  const app = run.writerApp === "desktop" ? "Desktop" : run.writerApp === "runner" ? "Python runner" : null;
  return app ? `${chip} · ${app}` : chip;
}
