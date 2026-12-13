import { $msg } from "@/common/translation";
import { LOG_LEVEL_NOTICE, LOG_LEVEL_VERBOSE, Logger } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import type { NecessaryServicesInterfaces } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { createNewVaultSettings } from "@vrtmrz/livesync-commonlib/settings";

/** Return the complete unconfigured settings to persist when discarding this Vault's setup. */
export function createCoreSettingsAfterFullReset(): ObsidianLiveSyncSettings {
    return { ...createNewVaultSettings(), isConfigured: false };
}

type DiscardHost = NecessaryServicesInterfaces<"appLifecycle" | "database" | "setting" | "UI", never>;

/**
 * Apply a confirmed Discard. Persist the unconfigured state before resetting the local database
 * so the next launch offers setup even when the reset fails.
 */
export async function discardSettingsAndLocalDatabase({ services }: DiscardHost): Promise<void> {
    const { appLifecycle, database, setting, UI } = services;
    appLifecycle.setSuspended(true);
    appLifecycle.resetIsReady();
    try {
        await setting.updateSettings(createCoreSettingsAfterFullReset, true);
    } catch (error) {
        Logger(error, LOG_LEVEL_VERBOSE);
        Logger(
            $msg("The new settings could not be saved. The local database was left intact. Synchronisation is paused."),
            LOG_LEVEL_NOTICE
        );
        return;
    }

    let reset = false;
    try {
        reset = await database.resetDatabase({ cancelPendingUse: true });
    } catch (error) {
        Logger(error, LOG_LEVEL_VERBOSE);
    }
    if (!reset) {
        const restart = $msg("Restart Obsidian");
        await UI.confirm.askSelectStringDialogue(
            $msg(
                "Settings have been reset, but the local database may still contain data. Obsidian will restart when you close this message."
            ),
            [restart],
            { defaultAction: restart }
        );
    }
    appLifecycle.performRestart();
}
