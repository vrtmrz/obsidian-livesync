import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import { reportLocalDatabaseOpenFailure } from "./localDatabaseIdentity";
import { OBSIDIAN_LAYOUT_PRIORITY } from "./obsidianLayoutPriority";

type ObsidianStartupDatabaseHost = NecessaryServices<
    "API" | "UI" | "appLifecycle" | "control" | "database" | "setting",
    never
>;

/** Open the ordinary Obsidian database once layout admission and scheduled recovery have run. */
export function registerObsidianDatabaseOpen({ services }: ObsidianStartupDatabaseHost): void {
    const { appLifecycle, control, database } = services;
    appLifecycle.onLayoutReady.addHandler(async () => {
        if (control.hasUnloaded()) return false;
        if (database.isDatabaseReady()) return true;
        const opening = database.openDatabase();
        const selection = database.readiness.capture();
        try {
            return await opening;
        } catch (error) {
            await reportLocalDatabaseOpenFailure(
                { services },
                error,
                () => selection.isCurrent() && !control.hasUnloaded()
            );
            return false;
        }
    }, OBSIDIAN_LAYOUT_PRIORITY.openDatabase);
}
