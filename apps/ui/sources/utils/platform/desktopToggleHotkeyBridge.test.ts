import { afterEach, describe, expect, it, vi } from 'vitest';

function installHost(invoke: (command: string) => Promise<unknown>) {
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
}

async function loadBridge() {
    vi.resetModules();
    return import('./desktopToggleHotkeyBridge');
}

describe('desktopToggleHotkeyBridge', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('keeps the last known status while no screen observes it, so reopening does not flash a loading state', async () => {
        installHost(async () => ({ accelerator: 'Alt+Space', enabled: true }));
        const bridge = await loadBridge();
        const unsubscribe = bridge.subscribeDesktopToggleHotkey(() => {});
        await bridge.readDesktopToggleHotkey();

        unsubscribe();

        expect(bridge.getDesktopToggleHotkeySnapshot()).toMatchObject({ phase: 'ready', accelerator: 'Alt+Space', enabled: true });
    });

    it('forgets a failed read once nobody observes it, so reopening tries again', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        installHost(async () => { throw new Error('native read failed'); });
        const bridge = await loadBridge();
        const unsubscribe = bridge.subscribeDesktopToggleHotkey(() => {});
        await bridge.readDesktopToggleHotkey();
        expect(bridge.getDesktopToggleHotkeySnapshot().phase).toBe('failed');

        unsubscribe();

        expect(bridge.getDesktopToggleHotkeySnapshot().phase).toBe('loading');
    });

    it('keeps a status that was saved after the screen closed', async () => {
        let release: (value: unknown) => void = () => {};
        installHost((command) => command === 'desktop_set_toggle_hotkey'
            ? new Promise((resolve) => { release = resolve; })
            : Promise.resolve({ accelerator: null, enabled: false }));
        const bridge = await loadBridge();
        const unsubscribe = bridge.subscribeDesktopToggleHotkey(() => {});
        await bridge.readDesktopToggleHotkey();

        const saving = bridge.setDesktopToggleHotkey('Alt+Space', true);
        unsubscribe();
        release({ accelerator: 'Alt+Space', enabled: true });
        await saving;

        expect(bridge.getDesktopToggleHotkeySnapshot()).toMatchObject({ phase: 'ready', accelerator: 'Alt+Space', enabled: true });
    });
});
