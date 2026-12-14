import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderSettingsView } from '@/dev/testkit/harness/settingsViewHarness';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';

function createPassthroughComponentMock(tag: string) {
    return (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement(tag, props, props.children);
}

installSettingsViewCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key: string) => key });
    },
});

vi.mock('@/components/settings/keyboard/showKeyboardShortcutCapturePrompt', () => ({
    showKeyboardShortcutCapturePrompt: vi.fn(async () => null),
}));

// The keyboard platform is read from the environment; the shortcut spellings below assume Windows.
vi.mock('@/keyboard/runtime', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/keyboard/runtime')>()),
    resolveKeyboardPlatform: () => 'windows' as const,
}));

vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: createPassthroughComponentMock('ItemGroup'),
}));

vi.mock('@/components/ui/lists/Item', () => ({
    Item: createPassthroughComponentMock('Item'),
}));

vi.mock('@/components/ui/forms/Switch', () => ({
    Switch: createPassthroughComponentMock('Switch'),
}));

type HotkeyStatus = {
    accelerator: string | null;
    enabled?: boolean;
    registrationFailed?: boolean;
    unavailable?: boolean;
    persistenceError?: boolean;
};

type SavedHotkey = { accelerator: string | null; enabled: boolean };

function installHotkeyHost(initial: HotkeyStatus, options: { rejectSet?: boolean; refuse?: string[]; failReads?: number } = {}) {
    const saved: SavedHotkey[] = [];
    let status = { enabled: true, ...initial };
    let failReads = options.failReads ?? 0;
    vi.stubGlobal('__TAURI_INTERNALS__', {
        invoke: async (command: string, args?: SavedHotkey) => {
            if (command === 'desktop_get_toggle_hotkey') {
                if (failReads > 0) {
                    failReads -= 1;
                    throw new Error('native read failed');
                }
                return status;
            }
            if (command === 'desktop_set_toggle_hotkey') {
                if (options.rejectSet || options.refuse?.includes(args?.accelerator ?? '')) throw new Error('shortcut is taken');
                const next = { accelerator: args?.accelerator ?? null, enabled: args?.enabled === true };
                saved.push(next);
                status = { ...status, ...next };
                return status;
            }
            throw new Error(`Unexpected command: ${command}`);
        },
    });
    return { saved };
}

async function renderGroup() {
    vi.resetModules();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { DesktopToggleHotkeySetting } = await import('./DesktopToggleHotkeySetting');
    return renderSettingsView(<DesktopToggleHotkeySetting />);
}

async function answerPromptWith(answer: string | null) {
    const { showKeyboardShortcutCapturePrompt } = await import('@/components/settings/keyboard/showKeyboardShortcutCapturePrompt');
    vi.mocked(showKeyboardShortcutCapturePrompt).mockResolvedValueOnce(answer);
    return vi.mocked(showKeyboardShortcutCapturePrompt);
}

type Screen = Awaited<ReturnType<typeof renderGroup>>;
const shortcutRow = (screen: Screen) => screen.findRow('settings-desktop-toggle-hotkey');
const enableRow = (screen: Screen) => screen.findRow('settings-desktop-toggle-hotkey-enabled');
const flipSwitch = async (screen: Screen, value: boolean) => {
    await act(async () => {
        await enableRow(screen)?.props.rightElement.props.onValueChange(value);
    });
};

