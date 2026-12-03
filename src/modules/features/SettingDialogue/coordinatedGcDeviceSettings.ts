import { $msg } from "@/common/translation";
import type { DeviceSyncPreparationView } from "@/serviceFeatures/coordinatedGC";
import { LOG_LEVEL_NOTICE, Logger } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import { Setting, type DropdownComponent, type TextComponent, type ToggleComponent } from "@/deps.ts";

interface DeviceLocalSettingControl<TInput> {
    setDisabled(disabled: boolean): unknown;
    setValue(value: TInput): unknown;
    onChange(handler: (value: TInput) => void): unknown;
}

function bindDeviceLocalSetting<TStoredValue, TInput>(
    control: DeviceLocalSettingControl<TInput>,
    initialValue: TStoredValue,
    displayValue: (value: TStoredValue) => TInput,
    parseInput: (value: TInput) => TStoredValue | undefined,
    persist: (value: TStoredValue) => Promise<void>,
    onSaveFailure: () => void
): void {
    let currentValue = initialValue;
    control.setValue(displayValue(currentValue));
    control.onChange((inputValue) => {
        const nextValue = parseInput(inputValue);
        if (nextValue === undefined || Object.is(nextValue, currentValue)) {
            control.setValue(displayValue(currentValue));
            return;
        }

        const save = async () => {
            control.setDisabled(true);
            try {
                await persist(nextValue);
                currentValue = nextValue;
            } catch {
                control.setValue(displayValue(currentValue));
                onSaveFailure();
            } finally {
                control.setDisabled(false);
            }
        };
        void save();
    });
    control.setDisabled(false);
}

/** Render settings saved locally for this device's Coordinated GC preparation. */
export function showCoordinatedGcDeviceSettings(
    parent: HTMLElement,
    preparation: DeviceSyncPreparationView,
    advanced: boolean
): void {
    const reportBackgroundReadFailure = () =>
        Logger($msg("Could not read the background garbage collection preference."), LOG_LEVEL_NOTICE);
    const reportBackgroundWriteFailure = () =>
        Logger($msg("Could not save the background garbage collection preference."), LOG_LEVEL_NOTICE);
    const reportHistoryPinReadFailure = () =>
        Logger($msg("Could not read this device's history Pin settings."), LOG_LEVEL_NOTICE);
    const reportHistoryPinWriteFailure = () =>
        Logger($msg("Could not update this device's history Pins."), LOG_LEVEL_NOTICE);

    let backgroundToggle!: ToggleComponent;
    new Setting(parent)
        .setName($msg("Prepare for garbage collection in the background"))
        .setDesc($msg("Prepare local observations and exchange Device Sync Summaries for this Vault on this device."))
        .addToggle((toggle) => {
            backgroundToggle = toggle;
            toggle.setDisabled(true);
        });
    const loadBackgroundSetting = async () => {
        try {
            const enabled = await preparation.getBackgroundPreparationEnabled();
            bindDeviceLocalSetting<boolean, boolean>(
                backgroundToggle,
                enabled,
                (value) => value,
                (value) => value,
                (value) => preparation.setBackgroundPreparationEnabled(value),
                reportBackgroundWriteFailure
            );
        } catch {
            reportBackgroundReadFailure();
        }
    };
    void loadBackgroundSetting();

    let intervalDropdown!: DropdownComponent;
    new Setting(parent)
        .setName($msg("History Pin interval"))
        .setDesc(
            $msg(
                "Keep a point in the file history when this device observes a change. Older points are kept further apart."
            )
        )
        .addDropdown((dropdown) => {
            intervalDropdown = dropdown;
            dropdown
                .addOption("10", $msg("Standard (10 minutes)"))
                .addOption("60", $msg("Longer interval (1 hour)"))
                .setDisabled(true);
        });

    let maximumInput: TextComponent | undefined;
    if (advanced) {
        new Setting(parent).setName($msg("Maximum history Pins on this device")).addText((text) => {
            maximumInput = text;
            text.inputEl.type = "number";
            text.inputEl.min = "1";
            text.inputEl.step = "1";
            text.setDisabled(true);
        });
    }

    const loadHistoryPinSettings = async () => {
        try {
            const settings = await preparation.getHistoryPinSettings();
            bindDeviceLocalSetting<10 | 60, string>(
                intervalDropdown,
                settings.intervalMinutes,
                (value) => String(value),
                (value) => {
                    if (value === "10") return 10;
                    if (value === "60") return 60;
                    return undefined;
                },
                (value) => preparation.setHistoryPinSettings({ intervalMinutes: value }),
                reportHistoryPinWriteFailure
            );

            const input = maximumInput;
            if (input) {
                const maximumControl: DeviceLocalSettingControl<number> = {
                    setDisabled: (disabled) => input.setDisabled(disabled),
                    setValue: (value) => input.setValue(String(value)),
                    onChange: (handler) => {
                        input.inputEl.addEventListener("change", () => handler(input.inputEl.valueAsNumber));
                    },
                };
                bindDeviceLocalSetting<number, number>(
                    maximumControl,
                    settings.maxPins,
                    (value) => value,
                    (value) => (Number.isSafeInteger(value) && value >= 1 ? value : undefined),
                    (value) => preparation.setHistoryPinSettings({ maxPins: value }),
                    reportHistoryPinWriteFailure
                );
            }
        } catch {
            reportHistoryPinReadFailure();
        }
    };
    void loadHistoryPinSettings();
}
