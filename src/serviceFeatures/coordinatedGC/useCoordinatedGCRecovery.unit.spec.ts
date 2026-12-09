import { expect, it, vi } from "vitest";
import { LOG_LEVEL_NOTICE } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import { DEFAULT_SETTINGS, REMOTE_COUCHDB, REMOTE_MINIO } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { handlers } from "@vrtmrz/livesync-commonlib/compat/services/lib/HandlerUtils";
import {
    GCCatchUpRequiredError,
    NO_INTERACTION,
    REPLICATION_PROGRESS_PRESENTATIONS,
    USER_INITIATED_REPLICATION_AUTHORITY,
    replicationFailed,
    type ActiveReplicatorContext,
    type ReplicationFailureRequest,
} from "@vrtmrz/livesync-commonlib/replication";
import { UICommandRegistry } from "@vrtmrz/livesync-commonlib/ui-commands";
import { getCouchDBReplicatorConfigurationIdentity } from "@/common/core/replication/configurationIdentity.ts";
import { OPEN_COORDINATED_GC } from "./command.ts";
import { openCoordinatedGCDialog } from "./openCoordinatedGCDialog.ts";
import { useCoordinatedGCRecovery } from "./useCoordinatedGCRecovery.ts";

vi.mock("./openCoordinatedGCDialog.ts", () => ({ openCoordinatedGCDialog: vi.fn() }));

function fixture() {
    const onReplicationFailed =
        handlers<{ onReplicationFailed(request: ReplicationFailureRequest): Promise<boolean> }>()
            .bailFirstFailure("onReplicationFailed");
    const failedSetting = {
        ...DEFAULT_SETTINGS,
        remoteType: REMOTE_COUCHDB,
        couchDB_URI: "https://example.test",
        couchDB_DBNAME: "vault",
        useCoordinatedGC: true,
        useEden: false,
    };
    const failedContext = {
        configurationIdentity: getCouchDBReplicatorConfigurationIdentity(failedSetting),
    } as ActiveReplicatorContext;
    let publication = failedContext;
    let setting: typeof DEFAULT_SETTINGS = { ...failedSetting };
    const central = vi.fn(async () => false);
    const addLog = vi.fn();
    const openDialogue = vi.mocked(openCoordinatedGCDialog);
    openDialogue.mockReset().mockResolvedValue(undefined);
    onReplicationFailed.addHandler(central);
    const onUnload = handlers<{ onUnload(): Promise<boolean> }>().all("onUnload");
    const onInitialise = handlers<{ onInitialise(): Promise<boolean> }>().all("onInitialise");
    const addCommand = vi.fn<(command: { checkCallback(checking: boolean): boolean }) => void>();
    const isDatabaseReady = vi.fn(() => true);
    const commands = new UICommandRegistry();
    const host = {
        services: {
            API: { addCommand, addLog },
            database: { isDatabaseReady },
            UI: { commands },
            appLifecycle: { onInitialise, onUnload },
            replication: { onReplicationFailed },
            replicator: { runWithActiveReplicatorContext: async (work: (active: ActiveReplicatorContext) => unknown) =>
                await work(publication) },
            setting: { currentSettings: () => setting },
        },
    } as unknown as Parameters<typeof useCoordinatedGCRecovery>[0];
    useCoordinatedGCRecovery(host);
    function dispatch(error: Error, interaction: ReplicationFailureRequest["interaction"] = USER_INITIATED_REPLICATION_AUTHORITY) {
        return onReplicationFailed({
            context: failedContext,
            outcome: replicationFailed(error),
            setting: failedSetting,
            progressPresentation: REPLICATION_PROGRESS_PRESENTATIONS.NOTICE,
            interaction,
        });
    }
    return {
        dispatch,
        central,
        openDialogue,
        host,
        commands,
        onInitialise,
        onUnload,
        addCommand,
        addLog,
        isDatabaseReady,
        setRemote: (remoteType: typeof DEFAULT_SETTINGS.remoteType) => { setting = { ...setting, remoteType }; },
        configureCouchDB: (couchDB_URI = "https://example.test", couchDB_DBNAME = "vault") => {
            setting = { ...setting, remoteType: REMOTE_COUCHDB, couchDB_URI, couchDB_DBNAME };
        },
        setGCEnabled: (useCoordinatedGC: boolean) => { setting = { ...setting, useCoordinatedGC }; },
        replacePublication: () => { publication = { ...failedContext }; },
        toggleEden: () => { setting = { ...setting, useEden: !setting.useEden }; },
    };
}

it("runs GC recovery before a central handler that stops the chain and passes unrelated errors onward", async () => {
    const { dispatch, openDialogue, central, host } = fixture();
    const error = new GCCatchUpRequiredError("Apply the newer Coordinated GC generation.");
    await expect(dispatch(Object.assign(new Error("transfer aborted"), { cause: error }))).resolves.toBe(false);
    expect(openDialogue).toHaveBeenCalledExactlyOnceWith(host, error.message, expect.any(AbortSignal));
    expect(central).not.toHaveBeenCalled();
    await expect(dispatch(new Error("connection failed"))).resolves.toBe(false);
    expect(central).toHaveBeenCalledOnce();
    expect(openDialogue).toHaveBeenCalledOnce();
});

