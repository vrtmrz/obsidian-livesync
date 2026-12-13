import { describe, expect, it, vi } from "vitest";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import { createLiveSyncEventHub } from "@vrtmrz/livesync-commonlib/context";
import { EVENT_DATABASE_RECOVERY_SUSPENSION_REQUESTED } from "@/common/events";
import {
    createDatabaseConnectionRecoveryContext,
    requestDatabaseConnectionRecovery,
    useDatabaseConnectionRecovery,
} from "./databaseConnectionRecovery";

function setup(registerRecovery = true, platform = "obsidian") {
    const events = createLiveSyncEventHub();
    const suspensionRequested = vi.fn();
    events.onEvent(EVENT_DATABASE_RECOVERY_SUSPENSION_REQUESTED, suspensionRequested);
    const callbacks: Record<string, (...args: any[]) => Promise<boolean>> = {};
    const event = (name: string) => ({
        addHandler: (callback: (typeof callbacks)[string]) => {
            callbacks[name] = callback;
        },
    });
    const selected = { isReady: true, stopReads: vi.fn() };
    const selection = { isCurrent: () => true };
    const readiness = {
        capture: vi.fn(() => selection),
        hold: vi.fn(),
        resume: vi.fn((check: (isCurrent: () => boolean) => Promise<boolean>) => check(() => true)),
        stop: vi.fn(),
    };
    const database = {
        localDatabaseDirect: selected,
        readiness,
        canReadCurrentDatabaseInfo: vi.fn(async () => true),
        reopenDatabase: vi.fn(async () => {
            database.localDatabaseDirect = { isReady: true, stopReads: vi.fn() };
            return true;
        }),
        onLocalDatabaseError: event("error"),
    };
    database.canReadCurrentDatabaseInfo.mockImplementation(async () => database.localDatabaseDirect.isReady);
    const askSelectStringDialogue = vi.fn(async () => "Close and stay paused");
    const services = {
        context: { events },
        API: { addLog: vi.fn(), getPlatform: () => platform },
        UI: { confirm: { askSelectStringDialogue } },
        database,
        databaseEvents: {
            onBeforeDatabaseResume: event("foreground"),
            onAfterDatabaseRecovery: vi.fn(async () => true),
        },
        appLifecycle: {
            isReady: vi.fn(() => true),
            isSuspended: vi.fn(() => false),
            onSuspending: vi.fn(async () => true),
            onResuming: vi.fn(async () => true),
            onResumed: vi.fn(async () => true),
            onBeforeUnload: event("unload"),
        },
        fileProcessing: { commitPendingFileEvents: vi.fn(async () => true) },
        replicator: { onCloseActiveReplication: vi.fn(async () => true) },
        setting: { currentSettings: () => ({ isConfigured: true }), applyPartial: vi.fn(async () => {}) },
    };
    const dispatch = { pauseDispatch: vi.fn(async (): Promise<void> => {}), resumeDispatch: vi.fn() };
    const visible = vi.fn(() => true);
    if (registerRecovery) {
        useDatabaseConnectionRecovery({ services } as never, dispatch, visible);
    }
    return { callbacks, selected, services, database, dispatch, visible, suspensionRequested };
}

const closing = () => new DOMException("The database connection is closing.", "InvalidStateError");

