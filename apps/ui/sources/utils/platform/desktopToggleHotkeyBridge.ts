import { invokeTauri, isTauriDesktop } from '@/utils/platform/tauri';

export const DESKTOP_GET_TOGGLE_HOTKEY_COMMAND = 'desktop_get_toggle_hotkey';
export const DESKTOP_SET_TOGGLE_HOTKEY_COMMAND = 'desktop_set_toggle_hotkey';

/** What the native side reports about the system-wide show/hide shortcut. */
export type DesktopToggleHotkeyStatus = Readonly<{
    /** The saved shortcut; it stays saved while the hotkey is switched off. */
    accelerator: string | null;
    enabled: boolean;
    /** The system refused the saved shortcut (another app may own it). */
    registrationFailed: boolean;
    /** This session lets no app listen for system-wide shortcuts (Wayland). */
    unavailable: boolean;
    /** The saved shortcut could not be read, so none is active until one is set again. */
    persistenceError: boolean;
}>;

export type DesktopToggleHotkeySnapshot =
    | Readonly<{ phase: 'loading' }>
    | Readonly<{ phase: 'failed' }>
    | (Readonly<{ phase: 'ready' }> & DesktopToggleHotkeyStatus);

const LOADING: DesktopToggleHotkeySnapshot = { phase: 'loading' };
const FAILED: DesktopToggleHotkeySnapshot = { phase: 'failed' };

function normalizeStatus(value: unknown): DesktopToggleHotkeyStatus {
    const payload = value as Partial<DesktopToggleHotkeyStatus> | null;
    return {
        accelerator: typeof payload?.accelerator === 'string' && payload.accelerator ? payload.accelerator : null,
        enabled: payload?.enabled === true,
        registrationFailed: payload?.registrationFailed === true,
        unavailable: payload?.unavailable === true,
        persistenceError: payload?.persistenceError === true,
    };
}

const listeners = new Set<() => void>();
let observed: DesktopToggleHotkeySnapshot = LOADING;
let read: Promise<DesktopToggleHotkeySnapshot> | null = null;

export function getDesktopToggleHotkeySnapshot(): DesktopToggleHotkeySnapshot {
    return observed;
}

export function subscribeDesktopToggleHotkey(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
            // A settled status stays for the next time Settings opens; only a failed read is dropped.
            if (observed.phase !== 'ready') observed = LOADING;
            read = null;
        }
    };
}

/** A settled status is always kept; a failure is only worth showing to someone who is looking. */
function publish(next: DesktopToggleHotkeySnapshot): void {
    if (listeners.size === 0 && next.phase !== 'ready') return;
    observed = next;
    for (const listener of listeners) listener();
}

function publishStatus(status: DesktopToggleHotkeyStatus): DesktopToggleHotkeySnapshot {
    const current = observed;
    if (
        current.phase === 'ready'
        && current.accelerator === status.accelerator
        && current.enabled === status.enabled
        && current.registrationFailed === status.registrationFailed
        && current.unavailable === status.unavailable
        && current.persistenceError === status.persistenceError
    ) return current;
    const next: DesktopToggleHotkeySnapshot = { phase: 'ready', ...status };
    publish(next);
    return next;
}

/** Reads the native status once at a time; a failed read is published so the row can offer Retry. */
export async function readDesktopToggleHotkey(): Promise<DesktopToggleHotkeySnapshot> {
    if (!isTauriDesktop()) return LOADING;
    if (observed.phase === 'ready') return observed;
    if (read) return read;

    const request: Promise<DesktopToggleHotkeySnapshot> = invokeTauri<unknown>(DESKTOP_GET_TOGGLE_HOTKEY_COMMAND)
        .then((value) => {
            if (read !== request) return observed;
            read = null;
            return publishStatus(normalizeStatus(value));
        })
        .catch((error: unknown) => {
            console.warn('[desktopToggleHotkeyBridge] Native command rejected', DESKTOP_GET_TOGGLE_HOTKEY_COMMAND, error);
            if (read !== request) return observed;
            read = null;
            publish(FAILED);
            return FAILED;
        });
    read = request;
    return request;
}

/** Rejects when the native side refuses the change; the previous shortcut then stays active. */
export async function setDesktopToggleHotkey(accelerator: string | null, enabled: boolean): Promise<DesktopToggleHotkeyStatus> {
    const status = normalizeStatus(await invokeTauri<unknown>(DESKTOP_SET_TOGGLE_HOTKEY_COMMAND, { accelerator, enabled }));
    // A read still in flight must not replace the status this write returned.
    read = null;
    publishStatus(status);
    return status;
}
