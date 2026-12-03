// The web rate-limits its shared server. A person's own computer has nothing to protect from themselves.
export function rateLimit(_key: string, _limit: number, _windowMs: number): boolean {
    return true;
}

export function clientIp(_request?: unknown): string {
    return '127.0.0.1';
}
