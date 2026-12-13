import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";

type StartupDatabaseHost = NecessaryServices<"appLifecycle" | "database", never>;

const DATABASE_OPEN_AFTER_SETTINGS_PRIORITY = Number.MAX_SAFE_INTEGER;

/** Open the CLI or WebApp database after settings-load handlers and before loaded handlers. */
export function registerDatabaseOpenAfterSettings({ services }: StartupDatabaseHost): void {
    const { appLifecycle, database } = services;
    appLifecycle.onSettingLoaded.addHandler(async () => {
        await database.openDatabase();
        // A refused open still allows onLoaded. A rejection stops load.
        return true;
    }, DATABASE_OPEN_AFTER_SETTINGS_PRIORITY);
}
