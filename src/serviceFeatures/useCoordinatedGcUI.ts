import {
    createServiceFeature,
    type NecessaryServices,
} from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { DeviceSyncPreparationView } from "./coordinatedGC";
import { OPEN_COORDINATED_GC } from "./coordinatedGC/ui/command";
import CoordinatedGcDialog from "./coordinatedGC/ui/CoordinatedGcDialog.svelte";
import type { CoordinatedGcDialogOptions } from "./coordinatedGC/ui/dialog";

type CoordinatedGcUiHost = NecessaryServices<"UI" | "appLifecycle", never>;

export const useCoordinatedGcUI = createServiceFeature(
    (
        { services }: CoordinatedGcUiHost,
        preparation: Pick<DeviceSyncPreparationView, "management" | "clearHistoryPins">
    ): void => {
        let dialogOpen = false;
        const unregister = services.UI.commands.register(OPEN_COORDINATED_GC, async () => {
            if (dialogOpen) {
                return "already-open";
            }
            dialogOpen = true;
            try {
                await services.UI.dialogManager.open<"close", CoordinatedGcDialogOptions>(CoordinatedGcDialog, {
                    management: preparation.management,
                    clearHistoryPins: () => preparation.clearHistoryPins(),
                    confirm: (message, title) =>
                        services.UI.confirm.askYesNoDialog(message, { title, defaultOption: "No" }),
                });
                return "closed";
            } finally {
                dialogOpen = false;
            }
        });
        services.appLifecycle.onUnload.addHandler(() => {
            unregister();
            return Promise.resolve(true);
        });
    }
);
