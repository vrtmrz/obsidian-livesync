import { GCRemoteMismatchError, runCoordinatedGCCollection, useCoordinatedGCFeature } from "@vrtmrz/livesync-commonlib/replication";
import PouchDB from "pouchdb-core";
import MemoryAdapter from "pouchdb-adapter-memory";
import { UICommandRegistry } from "@vrtmrz/livesync-commonlib/ui-commands";
import { OPEN_COORDINATED_GC } from "@/serviceFeatures/coordinatedGC/command.ts";
import { useCoordinatedGCRecovery } from "@/serviceFeatures/coordinatedGC/useCoordinatedGCRecovery.ts";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
    closeOnLifecycleTransition,
    type CoordinatedGCDialogOptions,
} from "@/serviceFeatures/coordinatedGC/dialogView.ts";
vi.mock("@/serviceFeatures/coordinatedGC/CoordinatedGCDialog.svelte", () => ({ default: () => {} }));

const maintenanceHarness = vi.hoisted(() => ({
    createdSettings: [] as Array<{
        name: string;
        buttonText?: string;
        click?: () => Promise<void>;
        toggleKey?: string;
        disabled?: boolean;
        onUpdate?: () => { visibility?: boolean; disabled?: boolean };
    }>,
    buttons: [] as Array<{ text?: string; click: () => Promise<void> }>,
    logger: vi.fn(),
    notice: vi.fn(),
    CouchDBReplicator: class {},
}));

