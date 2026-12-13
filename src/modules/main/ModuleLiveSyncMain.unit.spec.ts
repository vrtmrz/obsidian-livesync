import { describe, expect, it, vi } from "vitest";
import { LOG_LEVEL_NOTICE } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { bailFirstFailureFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/HandlerUtils";
import { registerDatabaseOpenAfterSettings } from "@/serviceFeatures/startupDatabase";

vi.mock("@/common/events.ts", () => ({
    EVENT_LAYOUT_READY: "layout-ready",
    EVENT_PLUGIN_LOADED: "plugin-loaded",
    EVENT_REQUEST_RELOAD_SETTING_TAB: "reload-setting-tab",
    EVENT_SETTING_SAVED: "setting-saved",
    eventHub: {
        emitEvent: vi.fn(),
        onEvent: vi.fn(),
    },
}));

vi.mock("@/common/translation", () => ({
    $msg: (message: string) => message,
    setLang: vi.fn(),
}));

vi.mock("@vrtmrz/livesync-commonlib/compat/worker/bgWorker", () => ({
    initialiseWorkerModule: vi.fn(),
}));

import { ModuleLiveSyncMain } from "./ModuleLiveSyncMain.ts";

describe("ModuleLiveSyncMain", () => {
    it.each(["unlock", "cancel", "settings veto", "open refusal", "open rejection"] as const)(
        "orders the settings lifecycle and the CLI/WebApp database open: %s",
        async (outcome) => {
            let unlock!: () => void;
            let cancel!: (error: Error) => void;
            const loadSettings = vi.fn(
                () =>
                    new Promise<void>((resolve, reject) => {
                        unlock = resolve;
                        cancel = reject;
                    })
            );
            const appLifecycle = {
                onWireUpEvents: vi.fn(async () => true),
                onInitialise: vi.fn(async () => true),
                onSettingLoaded: bailFirstFailureFunction<() => Promise<boolean>>("onSettingLoaded"),
                onLoaded: vi.fn(async () => true),
            };
            const prepareSettings = vi.fn(async () => outcome !== "settings veto");
            const openDatabase = vi.fn(async () => {
                if (outcome === "open rejection") throw new Error("synthetic database open failure");
                return outcome !== "open refusal";
            });
            const services = {
                context: { events: {} },
                setting: { loadSettings },
                appLifecycle,
                database: { openDatabase },
                databaseEvents: {},
                replicator: {},
            };
            registerDatabaseOpenAfterSettings({ services } as never);
            appLifecycle.onSettingLoaded.addHandler(prepareSettings);
            const host = { services, core: { services, addOns: [] }, _log: vi.fn() };
            const pending = ModuleLiveSyncMain.prototype._onLiveSyncLoad.call(host as never);
            await vi.waitFor(() => expect(loadSettings).toHaveBeenCalledOnce());
            expect(prepareSettings).not.toHaveBeenCalled();
            expect(openDatabase).not.toHaveBeenCalled();
            expect(appLifecycle.onLoaded).not.toHaveBeenCalled();

            if (outcome === "cancel") {
                const rejected = expect(pending).rejects.toThrow("synthetic cancelled configuration load");
                cancel(new Error("synthetic cancelled configuration load"));
                await rejected;
                expect(prepareSettings).not.toHaveBeenCalled();
                expect(openDatabase).not.toHaveBeenCalled();
                expect(appLifecycle.onLoaded).not.toHaveBeenCalled();
                return;
            }

            unlock();
            const continues = outcome !== "settings veto" && outcome !== "open rejection";
            await expect(pending).resolves.toBe(continues);
            expect(prepareSettings).toHaveBeenCalledOnce();
            if (outcome === "settings veto") {
                expect(openDatabase).not.toHaveBeenCalled();
            } else {
                expect(openDatabase).toHaveBeenCalledExactlyOnceWith();
                expect(prepareSettings).toHaveBeenCalledBefore(openDatabase);
            }
            if (continues) {
                expect(appLifecycle.onLoaded).toHaveBeenCalledOnce();
                expect(openDatabase).toHaveBeenCalledBefore(appLifecycle.onLoaded);
            } else {
                expect(appLifecycle.onLoaded).not.toHaveBeenCalled();
            }
        }
    );

    it("defers the Obsidian open while still registering loaded features", async () => {
        const appLifecycle = {
            onWireUpEvents: vi.fn(),
            onInitialise: vi.fn(async () => true),
            onSettingLoaded: vi.fn(async () => true),
            onLoaded: vi.fn(),
        };
        const openDatabase = vi.fn();
        const services = {
            context: { events: {} },
            appLifecycle,
            setting: { loadSettings: vi.fn() },
            database: { openDatabase },
            databaseEvents: {},
            replicator: {},
        };
        const host = {
            services,
            core: { services, addOns: [] },
            _log: vi.fn(),
        };
        await expect(ModuleLiveSyncMain.prototype._onLiveSyncLoad.call(host as never)).resolves.toBe(true);
        expect(appLifecycle.onLoaded).toHaveBeenCalledOnce();
        expect(openDatabase).not.toHaveBeenCalled();
    });

    function createReadyHost(result: boolean | "completed-with-file-failures") {
        const prepareDatabaseForStartup = vi.fn(async () => result);
        const log = vi.fn();
        const appLifecycle = {
            onLayoutReady: vi.fn(async () => true),
            onFirstInitialise: vi.fn(async () => true),
            onScanningStartupIssues: vi.fn(async () => true),
        };
        const host = {
            core: {
                services: { appLifecycle },
            },
            services: {
                appLifecycle,
                control: {
                    prepareDatabaseForStartup,
                    applySettings: vi.fn(async () => undefined),
                },
            },
            settings: {
                suspendFileWatching: false,
                suspendParseReplicationResult: false,
            },
            saveSettings: vi.fn(async () => undefined),
            _log: log,
        };
        return { host, log, prepareDatabaseForStartup, appLifecycle };
    }

    it("asks the host control to prepare the database once", async () => {
        const { host, prepareDatabaseForStartup } = createReadyHost(true);

        await expect(ModuleLiveSyncMain.prototype._onLiveSyncReady.call(host as never)).resolves.toBe(true);

        expect(prepareDatabaseForStartup).toHaveBeenCalledExactlyOnceWith();
    });

    it("reports a database preparation failure at the application boundary", async () => {
        const { host, log, prepareDatabaseForStartup } = createReadyHost(false);

        const result = await ModuleLiveSyncMain.prototype._onLiveSyncReady.call(host as never);

        expect(result).toBe(false);
        expect(prepareDatabaseForStartup).toHaveBeenCalledExactlyOnceWith();
        expect(log).toHaveBeenCalledWith("Ui.Common.LocalDatabaseInitialisationFailed", LOG_LEVEL_NOTICE);
    });

    it("warns when start-up continues with individual file failures", async () => {
        const { host, log, prepareDatabaseForStartup } = createReadyHost("completed-with-file-failures");

        const result = await ModuleLiveSyncMain.prototype._onLiveSyncReady.call(host as never);

        expect(result).toBe(true);
        expect(prepareDatabaseForStartup).toHaveBeenCalledExactlyOnceWith();
        expect(log).toHaveBeenCalledWith("Ui.Common.SomeFilesCouldNotBeSynchronised", LOG_LEVEL_NOTICE);
    });
});
