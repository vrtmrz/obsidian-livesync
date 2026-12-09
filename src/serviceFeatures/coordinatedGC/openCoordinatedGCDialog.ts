import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import CoordinatedGCDialog from "./CoordinatedGCDialog.svelte";
import type { CoordinatedGCDialogOptions } from "./dialogView.ts";
import { createCoordinatedGCForHost, type CoordinatedGCMaintenanceHost } from "./maintenanceHost.ts";

type MaintenanceHost = CoordinatedGCMaintenanceHost & NecessaryServices<"UI", never>;

/**
 * Open a dialogue over one maintenance session and settle it after the dialogue closes.
 * @param host - The services which own the active database and dialogue.
 * @param initialNotice - The optional explanation for opening the dialogue.
 * @param featureLifetime - The lifetime of the feature that opened the dialogue.
 */
export async function openCoordinatedGCDialog(
    host: MaintenanceHost,
    initialNotice: string | undefined,
    featureLifetime: AbortSignal
) {
    const maintenance = createCoordinatedGCForHost(host, featureLifetime);
    try {
        if (!maintenance.signal.aborted) {
            await host.services.UI.dialogManager.open<"close", CoordinatedGCDialogOptions>(CoordinatedGCDialog, {
                ...maintenance, initialNotice, closeSignal: maintenance.signal,
            });
        }
    } finally {
        await maintenance.close();
    }
}
