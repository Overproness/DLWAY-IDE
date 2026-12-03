// Asking DLWAY's own server something as the signed-in account (the saved Kaggle key, the saved database connections). Used by the
// settings forms of the steps that read from those; the steps themselves ask in lib/pipelines.

export type AccountGet = { ok: true; body: Record<string, unknown> } | { ok: false; message: string };

export async function authorizedGet(url: string): Promise<AccountGet> {
  try {
    const { useAccountStore } = await import("@/lib/account-store");
    const token = await useAccountStore.getState().getValidToken();
    if (!token) return { ok: false, message: "Sign in to DLWAY to use your saved accounts." };
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) return { ok: false, message: typeof body.error === "string" ? body.error : `The server answered ${res.status}.` };
    return { ok: true, body };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