describe("local database connection recovery", () => {
    it("confirms a usable iOS connection during startup without running application hooks", async () => {
        const { callbacks, services, database } = setup(true, "ios");
        services.appLifecycle.isReady.mockReturnValue(false);

        await expect(callbacks.foreground()).resolves.toBe(true);

        expect(database.readiness.resume).toHaveBeenCalledOnce();
        expect(database.canReadCurrentDatabaseInfo).toHaveBeenCalledOnce();
        expect(database.reopenDatabase).not.toHaveBeenCalled();
        expect(services.databaseEvents.onAfterDatabaseRecovery).not.toHaveBeenCalled();
        expect(services.fileProcessing.commitPendingFileEvents).not.toHaveBeenCalled();
        expect(services.appLifecycle.onResuming).not.toHaveBeenCalled();
    });

    it("only reopens the physical database if an iOS startup probe confirms loss", async () => {
        const { callbacks, services, database, dispatch, suspensionRequested } = setup(true, "ios");
        services.appLifecycle.isReady.mockReturnValue(false);
        database.canReadCurrentDatabaseInfo.mockRejectedValueOnce(closing());

        await expect(callbacks.foreground()).resolves.toBe(true);

        expect(database.reopenDatabase).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
            isCurrent: expect.any(Function),
            prepareForRecovery: false,
        });
        expect(dispatch.pauseDispatch).not.toHaveBeenCalled();
        expect(services.appLifecycle.onSuspending).not.toHaveBeenCalled();
        expect(services.replicator.onCloseActiveReplication).not.toHaveBeenCalled();
        expect(services.databaseEvents.onAfterDatabaseRecovery).not.toHaveBeenCalled();
        expect(services.fileProcessing.commitPendingFileEvents).not.toHaveBeenCalled();
        expect(suspensionRequested).not.toHaveBeenCalled();
    });

    it("identifies the selected database before recovery suspends the ready application", async () => {
        const { callbacks, services, database, suspensionRequested } = setup(true, "ios");
        database.canReadCurrentDatabaseInfo.mockRejectedValueOnce(closing());

        await expect(callbacks.foreground()).resolves.toBe(true);
        expect(suspensionRequested).toHaveBeenCalledExactlyOnceWith(database.readiness.capture());
        expect(suspensionRequested).toHaveBeenCalledBefore(services.appLifecycle.onSuspending);
    });

    it("does not emit an iOS recovery suspension request on another platform", async () => {
        const { callbacks, selected, database, suspensionRequested } = setup(true, "android-app");
        database.canReadCurrentDatabaseInfo.mockRejectedValueOnce(closing());
        await expect(callbacks.error(selected, closing())).resolves.toBe(true);
        expect(database.reopenDatabase).toHaveBeenCalledOnce();
        expect(suspensionRequested).not.toHaveBeenCalled();
    });

    it("reports startup recovery failure without requesting lifecycle suspension", async () => {
        const { callbacks, services, database, suspensionRequested } = setup(true, "ios");
        services.appLifecycle.isReady.mockReturnValue(false);
        database.canReadCurrentDatabaseInfo.mockRejectedValueOnce(closing());
        database.reopenDatabase.mockResolvedValueOnce(false);

        await expect(callbacks.foreground()).resolves.toBe(false);
        expect(services.API.addLog).toHaveBeenCalledWith(
            expect.stringContaining("Please restart Obsidian to check the database again."),
            expect.anything(),
            expect.anything()
        );
        expect(suspensionRequested).not.toHaveBeenCalled();
        expect(services.UI.confirm.askSelectStringDialogue).not.toHaveBeenCalled();
    });

    it("pauses and explains a thrown reopen failure before replaying pending work", async () => {
        const { callbacks, selected, services, database, dispatch } = setup();
        database.canReadCurrentDatabaseInfo.mockRejectedValueOnce(closing());
        database.reopenDatabase.mockRejectedValueOnce(new Error("Could not open Pouch"));

        await expect(callbacks.error(selected, closing())).resolves.toBe(false);

        expect(services.setting.applyPartial).toHaveBeenCalledExactlyOnceWith(
            { suspendFileWatching: true, suspendParseReplicationResult: true },
            true
        );
        expect(services.setting.applyPartial).toHaveBeenCalledBefore(services.UI.confirm.askSelectStringDialogue);
        expect(services.UI.confirm.askSelectStringDialogue).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining("Generate full report"),
            ["Close and stay paused", "Restart Obsidian"],
            { title: "Could not start the local database", defaultAction: "Close and stay paused" }
        );
        expect(dispatch.resumeDispatch).not.toHaveBeenCalled();
        expect(services.fileProcessing.commitPendingFileEvents).not.toHaveBeenCalled();
    });

    it("uses the same iOS access check for local database failures during startup", async () => {
        const { callbacks, selected, services, database } = setup(true, "ios");
        services.appLifecycle.isReady.mockReturnValue(false);

        const recovery = callbacks.error(selected, closing());
        expect(database.readiness.resume).toHaveBeenCalledOnce();
        await expect(recovery).resolves.toBe(true);
        expect(database.canReadCurrentDatabaseInfo).toHaveBeenCalledOnce();
        expect(database.reopenDatabase).not.toHaveBeenCalled();
    });

    it("holds database access after a local read failure while iOS is hidden", async () => {
        const { callbacks, selected, database, visible } = setup(true, "ios");
        visible.mockReturnValue(false);

        await expect(callbacks.error(selected, closing())).resolves.toBe(false);

        expect(database.readiness.hold).toHaveBeenCalledOnce();
        expect(database.canReadCurrentDatabaseInfo).not.toHaveBeenCalled();
        expect(database.reopenDatabase).not.toHaveBeenCalled();
    });

    it("terminates iOS database access waiting at the start of unload", async () => {
        const { callbacks, database } = setup(true, "ios");
        await callbacks.unload();
        expect(database.readiness.stop).toHaveBeenCalledOnce();
    });

    it("leaves dispatch available for unloading when a recovery commit finishes after stop", async () => {
        const { callbacks, database, services, dispatch } = setup(true, "ios");
        const commit = promiseWithResolvers<boolean>();
        database.canReadCurrentDatabaseInfo.mockRejectedValueOnce(closing());
        services.fileProcessing.commitPendingFileEvents.mockReturnValueOnce(commit.promise);

        const recovery = callbacks.foreground();
        await vi.waitFor(() => expect(services.fileProcessing.commitPendingFileEvents).toHaveBeenCalledOnce());
        await callbacks.unload();
        commit.resolve(false);

        await expect(recovery).resolves.toBe(false);
        expect(dispatch.pauseDispatch).toHaveBeenCalledOnce();
        expect(dispatch.resumeDispatch).toHaveBeenCalledOnce();
    });

    it("uses a new iOS foreground probe after a hide invalidates an older probe", async () => {
        const { callbacks, services, database } = setup(true, "ios");
        const oldProbe = promiseWithResolvers<boolean>();
        let foreground = 0;
        database.readiness.resume.mockImplementation((check) => {
            const checkForeground = ++foreground;
            return check(() => checkForeground === foreground);
        });
        database.canReadCurrentDatabaseInfo.mockReturnValueOnce(oldProbe.promise);

        const first = callbacks.foreground();
        const next = callbacks.foreground();
        oldProbe.resolve(true);

        await expect(first).resolves.toBe(false);
        await expect(next).resolves.toBe(true);
        expect(database.canReadCurrentDatabaseInfo).toHaveBeenCalledTimes(2);
        expect(database.reopenDatabase).not.toHaveBeenCalled();
        expect(services.databaseEvents.onAfterDatabaseRecovery).toHaveBeenCalledOnce();
    });

    it("ends failed connection read waits before dispatch retirement drains their callers", async () => {
        const { callbacks, selected, database, dispatch } = setup();
        database.canReadCurrentDatabaseInfo.mockRejectedValueOnce(closing());
        dispatch.pauseDispatch.mockImplementationOnce(async () => {
            expect(selected.stopReads).toHaveBeenCalledOnce();
        });

        await expect(callbacks.foreground()).resolves.toBe(true);
        expect(selected.stopReads).toHaveBeenCalledOnce();
        expect(database.reopenDatabase).toHaveBeenCalledOnce();
    });

    it("releases retained failures after confirming that the current connection is still readable", async () => {
        const { callbacks, selected, database, services, dispatch } = setup();
        await expect(callbacks.error(selected, new Error("Aborted transaction"))).resolves.toBe(true);
        expect(services.databaseEvents.onAfterDatabaseRecovery).toHaveBeenCalledOnce();
        expect(database.reopenDatabase).not.toHaveBeenCalled();
        expect(dispatch.pauseDispatch).not.toHaveBeenCalled();
        expect(services.appLifecycle.onResuming).not.toHaveBeenCalled();
    });

    it("defers a readable connection's retry notification until the host becomes active", async () => {
        const { callbacks, selected, services, database, visible } = setup();
        visible.mockReturnValue(false);
        await expect(callbacks.error(selected, new Error("Aborted transaction"))).resolves.toBe(true);
        expect(services.databaseEvents.onAfterDatabaseRecovery).not.toHaveBeenCalled();
        visible.mockReturnValue(true);
        await expect(callbacks.foreground()).resolves.toBe(true);
        expect(services.databaseEvents.onAfterDatabaseRecovery).toHaveBeenCalledOnce();
        expect(database.reopenDatabase).not.toHaveBeenCalled();
    });

    it("does not treat a failed resumption handler as a failed database connection", async () => {
        const { callbacks, selected, services, database, dispatch } = setup();
        services.databaseEvents.onAfterDatabaseRecovery.mockRejectedValueOnce(new Error("Handler failed"));
        await expect(callbacks.error(selected, new Error("Aborted transaction"))).resolves.toBe(false);
        expect(database.reopenDatabase).not.toHaveBeenCalled();
        expect(dispatch.pauseDispatch).not.toHaveBeenCalled();
    });

    it("shares a direct recovery request and clears it when the operation settles", async () => {
        const { services, database, dispatch, visible } = setup(false);
        const context = createDatabaseConnectionRecoveryContext({ services } as never, dispatch, visible);
        database.canReadCurrentDatabaseInfo.mockRejectedValue(closing());
        let finish!: () => void;
        dispatch.pauseDispatch.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    finish = resolve;
                })
        );

        const first = requestDatabaseConnectionRecovery(context, true);
        expect(requestDatabaseConnectionRecovery(context, false)).toBe(first);
        await vi.waitFor(() => expect(dispatch.pauseDispatch).toHaveBeenCalledOnce());
        finish();

        await expect(first).resolves.toBe(true);
        expect(context.running).toBeUndefined();
        expect(database.reopenDatabase).toHaveBeenCalledOnce();
    });

    it("only checks the existing connection when healthy", async () => {
        const { callbacks, database, dispatch } = setup();
        await expect(callbacks.foreground()).resolves.toBe(true);
        expect(database.canReadCurrentDatabaseInfo).toHaveBeenCalledOnce();
        expect(database.reopenDatabase).not.toHaveBeenCalled();
        expect(dispatch.pauseDispatch).not.toHaveBeenCalled();
    });

    it("does not classify an operation's InvalidStateError as disconnection when info succeeds", async () => {
        const { callbacks, selected, database } = setup();
        await expect(callbacks.error(selected, closing())).resolves.toBe(true);
        expect(database.reopenDatabase).not.toHaveBeenCalled();
        expect(selected.isReady).toBe(true);
    });

    it("probes an owned operation failure without inferring its cause and reopens after info rejects", async () => {
        const { callbacks, selected, database } = setup();
        const failure = new Error("read failed");
        database.canReadCurrentDatabaseInfo.mockRejectedValueOnce(failure);
        await expect(callbacks.error(selected, failure)).resolves.toBe(true);
        expect(database.canReadCurrentDatabaseInfo).toHaveBeenCalledOnce();
        expect(database.reopenDatabase).toHaveBeenCalledOnce();
    });

    it("reopens after a foreground info failure regardless of error name", async () => {
        const { callbacks, database } = setup();
        database.canReadCurrentDatabaseInfo.mockRejectedValueOnce(new Error("connection unavailable"));
        await expect(callbacks.foreground()).resolves.toBe(true);
        expect(database.reopenDatabase).toHaveBeenCalledOnce();
    });

    it("waits for accepted file work and retires replication before reopening once", async () => {
        const { callbacks, selected, database, dispatch, services } = setup();
        database.canReadCurrentDatabaseInfo.mockRejectedValue(closing());
        let finish!: () => void;
        dispatch.pauseDispatch.mockReturnValueOnce(
            new Promise<void>((resolve) => {
                finish = resolve;
            })
        );
        const first = callbacks.error(selected, closing());
        const duplicate = callbacks.error(selected, closing());
        await vi.waitFor(() => expect(dispatch.pauseDispatch).toHaveBeenCalledOnce());
        expect(selected.isReady).toBe(false);
        expect(database.reopenDatabase).not.toHaveBeenCalled();
        finish();
        await expect(first).resolves.toBe(true);
        await expect(duplicate).resolves.toBe(true);
        expect(database.reopenDatabase).toHaveBeenCalledOnce();
        expect(services.replicator.onCloseActiveReplication).toHaveBeenCalledOnce();
        expect(services.fileProcessing.commitPendingFileEvents).toHaveBeenCalledOnce();
        expect(services.appLifecycle.onResuming).toHaveBeenCalledOnce();
    });

    it("holds a background failure and reopens on the next foreground boundary", async () => {
        const { callbacks, selected, database, dispatch, visible } = setup();
        visible.mockReturnValue(false);
        database.canReadCurrentDatabaseInfo.mockRejectedValue(closing());
        await expect(callbacks.error(selected, closing())).resolves.toBe(false);
        expect(database.reopenDatabase).not.toHaveBeenCalled();
        expect(dispatch.resumeDispatch).not.toHaveBeenCalled();
        visible.mockReturnValue(true);
        await expect(callbacks.foreground()).resolves.toBe(true);
        expect(database.reopenDatabase).toHaveBeenCalledOnce();
    });

    it("ignores retired owners and probes current owned failures without reopening a readable DB", async () => {
        const { callbacks, selected, database } = setup();
        await callbacks.error({ isReady: true }, closing());
        await callbacks.error(selected, { status: 401 });
        await callbacks.error(selected, { name: "UnknownError" });
        expect(database.canReadCurrentDatabaseInfo).toHaveBeenCalledTimes(2);
        expect(database.reopenDatabase).not.toHaveBeenCalled();
    });

    it("does not retry repeatedly within one foreground lifetime", async () => {
        const { callbacks, selected, database } = setup();
        database.canReadCurrentDatabaseInfo.mockRejectedValue(closing());
        await callbacks.error(selected, closing());
        await expect(callbacks.error(database.localDatabaseDirect, closing())).resolves.toBe(false);
        expect(database.reopenDatabase).toHaveBeenCalledOnce();
    });

    it("releases its hold when an explicit open replaces the failed connection first", async () => {
        const { callbacks, selected, database, dispatch, services } = setup();
        database.canReadCurrentDatabaseInfo.mockRejectedValueOnce(closing());
        database.reopenDatabase.mockImplementation(async () => {
            database.localDatabaseDirect = { isReady: true, stopReads: vi.fn() };
            return false;
        });
        await expect(callbacks.error(selected, closing())).resolves.toBe(true);
        expect(dispatch.resumeDispatch).toHaveBeenCalledOnce();
        expect(services.fileProcessing.commitPendingFileEvents).toHaveBeenCalledOnce();
        expect(services.databaseEvents.onAfterDatabaseRecovery).toHaveBeenCalledOnce();
        expect(database.reopenDatabase).toHaveBeenCalledOnce();
    });

    it("reconciles a replacement which finishes opening at a later foreground boundary", async () => {
        const { callbacks, selected, database, dispatch } = setup();
        database.canReadCurrentDatabaseInfo.mockRejectedValueOnce(closing());
        database.reopenDatabase.mockImplementation(async () => {
            database.localDatabaseDirect = { isReady: false, stopReads: vi.fn() };
            return false;
        });
        await expect(callbacks.error(selected, closing())).resolves.toBe(false);
        expect(dispatch.resumeDispatch).not.toHaveBeenCalled();
        database.localDatabaseDirect.isReady = true;
        await expect(callbacks.foreground()).resolves.toBe(true);
        expect(dispatch.resumeDispatch).toHaveBeenCalledOnce();
        expect(database.reopenDatabase).toHaveBeenCalledOnce();
    });

    it("does not resume sync when pending local edits fail to reconcile", async () => {
        const { callbacks, selected, database, services } = setup();
        database.canReadCurrentDatabaseInfo.mockRejectedValue(closing());
        services.fileProcessing.commitPendingFileEvents.mockResolvedValue(false);
        await expect(callbacks.error(selected, closing())).resolves.toBe(false);
        expect(services.databaseEvents.onAfterDatabaseRecovery).not.toHaveBeenCalled();
        expect(services.appLifecycle.onResuming).not.toHaveBeenCalled();
        database.readiness.capture.mockReturnValue({ isCurrent: () => true });
        await expect(callbacks.foreground()).resolves.toBe(false);
        expect(services.fileProcessing.commitPendingFileEvents).toHaveBeenCalledOnce();
    });

    it("allows shutdown flushing and rejects a recovery still waiting for file work", async () => {
        const { callbacks, selected, database, dispatch, services } = setup();
        database.canReadCurrentDatabaseInfo.mockRejectedValue(closing());
        let finish!: () => void;
        dispatch.pauseDispatch.mockReturnValueOnce(
            new Promise<void>((resolve) => {
                finish = resolve;
            })
        );
        const recovery = callbacks.error(selected, closing());
        await vi.waitFor(() => expect(dispatch.pauseDispatch).toHaveBeenCalledOnce());
        await callbacks.unload();
        finish();
        await expect(recovery).resolves.toBe(false);
        expect(dispatch.resumeDispatch).toHaveBeenCalledOnce();
        expect(database.reopenDatabase).not.toHaveBeenCalled();
        expect(services.appLifecycle.onResuming).not.toHaveBeenCalled();
    });
});
