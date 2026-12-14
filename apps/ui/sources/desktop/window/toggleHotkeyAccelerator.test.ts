import { describe, expect, it } from 'vitest';

import {
    acceleratorFromBinding,
    bindingFromAccelerator,
    formatToggleHotkeyLabel,
} from './toggleHotkeyAccelerator';

describe('acceleratorFromBinding', () => {
    it('turns an app shortcut binding into the native accelerator, modifiers first', () => {
        expect(acceleratorFromBinding('Alt+Space', 'windows')).toBe('Alt+Space');
        expect(acceleratorFromBinding('Mod+Alt+Space', 'macos')).toBe('Alt+Super+Space');
        expect(acceleratorFromBinding('Mod+Shift+H', 'windows')).toBe('Ctrl+Shift+H');
        expect(acceleratorFromBinding('Cmd+Ctrl+7', 'linux')).toBe('Ctrl+Super+7');
        expect(acceleratorFromBinding('ctrl+f12', 'linux')).toBe('Ctrl+F12');
        expect(acceleratorFromBinding('Alt+ArrowUp', 'macos')).toBe('Alt+ArrowUp');
    });

    it('refuses what would hijack ordinary typing or the native parser cannot read', () => {
        expect(acceleratorFromBinding('K', 'windows')).toBeNull();
        expect(acceleratorFromBinding('Shift+K', 'windows')).toBeNull();
        expect(acceleratorFromBinding('Alt', 'windows')).toBeNull();
        expect(acceleratorFromBinding('', 'windows')).toBeNull();
        expect(acceleratorFromBinding('Alt+Banana', 'windows')).toBeNull();
        expect(acceleratorFromBinding('Ctrl+Slash', 'windows')).toBeNull();
    });
});

describe('bindingFromAccelerator', () => {
    it('gives the shortcut prompt the saved accelerator in the app binding form', () => {
        expect(bindingFromAccelerator('Alt+Super+Space')).toBe('Alt+Cmd+Space');
        expect(bindingFromAccelerator('Ctrl+Shift+H')).toBe('Ctrl+Shift+H');
    });
});

describe('formatToggleHotkeyLabel', () => {
    it('names the super key after the platform', () => {
        expect(formatToggleHotkeyLabel('Ctrl+Super+H', 'macos')).toBe('Ctrl+Cmd+H');
        expect(formatToggleHotkeyLabel('Ctrl+Super+H', 'windows')).toBe('Ctrl+Win+H');
    });
});
