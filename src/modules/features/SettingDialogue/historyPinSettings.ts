import { $msg } from "@/common/translation";
import type { DeviceSyncPreparationView } from "@/serviceFeatures/coordinatedGC";
import { LOG_LEVEL_NOTICE, Logger } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import { LiveSyncSetting as Setting } from "./LiveSyncSetting";

type PinPreferences = Pick<
    DeviceSyncPreparationView,
    "getHistoryPinSettings" | "setHistoryPinSettings" | "clearHistoryPins"
>;

export async function showHistoryPinSettings(
    parent: HTMLElement,
    preferences: PinPreferences,
    advanced: boolean,
    confirmClear: () => Promise<boolean>
) {
    const current = { ...(await preferences.getHistoryPinSettings()) };
    const onFailure = () => Logger($msg("Could not update this device's history Pins."), LOG_LEVEL_NOTICE);
    new Setting(parent)
        .setName($msg("History Pin interval"))
        .setDesc(
            $msg(
                "Keep a point in the file history when this device observes a change. Older points are kept further apart."
            )
        )
        .addDropdown((dropdown) =>
            dropdown
                .addOption("10", $msg("Standard (10 minutes)"))
                .addOption("60", $msg("Longer interval (1 hour)"))
                .setValue(String(current.intervalMinutes))
                .onChange(async (value) => {
                    dropdown.setDisabled(true);
                    const intervalMinutes = value === "60" ? 60 : 10;
                    try {
                        await preferences.setHistoryPinSettings({ intervalMinutes });
                        current.intervalMinutes = intervalMinutes;
                    } catch {
                        dropdown.setValue(String(current.intervalMinutes));
                        onFailure();
                    } finally {
                        dropdown.setDisabled(false);
                    }
                })
        );
    if (advanced) {
        new Setting(parent).setName($msg("Maximum history Pins on this device")).addText((text) => {
            const input = text.inputEl;
            input.type = "number";
            input.min = "1";
            input.step = "1";
            text.setValue(String(current.maxPins));
            const saveMaximum = async () => {
                const maxPins = input.valueAsNumber;
                if (!Number.isSafeInteger(maxPins) || maxPins < 1) {
                    text.setValue(String(current.maxPins));
                    return;
                }
                text.setDisabled(true);
                try {
                    await preferences.setHistoryPinSettings({ maxPins });
                    current.maxPins = maxPins;
                } catch {
                    text.setValue(String(current.maxPins));
                    onFailure();
                } finally {
                    text.setDisabled(false);
                }
            };
            input.addEventListener("change", () => void saveMaximum());
        });
    }
    new Setting(parent)
        .setName($msg("Clear this device's history Pins"))
        .setDesc($msg("Withdraw these points on the next Pin exchange. Other devices keep their own Pins."))
        .addButton((button) =>
            button.setButtonText($msg("Clear history Pins")).onClick(async () => {
                if (!(await confirmClear())) return;
                button.setDisabled(true);
                try {
                    await preferences.clearHistoryPins();
                    Logger($msg("This device's history Pins have been cleared."), LOG_LEVEL_NOTICE);
                } catch {
                    onFailure();
                } finally {
                    button.setDisabled(false);
                }
            })
        );
}
