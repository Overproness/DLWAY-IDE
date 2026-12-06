import { z } from "zod";
import { PROVIDER_IDS, PROVIDERS, type ProviderId } from "./providers/registry";
import { getCredential, setCredential, deleteCredential } from "./credentials";
import type { AISettings } from "@/lib/account-store";
const KEY = "studio:ai:v2";
export const PROVIDER_SETTINGS_KEY = KEY;
/** The result of asking a connection's model to read a test image: what was tested (a change of model or address makes the result stale) and whether it could. */
const imageInputSchema = z.object({ ok: z.boolean(), at: z.number(), model: z.string(), endpoint: z.string(), message: z.string().max(300).optional() }).strict();
const profileSchema = z.object({ id: z.string(), name: z.string(), provider: z.enum(PROVIDER_IDS), endpoint: z.string(), model: z.string(), credentialRef: z.string(), rememberKey: z.boolean(), testedAt: z.number().nullable(), imageInput: imageInputSchema.optional() }).strict();
const settingsSchema = z.object({ version: z.literal(2), profiles: z.array(profileSchema).min(1), activeProfileId: z.string(), preferences: z.record(z.string(), z.unknown()), research: z.object({ inheritCopilot: z.literal(true), maxRequests: z.number().int().positive(), maxTokens: z.number().int().positive(), shareImages: z.boolean() }).strict() }).strict();
export type ProviderProfile = z.infer<typeof profileSchema>;
export type ImageInputStatus = "untested" | "ok" | "failed";
/** Whether this connection's model has been shown to read images. A result only counts for the model and address it was made with. */
export function imageInputStatus(profile: ProviderProfile | undefined): ImageInputStatus {
  const result = profile?.imageInput;
  if (!profile || !result || result.model !== profile.model || result.endpoint !== profile.endpoint) return "untested";
  return result.ok ? "ok" : "failed";
}
/** The connection Research and Copilot are using right now. */
export function activeProviderProfile(settings: AISettingsV2 | null = readProviderSettings()): ProviderProfile | undefined {
  return settings ? (settings.profiles.find(p => p.id === settings.activeProfileId) ?? settings.profiles[0]) : undefined;
}
/**
 * The name to show for the connection in use. A connection somebody named, or the desktop app named ("Ollama (this computer)"), shows by that name; one still
 * called by the name made for it ("OpenAI connection", "Default connection", "Previous Copilot connection 2") shows by its provider, `fallback`.
 */
