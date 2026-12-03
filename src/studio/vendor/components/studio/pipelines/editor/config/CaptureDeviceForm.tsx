"use client";

import { useEffect, useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BAUD_RATES, chooseSerialPort, listKnownPorts, serialSupport, type KnownPort } from "@/lib/dataHub/streaming/device";
import { SCENARIO_BY_ID, SIMULATOR_SCENARIOS } from "@/lib/dataHub/streaming/simulator";
import { CHECKSUM_LABELS, type ChecksumKind } from "@/lib/dataHub/streaming/binary";
import { secretNames, writeSecret } from "@/lib/pipelines/data/secrets";
import { captureDeviceProblem, type CaptureDeviceAdapterConfig } from "@/lib/pipelines/adapters/captureDeviceAdapter";
import { OutputDatasetSection } from "./OutputDatasetSection";

const select = "w-full rounded-md border border-input bg-background p-2 text-xs";

export function CaptureDeviceForm({ config, update }: { config: CaptureDeviceAdapterConfig; update: (config: CaptureDeviceAdapterConfig) => void }) {
  const id = useId();
  const [ports, setPorts] = useState<KnownPort[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [secrets, setSecrets] = useState<string[]>([]);
  const [newSecret, setNewSecret] = useState({ name: "", value: "" });
  const [secretProblem, setSecretProblem] = useState<string | null>(null);
  const problem = captureDeviceProblem(config);
  useEffect(() => {
    let alive = true;
    void secretNames(config.projectId).then((names) => alive && setSecrets(names)).catch(() => {});
    return () => {
      alive = false;
    };
  }, [config.projectId]);
  const keepSecret = () => {
    setSecretProblem(null);
    void writeSecret(config.projectId, newSecret.name, newSecret.value)
      .then(async () => {
        update({ ...config, passwordSecret: newSecret.name });
        setNewSecret({ name: "", value: "" });
        setSecrets(await secretNames(config.projectId));
      })
      .catch((error: Error) => setSecretProblem(error.message));
  };
  const unsupported = config.transport === "serial" ? serialSupport() : null;

  useEffect(() => {
    let alive = true;
    void listKnownPorts().then((list) => alive && setPorts(list));
    return () => {
      alive = false;
    };
  }, []);

  const choose = () => {
    setNote(null);
    void chooseSerialPort()
      .then(async (port) => {
        if (!port) return;
        update({ ...config, portKey: port.key, portIndex: port.index || undefined });
        setPorts(await listKnownPorts());
        setNote(`${port.name} chosen. The run opens it without asking, as long as this browser still allows it.`);
      })
      .catch((error) => setNote(error instanceof Error ? error.message : String(error)));
  };

  const name = ports.find((p) => p.key === config.portKey)?.name;
  return (
    <>
      <p className="text-xs leading-relaxed text-muted-foreground">Records readings for a set time and saves them as a session in a sensor dataset, ready for the signal steps (filter, spectrum, peaks, window features). Runs in this browser while Studio is open; the board must be plugged in and its port allowed here.</p>

      <div className="space-y-1.5">
        <Label htmlFor={`${id}-transport`}>Where the readings come from</Label>
        <select id={`${id}-transport`} className={select} value={config.transport} onChange={(e) => update({ ...config, transport: e.target.value as CaptureDeviceAdapterConfig["transport"] })}>
          <option value="serial">A USB board</option>
          <option value="simulator">The simulated board</option>
          <option value="websocket">A WebSocket</option>
          <option value="mqtt">An MQTT topic</option>
        </select>
      </div>

      {config.transport === "serial" && (
        <div className="space-y-2">
          {unsupported && <p className="text-xs text-destructive">{unsupported}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="rounded-md border border-input px-2.5 py-1.5 text-xs font-semibold hover:bg-muted" onClick={choose}>Choose board…</button>
            <span className="text-xs text-muted-foreground">{config.portKey ? `${name ?? "Board"} (USB ${config.portKey})` : "No board chosen yet"}</span>
          </div>
          {ports.length > 0 && (
            <select
              aria-label="A board this browser already allows"
              className={select}
              value={config.portKey ? `${config.portKey}#${config.portIndex ?? 0}` : ""}
              onChange={(e) => {
                const [key, index] = e.target.value.split("#");
                update({ ...config, portKey: key || undefined, portIndex: Number(index ?? 0) || undefined });
              }}
            >
              <option value="">Pick one this browser already allows…</option>
              {ports.map((p) => <option key={`${p.key}#${p.index}`} value={`${p.key}#${p.index}`}>{p.name} (USB {p.key}){ports.filter((q) => q.key === p.key).length > 1 ? ` · number ${p.index + 1}` : ""}</option>)}
            </select>
          )}
          {note && <p className="text-xs text-muted-foreground">{note}</p>}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5"><Label htmlFor={`${id}-baud`}>Baud rate</Label><select id={`${id}-baud`} className={select} value={config.baudRate ?? 115200} onChange={(e) => update({ ...config, baudRate: Number(e.target.value) })}>{BAUD_RATES.map((b) => <option key={b} value={b}>{b.toLocaleString()}</option>)}</select></div>
            <div className="space-y-1.5"><Label htmlFor={`${id}-settle`}>Ignore the first (s)</Label><Input id={`${id}-settle`} type="number" min={0} max={30} step={0.5} value={config.settleSeconds ?? 1} onChange={(e) => update({ ...config, settleSeconds: Number(e.target.value) })} /></div>
          </div>
          <div className="space-y-1.5"><Label htmlFor={`${id}-send`}>Send to the board when connected (optional)</Label><Input id={`${id}-send`} value={config.sendOnConnect ?? ""} onChange={(e) => update({ ...config, sendOnConnect: e.target.value })} placeholder="START" className="text-xs" /></div>
        </div>
      )}

      {config.transport === "simulator" && (
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5"><Label htmlFor={`${id}-scenario`}>What it measures</Label><select id={`${id}-scenario`} className={select} value={config.scenario ?? "motion"} onChange={(e) => { const scenario = e.target.value as NonNullable<CaptureDeviceAdapterConfig["scenario"]>; update({ ...config, scenario, simulatorRateHz: SCENARIO_BY_ID[scenario].defaultRateHz }); }}>{SIMULATOR_SCENARIOS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></div>
          <div className="space-y-1.5"><Label htmlFor={`${id}-simrate`}>Samples per second</Label><Input id={`${id}-simrate`} type="number" min={1} max={2000} value={config.simulatorRateHz ?? SCENARIO_BY_ID[config.scenario ?? "motion"].defaultRateHz} onChange={(e) => update({ ...config, simulatorRateHz: Number(e.target.value) })} /></div>
        </div>
      )}

      {config.transport === "websocket" && (
        <div className="space-y-1.5"><Label htmlFor={`${id}-url`}>WebSocket address</Label><Input id={`${id}-url`} value={config.url ?? ""} onChange={(e) => update({ ...config, url: e.target.value })} placeholder="wss://example.com/readings" className="text-xs" /><p className="text-xs text-muted-foreground">Use wss://, or ws://localhost for a bridge on this computer. The address is saved in pipeline exports; avoid secret tokens.</p></div>
      )}

      {config.transport === "mqtt" && (
        <div className="space-y-2">
          <div className="space-y-1.5"><Label htmlFor={`${id}-broker`}>Broker address (WebSocket)</Label><Input id={`${id}-broker`} value={config.url ?? ""} onChange={(e) => update({ ...config, url: e.target.value })} placeholder="wss://broker.example.com:8884/mqtt" className="text-xs" /></div>
          <div className="space-y-1.5"><Label htmlFor={`${id}-topic`}>Topic</Label><Input id={`${id}-topic`} value={config.topic ?? ""} onChange={(e) => update({ ...config, topic: e.target.value })} placeholder="sensors/board1" className="text-xs" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5"><Label htmlFor={`${id}-user`}>User name (optional)</Label><Input id={`${id}-user`} value={config.username ?? ""} onChange={(e) => update({ ...config, username: e.target.value || undefined })} autoComplete="off" className="text-xs" /></div>
            <div className="space-y-1.5"><Label htmlFor={`${id}-secret`}>Password (a kept secret)</Label><select id={`${id}-secret`} className={select} value={config.passwordSecret ?? ""} onChange={(e) => update({ ...config, passwordSecret: e.target.value || undefined })}><option value="">No password</option>{[...new Set([...secrets, ...(config.passwordSecret ? [config.passwordSecret] : [])])].map((n) => <option key={n} value={n}>{n}</option>)}</select></div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input aria-label="New secret name" value={newSecret.name} onChange={(e) => setNewSecret({ ...newSecret, name: e.target.value })} placeholder="secret name" className="h-8 w-32 text-xs" />
            <Input aria-label="New secret value" type="password" value={newSecret.value} onChange={(e) => setNewSecret({ ...newSecret, value: e.target.value })} placeholder="password" className="h-8 w-32 text-xs" autoComplete="new-password" />
            <button type="button" className="rounded-md border border-input px-2.5 py-1.5 text-xs font-semibold hover:bg-muted disabled:opacity-50" disabled={!newSecret.name || !newSecret.value} onClick={keepSecret}>Keep in this browser</button>
          </div>
          {secretProblem && <p className="text-xs text-destructive">{secretProblem}</p>}
          <p className="text-xs text-muted-foreground">The pipeline and its exports hold the secret&apos;s name, never the password. The address and topic are saved in them.</p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5"><Label htmlFor={`${id}-format`}>What the board sends</Label><select id={`${id}-format`} className={select} value={config.format} onChange={(e) => update({ ...config, format: e.target.value as CaptureDeviceAdapterConfig["format"] })}><option value="auto">Work it out</option><option value="plotter">label:value (Arduino Serial Plotter)</option><option value="csv">Columns</option><option value="jsonl">JSON lines</option><option value="binary">Binary frames</option></select></div>
        <div className="space-y-1.5"><Label htmlFor={`${id}-time`}>Time axis</Label><select id={`${id}-time`} className={select} value={config.time} onChange={(e) => update({ ...config, time: e.target.value as CaptureDeviceAdapterConfig["time"] })}><option value="auto">Work it out</option><option value="device">The board&apos;s clock</option><option value="rate">A fixed rate</option><option value="computer">The computer&apos;s clock</option></select></div>
      </div>
      {config.format === "binary" && (
        <div className="space-y-2">
          <div className="space-y-1.5"><Label htmlFor={`${id}-fields`}>Fields of one frame, in order</Label><Input id={`${id}-fields`} value={config.frameFields ?? ""} onChange={(e) => update({ ...config, frameFields: e.target.value })} placeholder="ms:u32, ax:i16*0.001, ay:i16*0.001" className="font-mono text-xs" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5"><Label htmlFor={`${id}-header`}>Header bytes (hex)</Label><Input id={`${id}-header`} value={config.frameHeader ?? "AA 55"} onChange={(e) => update({ ...config, frameHeader: e.target.value })} className="font-mono text-xs" /></div>
            <div className="space-y-1.5"><Label htmlFor={`${id}-endian`}>Byte order</Label><select id={`${id}-endian`} className={select} value={config.frameLittleEndian === false ? "big" : "little"} onChange={(e) => update({ ...config, frameLittleEndian: e.target.value === "little" })}><option value="little">Little-endian</option><option value="big">Big-endian</option></select></div>
            <div className="space-y-1.5"><Label htmlFor={`${id}-checksum`}>Checksum</Label><select id={`${id}-checksum`} className={select} value={config.frameChecksum ?? "none"} onChange={(e) => update({ ...config, frameChecksum: e.target.value as ChecksumKind })}>{(Object.keys(CHECKSUM_LABELS) as ChecksumKind[]).map((k) => <option key={k} value={k}>{CHECKSUM_LABELS[k]}</option>)}</select></div>
            {config.frameChecksum && config.frameChecksum !== "none" && <div className="space-y-1.5"><Label htmlFor={`${id}-covers`}>Worked out over</Label><select id={`${id}-covers`} className={select} value={config.frameChecksumCovers ?? "fields"} onChange={(e) => update({ ...config, frameChecksumCovers: e.target.value as "fields" | "frame" })}><option value="fields">The fields</option><option value="frame">The header and the fields</option></select></div>}
          </div>
        </div>
      )}
      {config.format === "csv" && <div className="space-y-1.5"><Label htmlFor={`${id}-cols`}>Channel names, in order</Label><Input id={`${id}-cols`} value={config.columns ?? ""} onChange={(e) => update({ ...config, columns: e.target.value })} placeholder="t, ax, ay, az" className="text-xs" /></div>}
      {config.time === "device" && <div className="grid grid-cols-2 gap-3"><div className="space-y-1.5"><Label htmlFor={`${id}-clock`}>Clock channel</Label><Input id={`${id}-clock`} value={config.deviceColumn ?? "ms"} onChange={(e) => update({ ...config, deviceColumn: e.target.value })} /></div><div className="space-y-1.5"><Label htmlFor={`${id}-unit`}>Unit</Label><select id={`${id}-unit`} className={select} value={config.deviceUnit ?? "ms"} onChange={(e) => update({ ...config, deviceUnit: e.target.value as "s" | "ms" | "us" })}><option value="ms">Milliseconds</option><option value="us">Microseconds</option><option value="s">Seconds</option></select></div></div>}
      {config.time === "rate" && <div className="space-y-1.5"><Label htmlFor={`${id}-rate`}>Samples per second</Label><Input id={`${id}-rate`} type="number" min={0.001} value={config.declaredRateHz ?? 100} onChange={(e) => update({ ...config, declaredRateHz: Number(e.target.value) })} /></div>}

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5"><Label htmlFor={`${id}-duration`}>Record for (seconds)</Label><Input id={`${id}-duration`} type="number" min={1} max={21600} value={config.durationSeconds} onChange={(e) => update({ ...config, durationSeconds: Number(e.target.value) })} /></div>
        <div className="space-y-1.5"><Label htmlFor={`${id}-limit`}>At most this many samples</Label><Input id={`${id}-limit`} type="number" min={1} max={1000000} value={config.maxRecords} onChange={(e) => update({ ...config, maxRecords: Number(e.target.value) })} /></div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5"><Label htmlFor={`${id}-session`}>Session name</Label><Input id={`${id}-session`} value={config.session ?? ""} onChange={(e) => update({ ...config, session: e.target.value })} placeholder="pipeline run {date}" className="text-xs" /></div>
        <div className="space-y-1.5"><Label htmlFor={`${id}-label`}>Label every sample (optional)</Label><Input id={`${id}-label`} value={config.label ?? ""} onChange={(e) => update({ ...config, label: e.target.value })} placeholder="walking" className="text-xs" /></div>
      </div>
      <label className="flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5" checked={config.append === true} onChange={(e) => update({ ...config, append: e.target.checked })} /> <span>Add each run as a new session under what the output dataset already holds. Turn off for the output to hold only the latest run (earlier runs stay in its version history).</span></label>

      {problem && <p className="text-xs text-destructive">{problem}</p>}
      <p className="text-xs leading-relaxed text-muted-foreground">Stops at the time or the sample limit. A board that is unplugged part-way keeps what arrived, with a note in the run. The output is a window of time, so it cannot show that readings missing from it should be deleted. A schedule only runs while a Studio tab is open and the board is plugged in.</p>
      <OutputDatasetSection value={config.output} onChange={(output) => update({ ...config, output })} excludeDatasetIds={[]} defaultNameHint="Sensor capture" />
    </>
  );
}
