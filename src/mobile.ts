let initialized = false;

export function initMobile(): void {
    if (initialized || typeof window === 'undefined') return;
    initialized = true;
    window.dispatchEvent(new CustomEvent('mobile:initialized'));
}
