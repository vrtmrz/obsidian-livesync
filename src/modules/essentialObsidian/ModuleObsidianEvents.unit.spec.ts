import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { createLiveSyncEventHub } from "@vrtmrz/livesync-commonlib/context";
import type { DatabaseUse } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import { reactiveSource } from "octagonal-wheels/dataobject/reactive";
import type ObsidianLiveSyncPlugin from "@/main";
import type { LiveSyncCore } from "@/main";
import { ModuleObsidianEvents } from "./ModuleObsidianEvents";

function setup() {
    const settings = { ...DEFAULT_SETTINGS, isConfigured: true, syncOnFileOpen: true };
    const document = { hidden: false };
    const appLifecycle = {
        isReady: vi.fn(() => true),
        isSuspended: vi.fn(() => false),
        onSuspending: vi.fn(async () => true),
        onResuming: Object.assign(
            vi.fn(async () => true),
            { addHandler: vi.fn(() => () => {}) }
        ),
        onResumed: vi.fn(async () => true),
    };
    const selection: DatabaseUse = {
        isCurrent: () => true,
        runWhenReady: async (operation) => ({ ready: true, value: await operation() }),
    };
    const database = { readiness: { hold: vi.fn(), capture: () => selection } };
    const databaseEvents = { onBeforeDatabaseResume: vi.fn(async () => true) };
    const fileProcessing = { commitPendingFileEvents: vi.fn(async () => true) };
    const replication = { replicateUnattendedByEvent: vi.fn(async () => undefined) };
    const conflict = { queueCheckForIfOpen: vi.fn(async () => undefined) };
    const core = {
        services: {
            context: { events: createLiveSyncEventHub(), isHostActive: () => !document.hidden },
            API: {
                addLog: vi.fn(),
                addCommand: vi.fn(),
                registerWindow: vi.fn(),
                addRibbonIcon: vi.fn(),
                registerProtocolHandler: vi.fn(),
                registerCleanup: vi.fn(),
                isMobile: () => true,
                getPlatform: () => "ios",
            },
            setting: { currentSettings: () => settings },
            appLifecycle,
            database,
            databaseEvents,
            fileProcessing,
            replication,
            conflict,
            replicator: {
                boundedRemoteActivityCount: reactiveSource(0),
                boundedLocalApplicationActivityCount: reactiveSource(0),
            },
        },
        settings,
    };
    const domEvents = new Map<string, () => void>();
    const plugin = {
        app: { workspace: { on: vi.fn() } },
        registerEvent: vi.fn(),
        registerDomEvent: vi.fn((_target: unknown, type: string, callback: () => void) => {
            domEvents.set(type, callback);
        }),
    };
    const module = new ModuleObsidianEvents(
        plugin as unknown as ObsidianLiveSyncPlugin,
        core as unknown as LiveSyncCore
    );

    function dispatchDomEvent(type: string): void {
        const callback = domEvents.get(type);
        if (!callback) throw new Error("Missing Obsidian DOM listener for " + type);
        callback();
    }

    return {
        module,
        plugin,
        document,
        dispatchDomEvent,
        database,
        databaseEvents,
        appLifecycle,
        fileProcessing,
        replication,
        conflict,
    };
}

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe("ModuleObsidianEvents", () => {
    it("wires the document visibility and window focus events to the visibility feature", async () => {
        vi.useFakeTimers();
        const { module, plugin, document, dispatchDomEvent, database, databaseEvents, appLifecycle } = setup();
        vi.stubGlobal("activeDocument", document);
        module.registerWatchEvents();

        expect(plugin.registerDomEvent).toHaveBeenCalledWith(document, "visibilitychange", expect.any(Function));

        dispatchDomEvent("blur");
        document.hidden = true;
        dispatchDomEvent("visibilitychange");
        expect(database.readiness.hold).toHaveBeenCalledOnce();
        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(100);
        expect(appLifecycle.onSuspending).toHaveBeenCalledOnce();

        document.hidden = false;
        dispatchDomEvent("visibilitychange");
        expect(databaseEvents.onBeforeDatabaseResume).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(100);
        expect(appLifecycle.onResumed).not.toHaveBeenCalled();

        dispatchDomEvent("focus");
        await vi.advanceTimersByTimeAsync(100);
        expect(appLifecycle.onResumed).toHaveBeenCalledOnce();
    });

    it("skips file-open replication and conflict checks when pending file events fail to commit", async () => {
        const { module, fileProcessing, replication, conflict } = setup();
        fileProcessing.commitPendingFileEvents.mockResolvedValue(false);

        await module.watchWorkspaceOpenAsync({ path: "note.md" } as Parameters<
            typeof module.watchWorkspaceOpenAsync
        >[0]);

        expect(replication.replicateUnattendedByEvent).not.toHaveBeenCalled();
        expect(conflict.queueCheckForIfOpen).not.toHaveBeenCalled();
    });
});