vi.mock("@/common/events.ts", () => ({
    EVENT_REQUEST_PERFORM_GC_V3: "request-gc-v3",
    eventHub: { emitEvent: vi.fn() },
}));
vi.mock("@/common/translation", () => ({
    $msg: (message: string, replacements?: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(replacements ?? {})) {
            message = message.split(String.fromCharCode(36) + "{" + key + "}").join(String(value));
        }
        return message;
    },
}));
vi.mock("@/deps.ts", () => ({
    Notice: class {
        constructor(message: string) {
            maintenanceHarness.notice(message);
        }
    },
}));
vi.mock("@/serviceFeatures/setupObsidian/settingsReset.ts", () => ({
    createCoreSettingsAfterFullReset: vi.fn(),
    createEditingSettingsAfterFullReset: vi.fn(),
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/common/logger", async (original) => ({
    ...(await original<object>()),
    LOG_LEVEL_NOTICE: "notice",
    Logger: maintenanceHarness.logger,
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/common/types", async (original) => ({
    ...(await original<object>()),
    FlagFilesHumanReadable: {
        FETCH_ALL: "fetch-all",
        REBUILD_ALL: "rebuild-all",
    },
    FlagFilesOriginal: { SUSPEND_ALL: "suspend-all" },
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/common/utils", async (original) => ({
    ...(await original<object>()),
    fireAndForget: (operation: Promise<unknown>) => operation,
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/replication/couchdb/LiveSyncReplicator", () => ({
    LiveSyncCouchDBReplicator: maintenanceHarness.CouchDBReplicator,
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/replication/journal/LiveSyncJournalReplicator", () => {
    class LiveSyncJournalReplicator {}
    return {
        LiveSyncJournalReplicator,
        isLiveSyncJournalReplicator: (value: unknown) => value instanceof LiveSyncJournalReplicator,
    };
});
vi.mock("./LiveSyncSetting.ts", () => ({
    LiveSyncSetting: class {
        name = "";
        buttonText?: string;
        click?: () => Promise<void>;
        toggleKey?: string;
        disabled?: boolean;
        onUpdate?: () => { visibility?: boolean; disabled?: boolean };

        constructor() {
            maintenanceHarness.createdSettings.push(this);
        }

        setName(name: string) {
            this.name = name;
            return this;
        }

        setDesc() {
            return this;
        }

        autoWireToggle(key: string) {
            this.toggleKey = key;
            return this;
        }

        addButton(callback: (button: this) => void) {
            callback(this);
            return this;
        }

        setButtonText(text: string) {
            this.buttonText = text;
            return this;
        }

        setDisabled(disabled: boolean) {
            this.disabled = disabled;
            return this;
        }

        setCta() {
            return this;
        }

        onClick(callback: () => Promise<void>) {
            this.click = callback;
            maintenanceHarness.buttons.push({ text: this.buttonText, click: callback });
            return this;
        }

        addOnUpdate(onUpdate: () => { visibility?: boolean; disabled?: boolean }) {
            this.onUpdate = onUpdate;
            return this;
        }
    },
}));
vi.mock("./SettingPane", () => ({
    visibleOnly: vi.fn(() => vi.fn()),
}));
vi.mock("./settingComponentStyles.ts", () => ({
    setButtonDestructiveState: vi.fn(<T>(button: T, _isDestructive = true) => button),
}));

import { LiveSyncJournalReplicator } from "@vrtmrz/livesync-commonlib/compat/replication/journal/LiveSyncJournalReplicator";
import { DEFAULT_SETTINGS, MILESTONE_DOCID } from "@vrtmrz/livesync-commonlib/compat/common/types";
import {
    enrolGCDevice,
    rejoinGCDevice,
    removeGCDevice,
    physicalDatabaseId,
    readCouchDBGCRemoteId,
    readCouchDBGCControl,
} from "@vrtmrz/livesync-commonlib/replication";
import { paneMaintenance } from "./PaneMaintenance.ts";
import { setButtonDestructiveState } from "./settingComponentStyles.ts";

PouchDB.plugin(MemoryAdapter);

afterEach(async () => {
    await Promise.all(gcDatabases.splice(0).map((db) => db.destroy()));
    maintenanceHarness.buttons.length = 0;
    maintenanceHarness.createdSettings.length = 0;
    maintenanceHarness.logger.mockClear();
    maintenanceHarness.notice.mockClear();
    vi.clearAllMocks();
});

type TestStoppedJournal = Readonly<{ key: string; stage: string }>;
type ConfirmationOptions = { title: string; defaultOption: "No" };
type AskYesNoDialog = (message: string, options: ConfirmationOptions) => Promise<"yes" | "no">;

function createJournalReplicator(stoppedJournal: TestStoppedJournal | undefined, result = true) {
    const getStoppedJournal = vi.fn(() => stoppedJournal);
    const skipStoppedJournalAndResume = vi.fn(async (_settings: unknown, _snapshot: unknown) => result);
    const replicator = Object.assign(new LiveSyncJournalReplicator({} as never), {
        getStoppedJournal,
        skipStoppedJournalAndResume,
    });
    return { replicator, getStoppedJournal, skipStoppedJournalAndResume };
}

function createSyncingPane(replicator: unknown, askYesNoDialog: AskYesNoDialog = async () => "no") {
    const settings = { databaseName: "test-database" };
    const onlyOnMinIO = vi.fn(() => ({ visibility: true }));
    const confirmation = vi.fn(askYesNoDialog);
    const host = {
        core: { replicator, settings, confirm: { askYesNoDialog: confirmation } },
        editingSettings: settings,
        createEl: vi.fn(),
        getMinioJournalSyncClient: vi.fn(),
        onlyOnCouchDB: vi.fn(),
        onlyOnCouchDBOrMinIO: vi.fn(),
        onlyOnMinIO,
        services: { replication: { markLocked: vi.fn(), markUnlocked: vi.fn() } },
    };
    const addPanel = vi.fn((_parent: HTMLElement, heading: string) => ({
        then(callback: (paneEl: HTMLElement) => void) {
            if (heading === "Syncing") {
                callback({} as HTMLElement);
            }
            return Promise.resolve();
        },
    }));

    paneMaintenance.call(host as never, {} as HTMLElement, { addPanel } as never);

    const setting = maintenanceHarness.createdSettings.find(({ name }) => name === "Skip stopped Journal and resume");
    if (!setting?.click) {
        throw new Error("Skip stopped Journal action was not registered");
    }
    return { setting, click: setting.click, host, settings, askYesNoDialog: confirmation, onlyOnMinIO };
}

it("reports a refusal from Send chunks without rejecting the settings callback", async () => {
    const sendChunks = vi
        .fn()
        .mockRejectedValue(new Error("Sending all chunks directly is unavailable when Coordinated GC is enabled."));
    const replicator = Object.assign(new maintenanceHarness.CouchDBReplicator(), { sendChunks });
    const { settings } = createSyncingPane(replicator);
    const action = maintenanceHarness.createdSettings.find(({ name }) => name === "Resend");
    expect(action?.click).toBeDefined();
    await action?.click?.();
    expect(sendChunks).toHaveBeenCalledExactlyOnceWith(settings, undefined, true, 0);
    expect(maintenanceHarness.logger).toHaveBeenCalledWith(
        "Could not send Chunks. Sending all chunks directly is unavailable when Coordinated GC is enabled.",
        "notice"
    );
});

const gcDatabases: PouchDB.Database[] = [];
function openGCDatabase() {
    const db = new PouchDB(crypto.randomUUID(), { adapter: "memory" });
    gcDatabases.push(db);
    return db;
}

function createDialogueLifecycleHook<Args extends unknown[] = []>() {
    type Handler = (...args: Args) => void | boolean | Promise<boolean>;
    const handlers = new Set<Handler>();
    return {
        addHandler: vi.fn((handler: Handler, { signal }: { signal: AbortSignal }) => {
            if (signal.aborted) return;
            handlers.add(handler);
            signal.addEventListener("abort", () => handlers.delete(handler), { once: true });
        }),
        async fire(...args: Args) {
            return await Promise.all([...handlers].map((handler) => handler(...args)));
        },
    };
}

async function createCoordinatedPane() {
    const local = openGCDatabase();
    const remote = openGCDatabase();
    await remote.put({ _id: MILESTONE_DOCID, created: 1 });
    const remoteId = (await readCouchDBGCRemoteId(remote))!;
    const member = { deviceId: "device", databaseId: await physicalDatabaseId(local) };
    await enrolGCDevice({ remote, remoteId }, member);
    const settings = { ...DEFAULT_SETTINGS, couchDB_DBNAME: "first", useCoordinatedGC: true, readChunksOnline: false, useEden: false };
    const owner = { localDatabase: local, isReady: true };
    const close = vi.fn(async () => {});
    const connection = { db: remote, close, info: await remote.info() };
    const open = vi.fn(async () => connection);
    const stop = vi.fn(async () => ({ status: "completed" as const }));
    const replicator = Object.assign(new maintenanceHarness.CouchDBReplicator(), {
        nodeid: member.deviceId,
        isMobile: () => false,
        connectRemoteCouchDBWithSetting: open,
    });
    const publication = {
        replicator,
        configurationIdentity: settings.couchDB_DBNAME,
        provider: {
            isConfigured: () => true,
            configurationIdentity: (current: typeof settings) => current.couchDB_DBNAME,
            stopActiveTransfer: { kind: "supported", run: stop },
        },
    };
    const dialogManagerOpen = vi.fn(async (_component: object, _options: CoordinatedGCDialogOptions) => "close");
    const hooks = {
        onCloseDatabase: createDialogueLifecycleHook(),
        onResetDatabase: createDialogueLifecycleHook(),
        onBeforeDatabaseRecovery: createDialogueLifecycleHook(),
        onBeforeReplicatorPublication: createDialogueLifecycleHook(),
    };
    const remoteService = {
        setCouchDBTransferParticipant(
            participant: Parameters<typeof runCoordinatedGCCollection>[0]["couchDBTransferParticipant"]
        ) {
            Object.assign(this, { couchDBTransferParticipant: participant });
        },
    };
    const commands = new UICommandRegistry();
    const onUnload = createDialogueLifecycleHook();
    const services = {
        API: { addCommand: vi.fn(), addLog: maintenanceHarness.logger },
        UI: { commands, dialogManager: { open: dialogManagerOpen } },
        appLifecycle: { onInitialise: createDialogueLifecycleHook(), onUnload, onBeforeUnload: createDialogueLifecycleHook() },
        databaseEvents: hooks,
        database: { localDatabaseDirect: owner, isDatabaseReady: () => owner.isReady },
        setting: {
            currentSettings: () => settings,
            onBeforeSaveSettingData: createDialogueLifecycleHook<[typeof settings]>(),
            onSettingChanged: createDialogueLifecycleHook<[typeof settings]>(),
            onSettingSaved: createDialogueLifecycleHook<[typeof settings]>(),
        },
        context: { events: { emitEvent: vi.fn() } },
        replicator: {
            onBeforeReplicatorPublication: hooks.onBeforeReplicatorPublication,
            runWithActiveReplicatorContext: vi.fn(
                async (work: (value: typeof publication) => Promise<unknown>) => await work(publication)
            ),
            finiteReplicationActivityCount: { value: 0 },
        },
        replication: {
            suspendPeerTransport: vi.fn(async () => []),
            setPeerCompatibility: vi.fn(),
            onReplicationFailed: { addHandler: vi.fn() },
        },
        remote: remoteService,
    };
    const featureRegistration = { addHandler: vi.fn() };
    useCoordinatedGCFeature({
        services: {
            ...services,
            databaseEvents: {
                onBeforeResetDatabase: featureRegistration,
                onCloseDatabase: featureRegistration,
                onResetDatabase: featureRegistration,
                onBeforeDatabaseRecovery: featureRegistration,
            },
            replication: { ...services.replication, parseSynchroniseResult: featureRegistration },
            appLifecycle: { onBeforeUnload: featureRegistration },
        } as unknown as Parameters<typeof useCoordinatedGCFeature>[0]["services"],
        serviceModules: {},
    });
    const onlyOnCouchDB = vi.fn(() => ({ visibility: true }));
    const host = { createEl: vi.fn(), onlyOnCouchDB, services, editingSettings: settings };
    const maintenanceHost = host as unknown as Parameters<typeof useCoordinatedGCRecovery>[0];
    useCoordinatedGCRecovery(maintenanceHost);
    let rows: typeof maintenanceHarness.createdSettings = [];
    const addPanel = vi.fn((_parent: HTMLElement, heading: string, _build?: unknown, _onUpdate?: unknown) => ({
        then(callback: (panel: HTMLElement) => void) {
            if (heading === "Coordinated Garbage Collection") {
                const start = maintenanceHarness.createdSettings.length;
                callback({} as HTMLElement);
                rows = maintenanceHarness.createdSettings.slice(start);
            } else if (heading === "Syncing" || heading === "Garbage Collection V3 (Beta)") {
                callback({} as HTMLElement);
            }
        },
    }));
    const render = () => {
        paneMaintenance.call(host as never, {} as HTMLElement, { addPanel } as never);
        const row = rows.find(({ name }) => name === "Manage Coordinated Garbage Collection");
        if (!row?.click) {
            throw new Error("The Coordinated GC dialogue was not registered.");
        }
        return row.click;
    };
    const openMaintenance = async (): Promise<CoordinatedGCDialogOptions> => {
        const shown = promiseWithResolvers<CoordinatedGCDialogOptions>();
        const dismissed = promiseWithResolvers<"close">();
        dialogManagerOpen.mockImplementationOnce(async (_component, dialogue) => {
            shown.resolve(dialogue);
            return await dismissed.promise;
        });
        const opening = render()();
        onTestFinished(async () => {
            dismissed.resolve("close");
            await opening;
        });
        return await shown.promise;
    };
    return {
        local,
        remote,
        settings,
        remoteId,
        member,
        owner,
        connection,
        open,
        close,
        stop,
        services,
        publication,
        render,
        hooks,
        dialogManagerOpen,
        openMaintenance,
        addPanel,
        onlyOnCouchDB,
    };
}

it("adds a CouchDB panel before Syncing and defers remote I/O to the dialogue's status check", async () => {
    const { open, close, render, openMaintenance, dialogManagerOpen, addPanel, onlyOnCouchDB } = await createCoordinatedPane();
    render();
    const panels = addPanel.mock.calls.map(([, heading]) => heading);
    const resetPanel = panels.indexOf("Reset Synchronisation information");
    expect(resetPanel).toBeGreaterThanOrEqual(0);
    expect(panels.slice(resetPanel, resetPanel + 3)).toEqual([
        "Reset Synchronisation information", "Coordinated Garbage Collection", "Syncing",
    ]);
    expect(addPanel.mock.calls[resetPanel + 1][3]).toBe(onlyOnCouchDB);
    expect(open).not.toHaveBeenCalled();

    const dialogue = await openMaintenance();
    expect(dialogManagerOpen).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
    await expect(dialogue.checkStatus()).resolves.toMatchObject({ isSetUp: true, enrolled: true });
    expect(open).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
});

it("wires the opt-in above Manage and uses it to disable conflicting maintenance actions", async () => {
    const { settings, render, open, dialogManagerOpen } = await createCoordinatedPane();
    settings.useCoordinatedGC = false;
    render();
    const rows = maintenanceHarness.createdSettings;
    const manageIndex = rows.findIndex(({ name }) => name === "Manage Coordinated Garbage Collection");
    expect(rows[manageIndex - 1]).toMatchObject({ toggleKey: "useCoordinatedGC" });
    const manage = rows[manageIndex];
    expect(manage.buttonText).toBe("Manage");
    const resend = rows.find(({ name }) => name === "Resend");
    const legacyGC = rows.find(({ name }) => name === "Perform Garbage Collection");
    expect([manage.disabled, resend?.disabled, legacyGC?.disabled]).toEqual([true, false, false]);
    expect(manage.onUpdate?.()?.disabled).toBe(true);
    expect(resend?.onUpdate?.()).toMatchObject({ visibility: true, disabled: false });
    expect(legacyGC?.onUpdate?.()?.disabled).toBe(false);

    settings.useCoordinatedGC = true;
    expect(manage.onUpdate?.()?.disabled).toBe(false);
    expect(resend?.onUpdate?.()).toMatchObject({ visibility: true, disabled: true });
    expect(setButtonDestructiveState).toHaveBeenCalledWith(resend, false);
    expect(legacyGC?.onUpdate?.()?.disabled).toBe(true);
    expect(dialogManagerOpen).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
});

it.each(["before", "after"])("refuses collection when a finite transfer is active %s stopping sync", async (when) => {
    const { local, remote, stop, services, openMaintenance, close } = await createCoordinatedPane();
    await local.put({ _id: "h:local", type: "leaf", data: "unpublished" });
    await remote.put({ _id: "h:unused", type: "leaf", data: "remote" });
    if (when === "before") {
        services.replicator.finiteReplicationActivityCount.value = 1;
    } else {
        stop.mockImplementationOnce(async () => {
            services.replicator.finiteReplicationActivityCount.value = 1;
            return { status: "completed" };
        });
    }

    const maintenance = await openMaintenance();
    const { target } = await maintenance.checkStatus();
    if (!target) {
        throw new Error("The test status has no observed target.");
    }
    close.mockClear();
    await expect(maintenance.collect(target)).rejects.toMatchObject({
        message: expect.stringContaining("after synchronisation finishes"),
    });

    expect(stop).toHaveBeenCalledTimes(when === "before" ? 0 : 1);
    expect(services.context.events.emitEvent).toHaveBeenCalledTimes(when === "before" ? 0 : 1);
    expect(services.replication.suspendPeerTransport).not.toHaveBeenCalled();
    await expect(remote.get("h:unused")).resolves.toMatchObject({ data: "remote" });
    expect(await readCouchDBGCControl(remote)).toMatchObject({ state: "open", completedGeneration: 0 });
    expect(close).toHaveBeenCalledOnce();
});

it.each(["at entry", "after opening"])(
    "refuses enrolment while the same local database is unready %s",
    async (when) => {
        const { remote, remoteId, member, owner, connection, open, close, openMaintenance } = await createCoordinatedPane();
        await removeGCDevice({ remote, remoteId }, member);
        const maintenance = await openMaintenance();
        const { target } = await maintenance.checkStatus();
        if (!target) throw new Error("The test status has no membership target.");
        open.mockClear();
        close.mockClear();
        if (when === "at entry") {
            owner.isReady = false;
        } else {
            open.mockImplementationOnce(async () => {
                owner.isReady = false;
                return connection;
            });
        }

        await expect(maintenance.enrol(target)).rejects.toThrow("database or settings changed");

        expect(await readCouchDBGCControl(remote)).toMatchObject({ members: [] });
        expect(open).toHaveBeenCalledTimes(when === "at entry" ? 0 : 1);
        expect(close).toHaveBeenCalledTimes(when === "at entry" ? 0 : 1);
    }
);

it.each(["physical database", "remote configuration"])(
    "does not collect against a replacement after the target switches %s",
    async (changed) => {
        const { remote, remoteId, member, owner, settings, open, openMaintenance } = await createCoordinatedPane();
        // The dialogue fixes this identity when it displays the confirmation.
        const maintenance = await openMaintenance();
        const { target } = await maintenance.checkStatus();
        if (!target) throw new Error("The test status has no membership target.");
        open.mockClear();

        let currentRemote = remote;
        let currentMember = member;
        if (changed === "physical database") {
            owner.localDatabase = openGCDatabase();
            currentMember = { ...member, databaseId: await physicalDatabaseId(owner.localDatabase) };
            await rejoinGCDevice({ remote, remoteId }, currentMember);
        } else {
            settings.couchDB_DBNAME = "second";
            currentRemote = openGCDatabase();
            await currentRemote.put({ _id: MILESTONE_DOCID, created: 2 });
            await enrolGCDevice(
                { remote: currentRemote, remoteId: (await readCouchDBGCRemoteId(currentRemote))! },
                member
            );
            open.mockResolvedValueOnce({
                db: currentRemote,
                close: vi.fn(async () => {}),
                info: await currentRemote.info(),
            });
        }
        await expect(maintenance.collect(target)).rejects.toBeInstanceOf(GCRemoteMismatchError);

        expect(await readCouchDBGCControl(currentRemote)).toMatchObject({ members: [currentMember] });
        expect(open).not.toHaveBeenCalled();
    }
);

it("refreshes from the current settings and physical database for each operation", async () => {
    const { settings, owner, openMaintenance, services } = await createCoordinatedPane();
    const maintenance = await openMaintenance();
    const initial = await maintenance.checkStatus();
    expect(initial).toMatchObject({ useEden: false, enrolled: true });

    settings.useEden = true;
    await services.setting.onSettingChanged.fire(settings);
    owner.localDatabase = openGCDatabase();
    const databaseId = await physicalDatabaseId(owner.localDatabase);
    const refreshed = await maintenance.checkStatus();

    expect(refreshed).toMatchObject({ useEden: true, enrolled: false, target: { databaseId } });
    expect(refreshed.guidance).toEqual([expect.stringContaining("Incubate Chunks in Document")]);
    expect(refreshed.target?.databaseId).not.toBe(initial.target?.databaseId);
});

it("cancels membership before its write when settings are about to be saved", async () => {
    const { remote, remoteId, member, openMaintenance, services, settings } = await createCoordinatedPane();
    await removeGCDevice({ remote, remoteId }, member);
    const maintenance = await openMaintenance();
    const { target } = await maintenance.checkStatus();
    if (!target) throw new Error("Missing observed target");
    const reader: {
        get(id: string, options?: PouchDB.Core.GetOptions): Promise<PouchDB.Core.ExistingDocument<object>>;
    } = remote;
    const get = reader.get.bind(reader);
    let milestoneReads = 0;
    const read = vi.spyOn(reader, "get").mockImplementation(async (id, options) => {
        const document = await get(id, options ?? {});
        if (id === MILESTONE_DOCID && ++milestoneReads === 2) {
            await services.setting.onBeforeSaveSettingData.fire({ ...settings, useCoordinatedGC: false });
        }
        return document;
    });
    const put = vi.spyOn(remote, "put");
    try {
        await expect(maintenance.enrol(target)).rejects.toThrow("database or settings changed");
        expect(put).not.toHaveBeenCalled();
        expect(milestoneReads).toBe(2);
    } finally {
        read.mockRestore();
        put.mockRestore();
    }
});

it("does not reopen the dialogue during a status operation started before a redraw", async () => {
    const { open, close, connection, render, dialogManagerOpen } = await createCoordinatedPane();
    const opening = promiseWithResolvers<void>();
    const release = promiseWithResolvers<void>();
    const dismissed = promiseWithResolvers<"close">();
    open.mockImplementationOnce(async () => {
        opening.resolve();
        await release.promise;
        return connection;
    });
    dialogManagerOpen.mockImplementationOnce(async (_component, dialogue) => {
        // An external close can settle the dialogue while its status request is still pending.
        void dialogue.checkStatus().catch(() => {});
        return await dismissed.promise;
    });
    const checking = render()();
    await opening.promise;
    try {
        const [, dialogue] = dialogManagerOpen.mock.calls[0];
        await expect(dialogue.checkStatus()).rejects.toThrow("already in progress");
        const closed = promiseWithResolvers<void>();
        const detachClose = closeOnLifecycleTransition(dialogue.closeSignal, () => closed.resolve());
        dismissed.resolve("close");
        await closed.promise;
        detachClose();
        await render()();
        expect(dialogManagerOpen).toHaveBeenCalledOnce();
        expect(open).toHaveBeenCalledOnce();
        expect(close).not.toHaveBeenCalled();
        await expect(dialogue.checkStatus()).rejects.toThrow("database or settings changed");
    } finally {
        dismissed.resolve("close");
        release.resolve();
        await checking;
    }
    await render()();
    expect(dialogManagerOpen).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledOnce();
});

it("suppresses duplicate openings on the same host while allowing another host to open", async () => {
    const first = await createCoordinatedPane();
    const second = await createCoordinatedPane();
    const shown = promiseWithResolvers<void>();
    const release = promiseWithResolvers<"close">();
    first.dialogManagerOpen.mockImplementationOnce(async () => {
        shown.resolve();
        return await release.promise;
    });

    const opening = first.render()();
    try {
        await shown.promise;
        await first.services.UI.commands.invoke(OPEN_COORDINATED_GC, { initialNotice: "Apply Coordinated GC" });
        await second.render()();
        expect(first.dialogManagerOpen).toHaveBeenCalledOnce();
        expect(second.dialogManagerOpen).toHaveBeenCalledOnce();
    } finally {
        release.resolve("close");
        await opening;
    }
});

it.each(["onCloseDatabase", "onResetDatabase", "onBeforeDatabaseRecovery", "onBeforeReplicatorPublication"] as const)(
    "closes the dialogue on %s and detaches all lifecycle handlers",
    async (event) => {
        const { render, dialogManagerOpen, hooks } = await createCoordinatedPane();
        const shown = promiseWithResolvers<void>();
        const dismissed = promiseWithResolvers<string>();
        const setResult = vi.fn((result: "close") => dismissed.resolve(result));
        dialogManagerOpen.mockImplementationOnce(async (_component, dialogue) => {
            const detach = closeOnLifecycleTransition(dialogue.closeSignal, setResult);
            shown.resolve();
            try {
                return await dismissed.promise;
            } finally {
                detach();
            }
        });
        const opening = render()();
        await shown.promise;
        try {
            expect(await hooks[event].fire()).toEqual([true]);
            expect(setResult).toHaveBeenCalledExactlyOnceWith("close");
            await opening;
            for (const hook of Object.values(hooks)) {
                expect(hook.addHandler).toHaveBeenCalledOnce();
                expect(hook.addHandler.mock.calls[0][1].signal.aborted).toBe(true);
                await expect(hook.fire()).resolves.toEqual([]);
            }
        } finally {
            dismissed.resolve("close");
            await opening;
        }
    }
);

it.each([
    ["collect", false],
    ["catchUp", false],
    ["collect", true],
    ["catchUp", true],
] as const)(
    "cancels queued %s when the dialogue's replicator is replaced (with manual close=%s)",
    async (action, manuallyClose) => {
        const { render, dialogManagerOpen, hooks, services, publication, connection, stop, remote, member } =
            await createCoordinatedPane();
        const shown = promiseWithResolvers<CoordinatedGCDialogOptions>();
        const queued = promiseWithResolvers<void>();
        const published = promiseWithResolvers<void>();
        const dismissed = promiseWithResolvers<string>();
        const openReplacement = vi.fn(async () => connection);
        const replacement = Object.assign(new maintenanceHarness.CouchDBReplicator(), {
            nodeid: member.deviceId,
            isMobile: () => false,
            connectRemoteCouchDBWithSetting: openReplacement,
        });
        dialogManagerOpen.mockImplementationOnce(async (_component, dialogue) => {
            const detach = closeOnLifecycleTransition(dialogue.closeSignal, dismissed.resolve);
            shown.resolve(dialogue);
            try {
                return await dismissed.promise;
            } finally {
                detach();
            }
        });

        const opening = render()();
        const dialogue = await shown.promise;
        const { target } = await dialogue.checkStatus();
        if (!target) {
            throw new Error("The test status has no observed target.");
        }
        services.replicator.runWithActiveReplicatorContext.mockImplementationOnce(async (work) => {
            queued.resolve();
            await published.promise;
            return await work({ ...publication, replicator: replacement });
        });
        const outcome = Promise.allSettled([dialogue[action](target)]);
        await queued.promise;
        try {
            if (manuallyClose) {
                dismissed.resolve("close");
                await Promise.resolve();
                await Promise.resolve();
            }
            expect(await hooks.onBeforeReplicatorPublication.fire()).toEqual(manuallyClose ? [] : [true]);
            expect(dialogue.closeSignal.aborted).toBe(true);
            published.resolve();
            const [result] = await outcome;
            const error = expect.objectContaining({
                message: "The database or settings changed. Please try Coordinated GC again.",
            });
            expect(openReplacement).not.toHaveBeenCalled();
            expect(stop).not.toHaveBeenCalled();
            expect(await readCouchDBGCControl(remote)).toMatchObject({ state: "open", completedGeneration: 0 });
            expect(result).toEqual({ status: "rejected", reason: error });
        } finally {
            published.resolve();
            dismissed.resolve("close");
            await opening;
        }
    }
);

function registerLocalDatabaseDeleteAction() {
    const resetDatabase = vi.fn<(options: { cancelPendingUse: true }) => Promise<boolean>>();
    const resetIsReady = vi.fn();
    const initialiseDatabase = vi.fn(async () => true);
    const performRestart = vi.fn();
    const askRestart = vi.fn();
    const addPanel = vi.fn((_parent: HTMLElement, heading: string) => ({
        then(callback: (paneEl: HTMLElement) => void) {
            if (heading === "Reset") {
                callback({} as HTMLElement);
            }
            return Promise.resolve();
        },
    }));
    const host = {
        createEl: vi.fn(),
        services: {
            appLifecycle: { askRestart, performRestart, resetIsReady },
            database: { resetDatabase },
            databaseEvents: { initialiseDatabase },
        },
    };

    paneMaintenance.call(host as never, {} as HTMLElement, { addPanel } as never);
    const setting = maintenanceHarness.createdSettings.find(
        ({ name }) => name === "Delete local database to reset or uninstall Self-hosted LiveSync"
    );
    if (!setting?.click) {
        throw new Error("Delete local database action was not registered");
    }

    return { click: setting.click, resetDatabase, resetIsReady, initialiseDatabase, performRestart, askRestart };
}

describe("paneMaintenance", () => {
    it("does not announce success when the remote wipe reports failure", async () => {
        const updateCheckPointInfo = vi.fn(async () => undefined);
        const resetRemoteBucket = vi.fn(async () => false);
        const addPanel = vi.fn((_parent: HTMLElement, heading: string) => ({
            then(callback: (paneEl: HTMLElement) => void) {
                if (heading === "Rebuilding Operations (Remote Only)") {
                    callback({} as HTMLElement);
                }
                return Promise.resolve();
            },
        }));
        const host = {
            core: {
                replicator: {},
                storageAccess: {},
            },
            createEl: vi.fn(),
            getMinioJournalSyncClient: vi.fn(() => ({ updateCheckPointInfo })),
            onlyOnCouchDB: vi.fn(),
            onlyOnCouchDBOrMinIO: vi.fn(),
            onlyOnMinIO: vi.fn(),
            resetRemoteBucket,
            services: {
                appLifecycle: { performRestart: vi.fn() },
                database: { resetDatabase: vi.fn() },
                databaseEvents: { initialiseDatabase: vi.fn() },
                replication: { markLocked: vi.fn(), markUnlocked: vi.fn() },
                setting: { saveSettingData: vi.fn() },
            },
        };

        paneMaintenance.call(host as never, {} as HTMLElement, { addPanel } as never);
        const freshStartWipe = maintenanceHarness.createdSettings.find(({ name }) => name === "Fresh Start Wipe");
        if (!freshStartWipe?.click) {
            throw new Error("Fresh Start Wipe action was not registered");
        }

        await freshStartWipe.click();

        expect(resetRemoteBucket).toHaveBeenCalledOnce();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(
            "Fresh Start Wipe did not complete. Keep all synchronising devices stopped and run it again.",
            "notice"
        );
        expect(maintenanceHarness.logger).not.toHaveBeenCalledWith("Deleted all data on remote server", "notice");
    });

    it.each(["completed", "incomplete", "exception"] as const)(
        "marks the application not ready before local database deletion (%s)",
        async (outcome) => {
            const { click, resetDatabase, resetIsReady, initialiseDatabase, performRestart, askRestart } =
                registerLocalDatabaseDeleteAction();
            if (outcome === "exception") {
                const error = new Error("reset failed");
                resetDatabase.mockRejectedValue(error);
                await expect(click()).rejects.toBe(error);
            } else {
                resetDatabase.mockResolvedValue(outcome === "completed");
                await click();
            }

            expect(resetIsReady).toHaveBeenCalledOnce();
            expect(resetIsReady).toHaveBeenCalledBefore(resetDatabase);
            expect(resetDatabase).toHaveBeenCalledExactlyOnceWith({ cancelPendingUse: true });
            expect(initialiseDatabase).not.toHaveBeenCalled();
            expect(performRestart).not.toHaveBeenCalled();
            expect(askRestart).not.toHaveBeenCalled();
            expect(maintenanceHarness.logger).not.toHaveBeenCalledWith(
                "Ui.Common.LocalDatabaseInitialisationFailed",
                "notice"
            );
            const failureNotice = "The local database reset did not complete.";
            if (outcome === "completed") {
                expect(maintenanceHarness.logger).not.toHaveBeenCalledWith(failureNotice, "notice");
            } else {
                expect(maintenanceHarness.logger).toHaveBeenCalledWith(failureNotice, "notice");
            }
        }
    );

    it("removes the broken journal toggle and preserves received history reset semantics", async () => {
        const checkpoint = {
            receivedFiles: new Set(["received-file"]),
            knownIDs: new Set(["known-id"]),
            sentIDs: new Set(["sent-id"]),
            sentFiles: new Set(["sent-file"]),
            lastLocalSeq: 23,
        };
        let updatedCheckpoint: typeof checkpoint | undefined;
        const updateCheckPointInfo = vi.fn(async (update: (info: typeof checkpoint) => typeof checkpoint) => {
            updatedCheckpoint = update(checkpoint);
        });
        const onlyOnMinIO = vi.fn(() => ({ visibility: true }));
        const addPanel = vi.fn((_parent: HTMLElement, heading: string) => ({
            then(callback: (paneEl: HTMLElement) => void) {
                if (heading === "Syncing") {
                    callback({} as HTMLElement);
                }
                return Promise.resolve();
            },
        }));
        const host = {
            core: { replicator: {}, storageAccess: {} },
            editingSettings: DEFAULT_SETTINGS,
            createEl: vi.fn(),
            getMinioJournalSyncClient: vi.fn(() => ({ updateCheckPointInfo })),
            onlyOnCouchDB: vi.fn(),
            onlyOnCouchDBOrMinIO: vi.fn(),
            onlyOnMinIO,
            services: { replication: { markLocked: vi.fn(), markUnlocked: vi.fn() } },
        };

        paneMaintenance.call(host as never, {} as HTMLElement, { addPanel } as never);

        expect(maintenanceHarness.createdSettings.some(({ toggleKey }) => toggleKey === "ignoreBrokenJournals")).toBe(
            false
        );
        const resetReceivedHistory = maintenanceHarness.createdSettings.find(
            ({ name }) => name === "Reset journal received history"
        );
        if (!resetReceivedHistory?.click) {
            throw new Error("Reset journal received history action was not registered");
        }
        await resetReceivedHistory.click();

        expect(updateCheckPointInfo).toHaveBeenCalledOnce();
        expect(updatedCheckpoint).toEqual({
            ...checkpoint,
            receivedFiles: new Set(),
            knownIDs: new Set(),
        });
        expect(maintenanceHarness.logger).toHaveBeenCalledWith("Journal received history has been cleared.", "notice");
    });

    it("asks the user to retry when there is no stopped Journal", async () => {
        const { replicator, getStoppedJournal, skipStoppedJournalAndResume } = createJournalReplicator(undefined);
        const rendered = createSyncingPane(replicator);

        expect(rendered.setting.onUpdate).toBe(rendered.onlyOnMinIO);
        await rendered.click();

        expect(getStoppedJournal).toHaveBeenCalledOnce();
        expect(rendered.askYesNoDialog).not.toHaveBeenCalled();
        expect(skipStoppedJournalAndResume).not.toHaveBeenCalled();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(
            "No stopped Journal is available. Retry replication to identify the stopped Journal.",
            "notice"
        );
        expect(maintenanceHarness.notice).not.toHaveBeenCalled();
    });

    it("does not skip the stopped Journal when confirmation is cancelled", async () => {
        const stoppedJournal = { key: "journal/one", stage: "save-records" } as const;
        const { replicator, skipStoppedJournalAndResume } = createJournalReplicator(stoppedJournal);
        const rendered = createSyncingPane(replicator);

        await rendered.click();

        expect(rendered.askYesNoDialog).toHaveBeenCalledOnce();
        const call = rendered.askYesNoDialog.mock.calls[0];
        if (!call) {
            throw new Error("Stopped Journal confirmation was not requested");
        }
        const [message, options] = call;
        expect(message).toContain(stoppedJournal.key);
        expect(message).toContain(stoppedJournal.stage);
        expect(options).toEqual({ title: "Skip stopped Journal and resume", defaultOption: "No" });
        expect(skipStoppedJournalAndResume).not.toHaveBeenCalled();
    });

    it("skips and resumes with the exact confirmed stopped Journal snapshot", async () => {
        const stoppedJournal = { key: "journal/one", stage: "save-records" } as const;
        const { replicator, skipStoppedJournalAndResume } = createJournalReplicator(stoppedJournal);
        const confirm = vi.fn(async () => "yes" as const);
        const rendered = createSyncingPane(replicator, confirm);

        await rendered.click();

        expect(skipStoppedJournalAndResume).toHaveBeenCalledOnce();
        expect(skipStoppedJournalAndResume.mock.calls[0]?.[0]).toBe(rendered.settings);
        expect(skipStoppedJournalAndResume.mock.calls[0]?.[1]).toBe(stoppedJournal);
    });

    it("does not skip after the active replicator changes during confirmation", async () => {
        const stoppedJournal = { key: "journal/one", stage: "save-records" } as const;
        const active = createJournalReplicator(stoppedJournal);
        const replacement = createJournalReplicator(stoppedJournal);
        const confirm = vi.fn(async () => "yes" as const);
        const rendered = createSyncingPane(active.replicator, confirm);
        confirm.mockImplementation(async () => {
            rendered.host.core.replicator = replacement.replicator;
            return "yes";
        });

        await rendered.click();

        expect(active.skipStoppedJournalAndResume).not.toHaveBeenCalled();
        expect(replacement.skipStoppedJournalAndResume).not.toHaveBeenCalled();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(
            "The active replicator changed. Retry replication to identify the stopped Journal.",
            "notice"
        );
        expect(maintenanceHarness.notice).not.toHaveBeenCalled();
    });

    it("reports when receipt does not complete after skip and resume", async () => {
        const stoppedJournal = { key: "journal/one", stage: "save-records" } as const;
        const { replicator, skipStoppedJournalAndResume } = createJournalReplicator(stoppedJournal, false);
        const rendered = createSyncingPane(replicator, async () => "yes");

        await rendered.click();

        expect(skipStoppedJournalAndResume).toHaveBeenCalledOnce();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(
            "Journal receipt did not complete after this action. Check the current failure before retrying.",
            "notice"
        );
        expect(maintenanceHarness.notice).not.toHaveBeenCalled();
    });
});

it.each(["configuration", "database identity", "readiness", "Coordinated GC", "on-demand reading", "Eden"] as const)(
    "refuses a maintenance operation when %s changes while opening",
    async (change) => {
        const { connection, settings, open, close, owner, openMaintenance } = await createCoordinatedPane();
        const maintenance = await openMaintenance();
        const { target } = await maintenance.checkStatus();
        if (!target) throw new Error("Missing observed target");
        open.mockImplementationOnce(async () => {
            switch (change) {
                case "configuration": settings.couchDB_DBNAME = "replaced"; break;
                case "database identity": owner.localDatabase = openGCDatabase(); break;
                case "readiness": owner.isReady = false; break;
                case "Coordinated GC": settings.useCoordinatedGC = false; break;
                case "on-demand reading": settings.readChunksOnline = true; break;
                case "Eden": settings.useEden = true; break;
            }
            return connection;
        });
        await expect(maintenance.collect(target)).rejects.toThrow("database or settings changed");
        expect(close).toHaveBeenCalledTimes(2);
    }
);

it.each(["failed", "unsupported"] as const)(
    "does not suspend peers when stopping synchronisation is %s",
    async (outcome) => {
        const { publication, services, openMaintenance, stop } = await createCoordinatedPane();
        const maintenance = await openMaintenance();
        const { target } = await maintenance.checkStatus();
        if (!target) throw new Error("Missing observed target");
        const failure = new Error("stop refused");
        if (outcome === "failed") {
            Object.assign(publication.provider.stopActiveTransfer, {
                run: vi.fn(async () => ({ status: "failed", error: failure })),
            });
        } else {
            Object.assign(publication.provider.stopActiveTransfer, { kind: "unsupported" });
        }
        const operation = maintenance.collect(target);
        if (outcome === "failed") {
            await expect(operation).rejects.toBe(failure);
        } else {
            await expect(operation).rejects.toThrow("Could not stop synchronisation");
            expect(stop).not.toHaveBeenCalled();
        }
        expect(services.replication.suspendPeerTransport).not.toHaveBeenCalled();
    }
);