export function connectionLabel(profile: ProviderProfile | undefined, fallback: string): string {
  const name = profile?.name.trim();
  return !name || / connection(?: \d+)?$/i.test(name) ? fallback : name;
}
export type AISettingsV2 = z.infer<typeof settingsSchema>;
export function readProviderSettings(): AISettingsV2 | null {
  if (typeof localStorage === "undefined") return null;
  try { return settingsSchema.parse(JSON.parse(localStorage.getItem(KEY) ?? "null")); } catch { return null; }
}
export function writeProviderSettings(settings: AISettingsV2): void {
  const valid = settingsSchema.parse(settings);
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(KEY, JSON.stringify(valid));
  if (!readProviderSettings()) throw new Error("Provider settings could not be saved.");
  window.dispatchEvent(new CustomEvent("studio:aiSettingsChanged"));
}
function nonSecretPreferences(settings: AISettings): Record<string, unknown> {
  const preferences = { ...settings } as Record<string, unknown>;
  for (const key of ["apiKey", "provider", "baseUrl", "model", "profileId", "rememberKey"]) delete preferences[key];
  return preferences;
}
export function migrateProviderSettings(legacy: AISettings): AISettingsV2 {
  const existing = readProviderSettings(); if (existing) return existing;
  const remembered = typeof localStorage !== 'undefined' && localStorage.getItem('studio:ai') !== null;
  const profile: ProviderProfile = { id: "previous-copilot", name: remembered ? "Previous Copilot connection" : "Default connection", provider: legacy.provider, endpoint: legacy.provider === "anthropic" ? PROVIDERS.anthropic.endpoint : legacy.baseUrl, model: legacy.model, credentialRef: "previous-copilot", rememberKey: remembered, testedAt: null };
  const settings: AISettingsV2 = { version: 2, profiles: [profile], activeProfileId: profile.id, preferences: nonSecretPreferences(legacy), research: { inheritCopilot: true, maxRequests: 60, maxTokens: 250000, shareImages: false } };
  // A corrupt newer record stays available for recovery; a read must never replace it.
  if (typeof localStorage !== 'undefined' && localStorage.getItem(KEY) !== null) return settings;
  setCredential(profile.credentialRef, legacy.apiKey, remembered);
  writeProviderSettings(settings);
  if (typeof localStorage !== "undefined" && getCredential(profile.credentialRef) === legacy.apiKey) localStorage.removeItem("studio:ai");
  return settings;
}
export function resolveProviderSettings(fallback: AISettings, legacy: AISettings): AISettings {
  const settings = readProviderSettings() ?? (typeof localStorage === "undefined" ? null : migrateProviderSettings(legacy));
  if (!settings) return legacy;
  const profile = settings.profiles.find(p => p.id === settings.activeProfileId) ?? settings.profiles[0];
  return { ...fallback, ...settings.preferences, provider: profile.provider, baseUrl: profile.endpoint, model: profile.model, apiKey: getCredential(profile.credentialRef), profileId: profile.id, rememberKey: profile.rememberKey };
}
export function saveProviderFacade(settings: AISettings): void {
  const current = readProviderSettings() ?? migrateProviderSettings(settings);
  const profile = current.profiles.find(p => p.id === (settings.profileId ?? current.activeProfileId)) ?? current.profiles[0];
  const next = { ...profile, provider: settings.provider, endpoint: settings.baseUrl, model: settings.model, rememberKey: settings.rememberKey ?? profile.rememberKey };
  setCredential(next.credentialRef, settings.apiKey, next.rememberKey);
  writeProviderSettings({ ...current, activeProfileId: next.id, profiles: current.profiles.map(p => p.id === next.id ? next : p), preferences: nonSecretPreferences(settings) });
}
/** Whether page images may be sent to the connection's model for reading. Off until a person turns it on. */
export function setShareImages(value: boolean): void {
  const current = readProviderSettings(); if (!current) throw new Error("Open provider settings first.");
  writeProviderSettings({ ...current, research: { ...current.research, shareImages: value } });
}
/** Records the outcome of a test image on a connection. */
export function recordImageInputTest(profileId: string, outcome: { ok: boolean; message?: string; model?: string; endpoint?: string }): void {
  const current = readProviderSettings(); const profile = current?.profiles.find(p => p.id === profileId);
  if (!current || !profile) return;
  // What was tested, which is not always what is saved yet: a model typed in the form is tested before it is saved.
  const imageInput = { ok: outcome.ok, at: Date.now(), model: outcome.model ?? profile.model, endpoint: outcome.endpoint ?? profile.endpoint, ...(outcome.message ? { message: outcome.message.slice(0, 300) } : {}) };
  writeProviderSettings({ ...current, profiles: current.profiles.map(p => p.id === profileId ? { ...p, imageInput } : p) });
}
/** "Anthropic connection", then "Anthropic connection 2", 3, … — so two connections are never told apart only by position. */
export function uniqueConnectionName(base: string, existing: readonly string[]): string {
  if (!existing.includes(base)) return base;
  for (let n = 2; ; n++) { const candidate = `${base} ${n}`; if (!existing.includes(candidate)) return candidate; }
}
export function createProviderProfile(provider: ProviderId): ProviderProfile {
  const current = readProviderSettings(); if (!current) throw new Error("Open provider settings first.");
  const id = crypto.randomUUID(); const profile: ProviderProfile = { id, name: uniqueConnectionName(`${PROVIDERS[provider].label} connection`, current.profiles.map(p => p.name)), provider, endpoint: PROVIDERS[provider].endpoint, model: "", credentialRef: id, rememberKey: false, testedAt: null };
  writeProviderSettings({ ...current, activeProfileId: id, profiles: [...current.profiles, profile] }); return profile;
}
export function selectProviderProfile(id: string): void { const current = readProviderSettings(); if (!current?.profiles.some(p => p.id === id)) throw new Error("Unknown connection."); writeProviderSettings({ ...current, activeProfileId: id }); }
export function removeProviderProfile(id: string): void { const current = readProviderSettings(); if (!current || current.profiles.length < 2) throw new Error("Keep at least one connection."); const profile = current.profiles.find(p => p.id === id); const profiles = current.profiles.filter(p => p.id !== id); writeProviderSettings({ ...current, profiles, activeProfileId: current.activeProfileId === id ? profiles[0].id : current.activeProfileId }); if (profile && !profiles.some(p => p.credentialRef === profile.credentialRef)) deleteCredential(profile.credentialRef); }

/** Renames a connection. An empty name is ignored, and a name another connection has gets a number. */
export function renameProviderProfile(id: string, name: string): void {
  const current = readProviderSettings(); const trimmed = name.trim().slice(0, 80);
  if (!current || !trimmed || !current.profiles.some(p => p.id === id)) return;
  if (current.profiles.find(p => p.id === id)?.name === trimmed) return;
  const others = current.profiles.filter(p => p.id !== id).map(p => p.name);
  writeProviderSettings({ ...current, profiles: current.profiles.map(p => p.id === id ? { ...p, name: uniqueConnectionName(trimmed, others) } : p) });
}
/** Clears a connection's key and model but keeps the connection: what "remove" means for the last one, since at least one must exist. */
export function resetProviderProfile(id: string): void {
  const current = readProviderSettings(); const profile = current?.profiles.find(p => p.id === id);
  if (!current || !profile) return;
  deleteCredential(profile.credentialRef);
  writeProviderSettings({ ...current, profiles: current.profiles.map(p => p.id === id ? { ...p, endpoint: PROVIDERS[p.provider].endpoint, model: "", rememberKey: false, testedAt: null } : p) });
}
