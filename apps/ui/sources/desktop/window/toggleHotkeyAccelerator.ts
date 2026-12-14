import {
    formatKeybindingLabel,
    parseKeybindingRule,
    resolveModModifier,
} from '@/keyboard/bindings';
import type { KeyboardPlatform } from '@/keyboard/types';

/** The keys the native shortcut parser reads that an app binding can also name. */
const NAMED_KEYS = new Set(['Space', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

function nativeKeyName(parsed: ReturnType<typeof parseKeybindingRule>): string | null {
    const code = parsed.code ?? '';
    const letter = /^Key([A-Z])$/.exec(code);
    if (letter) return letter[1];
    const digit = /^Digit([0-9])$/.exec(code);
    if (digit) return digit[1];
    if (NAMED_KEYS.has(code)) return code;
    const functionKey = /^F([1-9]|1[0-9]|2[0-4])$/i.exec(parsed.key ?? '');
    return functionKey ? `F${functionKey[1]}` : null;
}

/**
 * The native accelerator (`Alt+Super+Space`) for a shortcut binding the keyboard settings already
 * parse (`Mod+Alt+Space`); null when it is not a usable global shortcut. It needs Ctrl, Alt or the
 * super key and a key the native parser reads: a bare or Shift-only key would take over typing.
 */
export function acceleratorFromBinding(binding: string, platform: KeyboardPlatform): string | null {
    const parsed = parseKeybindingRule(binding);
    const mod = parsed.mod ? resolveModModifier(platform) : null;
    const ctrl = parsed.ctrl === true || mod === 'ctrl';
    const meta = parsed.meta === true || mod === 'meta';
    const alt = parsed.alt === true;
    if (!ctrl && !alt && !meta) return null;
    const key = nativeKeyName(parsed);
    if (!key) return null;
    return [ctrl && 'Ctrl', alt && 'Alt', parsed.shift === true && 'Shift', meta && 'Super', key]
        .filter(Boolean)
        .join('+');
}

/** The saved accelerator in binding form, to prefill the shortcut prompt. */
export function bindingFromAccelerator(accelerator: string): string {
    return accelerator.replace(/\bSuper\b/, 'Cmd');
}

/** What the keyboard calls the super key: Cmd on a Mac, Win elsewhere. */
export function superKeyName(platform: KeyboardPlatform): string {
    return platform === 'macos' || platform === 'ios' ? 'Cmd' : 'Win';
}

/** The saved accelerator as the keyboard names it. */
export function formatToggleHotkeyLabel(accelerator: string, platform: KeyboardPlatform): string {
    const label = formatKeybindingLabel(parseKeybindingRule(bindingFromAccelerator(accelerator)), platform);
    return label.replace(/\bCmd\b/, superKeyName(platform));
}
