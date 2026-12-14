import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { showKeyboardShortcutCapturePrompt } from '@/components/settings/keyboard/showKeyboardShortcutCapturePrompt';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import {
    acceleratorFromBinding,
    bindingFromAccelerator,
    formatToggleHotkeyLabel,
    superKeyName,
} from '@/desktop/window/toggleHotkeyAccelerator';
import { useDesktopToggleHotkey } from '@/hooks/ui/useDesktopToggleHotkey';
import { resolveKeyboardPlatform } from '@/keyboard/runtime';
import { Modal } from '@/modal';
import { t } from '@/text';
import { readDesktopToggleHotkey, setDesktopToggleHotkey } from '@/utils/platform/desktopToggleHotkeyBridge';
import { isTauriDesktop } from '@/utils/platform/tauri';

/** The system-wide shortcut that shows Happier in front or hides it (desktop shell only). */
export function DesktopToggleHotkeySetting() {
    const { theme } = useUnistyles();
    const status = useDesktopToggleHotkey();
    const platform = React.useMemo(() => resolveKeyboardPlatform(), []);
    const [writing, setWriting] = React.useState(false);
    const [failed, setFailed] = React.useState(false);

    /** Whether the native side accepted the change; a refusal keeps the previous shortcut active. */
    const save = React.useCallback(async (accelerator: string | null, enabled: boolean) => {
        setWriting(true);
        setFailed(false);
        try {
            await setDesktopToggleHotkey(accelerator, enabled);
            return true;
        } catch {
            setFailed(true);
            return false;
        } finally {
            setWriting(false);
        }
    }, []);

    /** Asks for a shortcut; `null` means the person backed out or gave one that cannot work. */
    const askForAccelerator = React.useCallback(async (current: string | null) => {
        const binding = await showKeyboardShortcutCapturePrompt({
            title: t('settingsDesktop.toggleHotkeyTitle'),
            message: t('settingsDesktop.toggleHotkeyPromptMessage', { superKey: superKeyName(platform) }),
            defaultValue: current ? bindingFromAccelerator(current) : '',
            placeholder: t('settingsKeyboard.setShortcutPromptPlaceholder'),
            platform,
        });
        if (!binding) return null;
        const accelerator = acceleratorFromBinding(binding, platform);
        if (accelerator == null) {
            await Modal.alertAsync(
                t('settingsDesktop.toggleHotkeyInvalidTitle'),
                t('settingsDesktop.toggleHotkeyInvalidMessage'),
            );
        }
        return accelerator;
    }, [platform]);

    if (!isTauriDesktop()) return null;

    const groupTitle = t('settingsDesktop.toggleHotkeyGroupTitle');

    if (status.phase === 'failed') {
        return (
            <ItemGroup title={groupTitle}>
                <Item
                    testID="settings-desktop-toggle-hotkey"
                    title={t('settingsDesktop.toggleHotkeyLoadFailed')}
                    detail={t('common.retry')}
                    onPress={() => { void readDesktopToggleHotkey(); }}
                    showChevron={false}
                />
            </ItemGroup>
        );
    }

    const ready = status.phase === 'ready' ? status : null;
    const blocked = !ready || ready.unavailable || writing;
    const subtitleKey = failed
        ? 'settingsDesktop.toggleHotkeyChangeFailed'
        : ready?.unavailable
            ? 'settingsDesktop.toggleHotkeyUnsupported'
            : ready?.persistenceError
                ? 'settingsDesktop.toggleHotkeyPersistenceFailed'
                : ready?.registrationFailed
                    ? 'settingsDesktop.toggleHotkeyUnavailable'
                    : null;

    const setEnabled = async (enabled: boolean) => {
        if (!ready) return;
        if (!enabled) {
            await save(ready.accelerator, false);
            return;
        }
        if (ready.accelerator && await save(ready.accelerator, true)) return;
        // No shortcut yet, or the saved one is refused (another app may own it now): ask for one.
        // Backing out leaves the hotkey off.
        const accelerator = await askForAccelerator(ready.accelerator);
        if (accelerator) await save(accelerator, true);
    };

    const changeShortcut = async () => {
        if (!ready) return;
        const accelerator = await askForAccelerator(ready.accelerator);
        if (accelerator) await save(accelerator, ready.enabled);
    };

    return (
        <ItemGroup title={groupTitle} footer={t('settingsDesktop.toggleHotkeyGroupFooter')}>
            <Item
                testID="settings-desktop-toggle-hotkey-enabled"
                title={t('settingsDesktop.toggleHotkeyTitle')}
                subtitle={subtitleKey ? t(subtitleKey) : t('settingsDesktop.toggleHotkeySubtitle')}
                icon={<Icon name="eye" size={29} color={theme.colors.accent.green} />}
                rightElement={(
                    <Switch
                        testID="settings-desktop-toggle-hotkey-switch"
                        accessibilityLabel={t('settingsDesktop.toggleHotkeyTitle')}
                        value={ready?.enabled === true}
                        disabled={blocked}
                        onValueChange={(value) => { void setEnabled(value); }}
                    />
                )}
                showChevron={false}
            />
            <Item
                testID="settings-desktop-toggle-hotkey"
                title={t('settingsDesktop.toggleHotkeyShortcutTitle')}
                icon={<Icon name="key" size={29} color={theme.colors.accent.purple} />}
                detail={ready?.accelerator
                    ? formatToggleHotkeyLabel(ready.accelerator, platform)
                    : ready ? t('settingsDesktop.toggleHotkeyNotSet') : undefined}
                disabled={blocked || !ready?.enabled}
                onPress={() => { void changeShortcut(); }}
                showChevron={false}
            />
        </ItemGroup>
    );
}
