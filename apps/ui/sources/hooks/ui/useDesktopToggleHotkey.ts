import * as React from 'react';

import {
    getDesktopToggleHotkeySnapshot,
    readDesktopToggleHotkey,
    subscribeDesktopToggleHotkey,
} from '@/utils/platform/desktopToggleHotkeyBridge';

/** Observes the native owner; this is a projection, never a persisted UI preference. */
export function useDesktopToggleHotkey(): ReturnType<typeof getDesktopToggleHotkeySnapshot> {
    const snapshot = React.useSyncExternalStore(
        subscribeDesktopToggleHotkey,
        getDesktopToggleHotkeySnapshot,
        getDesktopToggleHotkeySnapshot,
    );
    React.useEffect(() => {
        void readDesktopToggleHotkey();
    }, []);
    return snapshot;
}
