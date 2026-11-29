import { promptText } from "@vrtmrz/obsidian-plugin-kit";
import { Logger } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import { LOG_LEVEL_NOTICE, LOG_LEVEL_VERBOSE } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { EVENT_PLUGIN_UNLOADED } from "@/common/events";
import { $msg } from "@/common/translation";
import type { ButtonComponent } from "@/deps.ts";
import { LiveSyncSetting } from "./LiveSyncSetting.ts";
import type { ObsidianLiveSyncSettingTab } from "./ObsidianLiveSyncSettingTab.ts";

const activeSuffixChanges = new WeakSet<ObsidianLiveSyncSettingTab>();

async function saveDatabaseSuffix(tab: ObsidianLiveSyncSettingTab, suffix: string): Promise<boolean> {
    const previousSuffix = tab.core.settings.additionalSuffixOfDatabaseName;
    tab.core.settings.additionalSuffixOfDatabaseName = suffix;
    try {
        await tab.services.setting.saveSettingData();
        return true;
    } catch (error) {
        if (tab.core.settings.additionalSuffixOfDatabaseName === suffix) {
            tab.core.settings.additionalSuffixOfDatabaseName = previousSuffix;
        }
        Logger(
            $msg("Could not save the Database suffix. Check the log for details, then try again."),
            LOG_LEVEL_NOTICE
        );
        Logger(error, LOG_LEVEL_VERBOSE);
        return false;
    }
}

export function addDatabaseSuffixSetting(tab: ObsidianLiveSyncSettingTab, parent: HTMLElement): void {
    const setting = new LiveSyncSetting(parent).setAuto("additionalSuffixOfDatabaseName");
    const value = setting.controlEl.createSpan({ text: tab.core.settings.additionalSuffixOfDatabaseName || '""' });
    let retrySuffix: string | undefined;

    async function changeDatabaseSuffix(button: ButtonComponent): Promise<void> {
        if (activeSuffixChanges.has(tab)) return;
        activeSuffixChanges.add(tab);
        button.setDisabled(true);

        const controller = new AbortController();
        const removeUnloadHandler = tab.services.context.events.onceEvent(EVENT_PLUGIN_UNLOADED, () =>
            controller.abort()
        );
        let restarting = false;
        try {
            const suffix = await promptText(
                tab.plugin.app,
                {
                    title: $msg("Database suffix"),
                    label: $msg("Database suffix"),
                    initialValue: retrySuffix ?? tab.core.settings.additionalSuffixOfDatabaseName ?? "",
                    submitLabel: $msg("Apply and restart"),
                    cancelLabel: $msg("Cancel"),
                },
                { signal: controller.signal }
            );
            if (controller.signal.aborted || suffix === null) return;
            if (suffix === (tab.core.settings.additionalSuffixOfDatabaseName ?? "")) return;

            if (!(await saveDatabaseSuffix(tab, suffix))) {
                retrySuffix = suffix;
                return;
            }
            value.textContent = suffix || '""';
            if (controller.signal.aborted) return;
            tab.services.appLifecycle.performRestart();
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
