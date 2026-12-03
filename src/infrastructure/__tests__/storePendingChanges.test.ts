import { beforeAll, describe, it, expect, vi } from 'vitest';

class LocalStorageMock {
  private store: Record<string, string> = {};

  clear() {
    this.store = {};
  }

  getItem(key: string) {
    return this.store[key] || null;
  }

  setItem(key: string, value: string) {
    this.store[key] = String(value);
  }

  removeItem(key: string) {
    delete this.store[key];
  }
}

delete (global as any).localStorage;
delete (global as any).window;

const localStorageMock = new LocalStorageMock();
Object.defineProperty(global, 'localStorage', {
  value: localStorageMock,
  writable: true,
  configurable: true
});
Object.defineProperty(global, 'window', {
  value: {
    localStorage: localStorageMock,
    dispatchEvent: () => {},
    CustomEvent: class {},
  },
  writable: true,
  configurable: true
});
global.self = global as any;

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(null),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock('../../terminal', () => ({
  terminalManager: {},
}));

let useStore: any;

beforeAll(async () => {
  const storeModule = await import('../../store');
  useStore = storeModule.useStore;
});

describe('Zustand store: pending changes', () => {
  it('proposePendingChange supports both oldContent and originalContent formats', () => {
    const state = useStore.getState();

    // Clear pending changes
    useStore.setState({ pendingChanges: [] });

    state.proposePendingChange({
      path: '/mock/file.ts',
      oldContent: 'old code',
      newContent: 'new code',
      description: 'Refactor test',
    });

    const pending = useStore.getState().pendingChanges;
    expect(pending.length).toBe(1);
    expect(pending[0].originalContent).toBe('old code');
    expect(pending[0].proposedContent).toBe('new code');
    expect(pending[0].newContent).toBe('new code');
    expect(pending[0].description).toBe('Refactor test');
  });
});
