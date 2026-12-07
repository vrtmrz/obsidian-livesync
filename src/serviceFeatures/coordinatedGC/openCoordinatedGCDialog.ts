import type { ObsidianLiveSyncSettingTab } from "@/modules/features/SettingDialogue/ObsidianLiveSyncSettingTab";
import { createInstanceLogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import CoordinatedGCDialog from "./CoordinatedGCDialog.svelte";
import type { CoordinatedGCDialogOptions } from "./dialogView.ts";
import { createCoordinatedGCForHost } from "./maintenanceHost.ts";

type MaintenanceHost = Pick<ObsidianLiveSyncSettingTab, "services">;

/**
 * Open a dialogue over one maintenance session and settle it after the dialogue closes.
 * @param host - The services which own the active database and dialogue.
 * @param initialNotice - The optional explanation for opening the dialogue.
 * @param featureLifetime - The lifetime of the feature that opened the dialogue.
 */
export async function openCoordinatedGCDialog(
    { services }: MaintenanceHost,
    initialNotice: string | undefined,
    featureLifetime: AbortSignal
) {
    const maintenance = createCoordinatedGCForHost(services, {
        signal: featureLifetime,
        log: createInstanceLogFunction("SF:CoordinatedGC", services.API),
    });
    try {
        if (!maintenance.signal.aborted) {
            await services.UI.dialogManager.open<"close", CoordinatedGCDialogOptions>(CoordinatedGCDialog, {
                ...maintenance, initialNotice, closeSignal: maintenance.signal,
            });
        }
    } finally {
        await maintenance.close();
    }
}
