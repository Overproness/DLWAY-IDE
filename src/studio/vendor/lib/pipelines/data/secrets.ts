// Secrets a pipeline's steps use (an API key, a bearer token) are kept in this browser, under a name, and a step names the secret: the pipeline, its revisions and anything exported from it hold the name and never the value.
// Nothing here is encryption — the browser's own database keeps the value, as it keeps a saved connection's password-free settings — so the value never leaves this browser and is never part of a file that is shared.
import { kvRead, kvWrite } from "@/lib/governance/kv";

const keyOf = (projectId: string): string => `pipelineSecrets:${projectId}`;
const NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,59}$/;

export const secretNameProblem = (name: string): string | null => (NAME.test(name) ? null : "A secret's name starts with a letter and has letters, numbers, dots, dashes and underscores (at most 60).");

export async function secretNames(projectId: string): Promise<string[]> {
  return Object.keys(await kvRead<Record<string, string>>(keyOf(projectId), {})).sort();
}

export async function readSecret(projectId: string, name: string): Promise<string | undefined> {
  return (await kvRead<Record<string, string>>(keyOf(projectId), {}))[name];
}

export async function writeSecret(projectId: string, name: string, value: string): Promise<void> {
  const problem = secretNameProblem(name);
  if (problem) throw new Error(problem);
  const all = await kvRead<Record<string, string>>(keyOf(projectId), {});
  await kvWrite(keyOf(projectId), { ...all, [name]: value });
}

export async function deleteSecret(projectId: string, name: string): Promise<void> {
  const { [name]: _gone, ...rest } = await kvRead<Record<string, string>>(keyOf(projectId), {});
  void _gone;
  await kvWrite(keyOf(projectId), rest);
}
