// The web's lib/api-auth.ts checks a Bearer token against its account database. DLWAY Desktop has one local
// person and no server, so every request is that person's.
export interface AuthenticatedApiUser {
    id: string;
    email: string;
    name: string;
}

export type RequireUserResult = { ok: true; user: AuthenticatedApiUser } | { ok: false; response: Response };

export const LOCAL_USER: AuthenticatedApiUser = { id: 'local-user', email: 'local@dlway.desktop', name: 'You' };

export async function requireUser(_request?: unknown): Promise<RequireUserResult> {
    return { ok: true, user: LOCAL_USER };
}