it.each(["forbidden", "no permission", "new publication", "new remote", "new remote type", "opt-out"] as const)(
    "does not open recovery after a GC veto with %s",
    async (reason) => {
        const { dispatch, openDialogue, central, replacePublication, configureCouchDB, setRemote, setGCEnabled } = fixture();
        if (reason === "new publication") replacePublication();
        if (reason === "new remote") configureCouchDB("https://example.test", "replacement");
        if (reason === "new remote type") setRemote(REMOTE_MINIO);
        if (reason === "opt-out") setGCEnabled(false);
        const interaction = reason === "forbidden" ? NO_INTERACTION : {
            ...USER_INITIATED_REPLICATION_AUTHORITY,
            permissions: { ...USER_INITIATED_REPLICATION_AUTHORITY.permissions, failureRecovery: reason !== "no permission" },
        };
        await expect(dispatch(new GCCatchUpRequiredError("Apply the newer Coordinated GC generation."), interaction)).resolves.toBe(false);
        expect(openDialogue).not.toHaveBeenCalled();
        expect(central).not.toHaveBeenCalled();
    }
);


it("opens recovery for the current publication after only Eden changes", async () => {
    const { dispatch, openDialogue, host, toggleEden } = fixture();
    toggleEden();
    const error = new GCCatchUpRequiredError("Apply the newer Coordinated GC generation.");

    await expect(dispatch(error)).resolves.toBe(false);

    expect(openDialogue).toHaveBeenCalledExactlyOnceWith(host, error.message, expect.any(AbortSignal));
    expect(host.services.setting.currentSettings().useEden).toBe(true);
});

it("unregisters maintenance and recovery and signals the open dialogue when the host unloads", async () => {
    const { dispatch, commands, onUnload, openDialogue, central } = fixture();
    await expect(commands.invoke(OPEN_COORDINATED_GC, undefined)).resolves.toMatchObject({ status: "handled" });
    const signal = openDialogue.mock.calls[0][2];
    expect(signal.aborted).toBe(false);

    await expect(onUnload()).resolves.toBe(true);

    expect(signal.aborted).toBe(true);
    await expect(commands.invoke(OPEN_COORDINATED_GC, undefined)).resolves.toEqual({ status: "unavailable" });
    await dispatch(new GCCatchUpRequiredError("Apply the newer Coordinated GC generation."));
    expect(central).toHaveBeenCalledOnce();
    expect(openDialogue).toHaveBeenCalledOnce();
});


it("registers the recycle command on initialise and opens Coordinated GC only on execution", async () => {
    const { addCommand, commands, onInitialise, openDialogue, configureCouchDB, setGCEnabled } = fixture();
    configureCouchDB();
    setGCEnabled(true);
    const invoke = vi.spyOn(commands, "invoke");
    expect(addCommand).not.toHaveBeenCalled();
    await onInitialise();
    expect(addCommand).toHaveBeenCalledExactlyOnceWith({
        id: "coordinated-gc",
        name: "Coordinated Garbage Collection",
        icon: "recycle",
        checkCallback: expect.any(Function),
    });
    const [{ checkCallback }] = addCommand.mock.calls[0];
    expect(checkCallback(true)).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
    expect(checkCallback(false)).toBe(true);
    expect(invoke).toHaveBeenCalledExactlyOnceWith(OPEN_COORDINATED_GC, undefined);
    await vi.waitFor(() => expect(openDialogue).toHaveBeenCalledOnce());
});

it("requires opt-in, a configured CouchDB remote, and a ready database for the palette command", async () => {
    const { addCommand, commands, onInitialise, onUnload, isDatabaseReady, setRemote, setGCEnabled, configureCouchDB } = fixture();
    const invoke = vi.spyOn(commands, "invoke");
    await onInitialise();
    expect(addCommand).toHaveBeenCalledOnce();
    const [{ checkCallback }] = addCommand.mock.calls[0];
    setRemote(REMOTE_MINIO);
    expect(checkCallback(true)).toBe(false);
    configureCouchDB("", "");
    setGCEnabled(true);
    expect(checkCallback(true)).toBe(false);
    expect(checkCallback(false)).toBe(false);
    configureCouchDB(" ", "vault");
    expect(checkCallback(true)).toBe(false);
    configureCouchDB("https://example.test", " ");
    expect(checkCallback(true)).toBe(false);
    configureCouchDB();
    setGCEnabled(false);
    expect(checkCallback(true)).toBe(false);
    expect(checkCallback(false)).toBe(false);
    setGCEnabled(true);
    isDatabaseReady.mockReturnValue(false);
    expect(checkCallback(true)).toBe(false);
    isDatabaseReady.mockReturnValue(true);
    expect(checkCallback(true)).toBe(true);
    await onUnload();
    expect(checkCallback(true)).toBe(false);
    expect(checkCallback(false)).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
    await onInitialise();
    expect(addCommand).toHaveBeenCalledOnce();
});

it("logs palette invocation failures as Notices", async () => {
    const { addCommand, addLog, onInitialise, openDialogue, configureCouchDB, setGCEnabled } = fixture();
    configureCouchDB();
    setGCEnabled(true);
    const failure = new Error("Could not open the Coordinated GC dialogue.");
    openDialogue.mockRejectedValueOnce(failure);
    await onInitialise();
    expect(addCommand).toHaveBeenCalledOnce();
    const [{ checkCallback }] = addCommand.mock.calls[0];
    expect(checkCallback(false)).toBe(true);
    await vi.waitFor(() => expect(addLog).toHaveBeenCalledExactlyOnceWith(failure.message, LOG_LEVEL_NOTICE, ""));
});
