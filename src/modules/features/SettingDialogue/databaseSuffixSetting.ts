import { promptText } from "@vrtmrz/obsidian-plugin-kit";
import { LOG_LEVEL_NOTICE, LOG_LEVEL_VERBOSE } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { IAPIService, ISettingService } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import { EVENT_PLUGIN_UNLOADED } from "@/common/events";
import { $msg } from "@/common/translation";
import type { ButtonComponent } from "@/deps.ts";
import { LiveSyncSetting } from "./LiveSyncSetting.ts";
import type { ObsidianLiveSyncSettingTab } from "./ObsidianLiveSyncSettingTab.ts";

const activeSuffixChanges = new WeakSet<ObsidianLiveSyncSettingTab>();

async function saveDatabaseSuffix(
    settingService: Pick<ISettingService, "currentSettings" | "saveSettingData">,
    api: Pick<IAPIService, "addLog">,
    suffix: string
): Promise<boolean> {
    const previousSettings = settingService.currentSettings();
    const previousSuffix = previousSettings.additionalSuffixOfDatabaseName;
    previousSettings.additionalSuffixOfDatabaseName = suffix;
    try {
        await settingService.saveSettingData();
        return true;
    } catch (error) {
        const activeSettings = settingService.currentSettings();
        // Roll back only the attempted value on the active settings object, preserving any newer edit.
        if (activeSettings.additionalSuffixOfDatabaseName === suffix) {
            activeSettings.additionalSuffixOfDatabaseName = previousSuffix;
        }
        api.addLog(
            $msg("Could not save the Database suffix. Check the log for details, then try again."),
            LOG_LEVEL_NOTICE
        );
        api.addLog(error, LOG_LEVEL_VERBOSE);
        return false;
    }
}

/** Add the suffix control. A confirmed change restarts Obsidian once the new suffix has been saved. */
export function addDatabaseSuffixSetting(tab: ObsidianLiveSyncSettingTab, parent: HTMLElement): void {
    const setting = new LiveSyncSetting(parent).setAuto("additionalSuffixOfDatabaseName");
    const settingService = tab.services.setting;
    const app = tab.plugin.app;
    const events = tab.services.context.events;
    const appLifecycle = tab.services.appLifecycle;
    const value = setting.controlEl.createSpan({
        text: settingService.currentSettings().additionalSuffixOfDatabaseName || '""',
    });
    let retrySuffix: string | undefined;

    async function changeDatabaseSuffix(button: ButtonComponent): Promise<void> {
        if (activeSuffixChanges.has(tab)) return;
        activeSuffixChanges.add(tab);
        button.setDisabled(true);

        const controller = new AbortController();
        const removeUnloadHandler = events.onceEvent(EVENT_PLUGIN_UNLOADED, () => controller.abort());
        let restarting = false;
        try {
            const suffix = await promptText(
                app,
                {
                    title: $msg("Database suffix"),
                    label: $msg("Database suffix"),
                    initialValue: retrySuffix ?? settingService.currentSettings().additionalSuffixOfDatabaseName ?? "",
                    submitLabel: $msg("Apply and restart"),
                    cancelLabel: $msg("Cancel"),
                },
                { signal: controller.signal }
            );
            if (controller.signal.aborted || suffix === null) return;
            if (suffix === (settingService.currentSettings().additionalSuffixOfDatabaseName ?? "")) return;

            if (!(await saveDatabaseSuffix(settingService, tab.services.API, suffix))) {
                retrySuffix = suffix;
                return;
            }
            value.textContent = suffix || '""';
            // Unload can finish while the save is pending.
            if (controller.signal.aborted) return;
            appLifecycle.performRestart();
            restarting = true;
        } finally {
            removeUnloadHandler();
            if (!restarting) {
                activeSuffixChanges.delete(tab);
                button.setDisabled(false);
            }
        }
    }

    setting.addButton((button) => button.setButtonText($msg("Configure")).onClick(() => changeDatabaseSuffix(button)));
}
