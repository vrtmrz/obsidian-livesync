import { $msg } from "@/common/translation";
import type { DeviceSyncPreparationView } from "@/serviceFeatures/coordinatedGC";
import { LOG_LEVEL_NOTICE, Logger } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import { Setting, type ToggleComponent } from "@/deps.ts";

type BackgroundPreparation = Pick<
    DeviceSyncPreparationView,
    "getBackgroundPreparationEnabled" | "setBackgroundPreparationEnabled"
>;

async function loadBackgroundPreference(toggle: ToggleComponent, preparation: BackgroundPreparation): Promise<void> {
    toggle.setDisabled(true);
    try {
        let enabled = await preparation.getBackgroundPreparationEnabled();
        toggle.setValue(enabled);
        toggle.onChange(async (value) => {
            if (value === enabled) {
                return;
            }
            toggle.setDisabled(true);
            try {
                await preparation.setBackgroundPreparationEnabled(value);
                enabled = value;
            } catch {
                toggle.setValue(enabled);
                Logger($msg("Could not save the background garbage collection preference."), LOG_LEVEL_NOTICE);
            } finally {
                toggle.setDisabled(false);
            }
        });
        toggle.setDisabled(false);
    } catch {
        Logger($msg("Could not read the background garbage collection preference."), LOG_LEVEL_NOTICE);
    }
}

export function showCoordinatedGcBackgroundSetting(parent: HTMLElement, preparation: BackgroundPreparation): void {
    new Setting(parent)
        .setName($msg("Prepare for garbage collection in the background"))
        .setDesc($msg("Prepare local observations and exchange Device Sync Summaries for this Vault on this device."))
        .addToggle((toggle) => {
            void loadBackgroundPreference(toggle, preparation);
        });
}