describe('DesktopToggleHotkeySetting', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('renders nothing outside the desktop shell', async () => {
        const screen = await renderGroup();

        expect(enableRow(screen)).toBeNull();
        expect(shortcutRow(screen)).toBeNull();
    });

    it('shows the saved shortcut, or that none is set', async () => {
        installHotkeyHost({ accelerator: 'Ctrl+Shift+H' });
        expect(shortcutRow(await renderGroup())?.props.detail).toBe('Ctrl+Shift+H');

        installHotkeyHost({ accelerator: null, enabled: false });
        expect(shortcutRow(await renderGroup())?.props.detail).toBe('settingsDesktop.toggleHotkeyNotSet');
    });

    it('disables the shortcut row while the hotkey is off, but still shows the saved shortcut', async () => {
        installHotkeyHost({ accelerator: 'Alt+Space', enabled: false });
        const off = shortcutRow(await renderGroup());
        expect(off?.props.disabled).toBe(true);
        expect(off?.props.detail).toBe('Alt+Space');

        installHotkeyHost({ accelerator: 'Alt+Space', enabled: true });
        expect(shortcutRow(await renderGroup())?.props.disabled).toBe(false);
    });

    it('switches off without losing the shortcut, and back on without asking again', async () => {
        const host = installHotkeyHost({ accelerator: 'Alt+Space' });
        const screen = await renderGroup();
        const prompt = await answerPromptWith(null);

        await flipSwitch(screen, false);
        await flipSwitch(screen, true);

        expect(host.saved).toEqual([
            { accelerator: 'Alt+Space', enabled: false },
            { accelerator: 'Alt+Space', enabled: true },
        ]);
        expect(prompt).not.toHaveBeenCalled();
    });

    it('asks for a shortcut when switched on without one, and stays off if the person backs out', async () => {
        const host = installHotkeyHost({ accelerator: null, enabled: false });
        const screen = await renderGroup();

        await answerPromptWith(null);
        await flipSwitch(screen, true);
        expect(host.saved).toEqual([]);
        expect(enableRow(screen)?.props.rightElement.props.value).toBe(false);

        await answerPromptWith('Ctrl+Alt+H');
        await flipSwitch(screen, true);
        expect(host.saved).toEqual([{ accelerator: 'Ctrl+Alt+H', enabled: true }]);
    });

    it('asks for another shortcut when the saved one is refused on switching on', async () => {
        const host = installHotkeyHost({ accelerator: 'Alt+Space', enabled: false }, { refuse: ['Alt+Space'] });
        const screen = await renderGroup();
        const prompt = await answerPromptWith('Ctrl+Alt+H');

        await flipSwitch(screen, true);

        expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ defaultValue: 'Alt+Space' }));
        expect(host.saved).toEqual([{ accelerator: 'Ctrl+Alt+H', enabled: true }]);
        expect(enableRow(screen)?.props.rightElement.props.value).toBe(true);
    });

    it('saves the shortcut the person enters and starts the prompt from the saved one', async () => {
        const host = installHotkeyHost({ accelerator: 'Alt+Super+Space' });
        const screen = await renderGroup();
        const prompt = await answerPromptWith('Mod+Shift+K');

        await screen.pressByTestIdAsync('settings-desktop-toggle-hotkey');

        expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ defaultValue: 'Alt+Cmd+Space' }));
        expect(host.saved).toEqual([{ accelerator: 'Ctrl+Shift+K', enabled: true }]);
    });

    it('changes nothing when the person cancels or leaves the prompt empty', async () => {
        const host = installHotkeyHost({ accelerator: 'Alt+Space' });
        const screen = await renderGroup();

        await answerPromptWith(null);
        await screen.pressByTestIdAsync('settings-desktop-toggle-hotkey');
        await answerPromptWith('');
        await screen.pressByTestIdAsync('settings-desktop-toggle-hotkey');

        expect(host.saved).toEqual([]);
    });

    it('explains a combination that cannot be a system-wide shortcut instead of ignoring it', async () => {
        const host = installHotkeyHost({ accelerator: 'Alt+Space' });
        const screen = await renderGroup();
        const { Modal } = await import('@/modal');
        await answerPromptWith('K');

        await screen.pressByTestIdAsync('settings-desktop-toggle-hotkey');

        expect(host.saved).toEqual([]);
        expect(Modal.alertAsync).toHaveBeenCalledWith(
            'settingsDesktop.toggleHotkeyInvalidTitle',
            'settingsDesktop.toggleHotkeyInvalidMessage',
        );
    });

    it('says why the shortcut is not working', async () => {
        installHotkeyHost({ accelerator: 'Alt+Space', registrationFailed: true });
        expect(enableRow(await renderGroup())?.props.subtitle).toBe('settingsDesktop.toggleHotkeyUnavailable');

        installHotkeyHost({ accelerator: null, persistenceError: true });
        expect(enableRow(await renderGroup())?.props.subtitle).toBe('settingsDesktop.toggleHotkeyPersistenceFailed');

        installHotkeyHost({ accelerator: null, unavailable: true });
        const unsupported = await renderGroup();
        expect(enableRow(unsupported)?.props.subtitle).toBe('settingsDesktop.toggleHotkeyUnsupported');
        expect(enableRow(unsupported)?.props.rightElement.props.disabled).toBe(true);
        expect(shortcutRow(unsupported)?.props.disabled).toBe(true);
    });

    it('reports a change the native side refused and keeps showing the working shortcut', async () => {
        installHotkeyHost({ accelerator: 'Alt+Space' }, { rejectSet: true });
        const screen = await renderGroup();
        await answerPromptWith('Ctrl+Space');

        await screen.pressByTestIdAsync('settings-desktop-toggle-hotkey');

        expect(enableRow(screen)?.props.subtitle).toBe('settingsDesktop.toggleHotkeyChangeFailed');
        expect(shortcutRow(screen)?.props.detail).toBe('Alt+Space');
    });

    it('lets the person retry a failed read without reopening Settings', async () => {
        installHotkeyHost({ accelerator: 'Alt+Space' }, { failReads: 1 });
        const screen = await renderGroup();
        expect(shortcutRow(screen)?.props.title).toBe('settingsDesktop.toggleHotkeyLoadFailed');

        await screen.pressByTestIdAsync('settings-desktop-toggle-hotkey');

        expect(shortcutRow(screen)?.props.detail).toBe('Alt+Space');
    });
});
