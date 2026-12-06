import PouchDB from "pouchdb-core";
import { LOG_LEVEL_VERBOSE } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import MemoryAdapter from "pouchdb-adapter-memory";
import { afterEach, expect, it, vi } from "vitest";
import { MILESTONE_DOCID, type EntryDoc } from "@vrtmrz/livesync-commonlib/compat/common/types";
import {
    enrolGCDevice,
    GCCatchUpRequiredError,
    GCLockConflictError,
    GCRemoteMismatchError,
    rejoinGCDevice,
    physicalDatabaseId,
    publishCouchDBGCPins,
    readCouchDBGCControl,
    readCouchDBGCRemoteId,
    readLocalGCPosition,
    GCSettingsIncompatibleError,
    runCoordinatedGCCollection,
    useCoordinatedGCFeature,
    type GCCollectionRequest,
} from "@vrtmrz/livesync-commonlib/replication";
import { createCoordinatedGCMaintenance, type CoordinatedGCStatus, type MaintenanceTarget } from "./coordinatedGCMaintenance";

PouchDB.plugin(MemoryAdapter);
const databases: PouchDB.Database<EntryDoc>[] = [];
const openLocal = () => {
    const db = new PouchDB<EntryDoc>(crypto.randomUUID(), { adapter: "memory" });
    databases.push(db);
    return db;
};

afterEach(async () => {
    await Promise.all(databases.splice(0).map((db) => db.destroy()));
});

async function fixture(encrypt = false) {
    const local = openLocal();
    const remote = openLocal();
    const settings = { encrypt, passphrase: "track-3b-secret", useCoordinatedGC: true, readChunksOnline: false, useEden: false };
    await (remote as PouchDB.Database).put({ _id: MILESTONE_DOCID, created: 1 });
    const remoteId = (await readCouchDBGCRemoteId(remote))!;
    const info = await remote.info();
    const close = vi.fn(async () => {});
    const openConnection = vi.fn(async (_overrides?: object) => ({ db: remote, info, close }));
    const getSalt = vi.fn(async () => new Uint8Array(16).fill(9));
    const stopLocalTransfers = vi.fn(async () => {});
    const applyCatchUp = vi.fn<MaintenanceTarget["applyCatchUp"]>(async (request) => {
        await stopLocalTransfers();
        const control = await readCouchDBGCControl(remote);
        if (control?.state !== "open") throw new GCLockConflictError("The control is locked.");
        const current = "expectedControlRev" in request
            ? control._rev === request.expectedControlRev
            : control.completedGeneration === request.completedGeneration;
        if (!current) throw new GCLockConflictError("The generation changed.");
        return control.completedGeneration;
    });
    const releaseP2P = vi.fn(async () => {});
    const pauseP2P = vi.fn(async () => releaseP2P);
    type TransferParticipant = Parameters<typeof runCoordinatedGCCollection>[0]["couchDBTransferParticipant"];
    let participant: TransferParticipant;
    const remoteService = {
        get couchDBTransferParticipant() { return participant; },
        setCouchDBTransferParticipant(value: TransferParticipant) { participant = value; },
    };
    const hook = { addHandler: vi.fn() };
    useCoordinatedGCFeature({
        services: {
            database: { localDatabaseDirect: { localDatabase: local } },
            databaseEvents: {
                onBeforeResetDatabase: hook, onBeforeDatabaseRecovery: hook, onCloseDatabase: hook, onResetDatabase: hook,
            },
            replication: { parseSynchroniseResult: hook, setPeerCompatibility: vi.fn() },
            remote: remoteService,
            appLifecycle: { onBeforeUnload: hook },
        } as unknown as Parameters<typeof useCoordinatedGCFeature>[0]["services"],
        serviceModules: {},
    });
    const publishPins = () => publishCouchDBGCPins(local, remote, remoteId, settings, getSalt, (error) => {
        throw error;
    });
    const abort = new AbortController();
    const target = {
        local,
        settings,
        deviceId: "device",
        configurationIdentity: "remote configuration",
        signal: abort.signal,
        openConnection,
        getSalt,
        stopLocalTransfers,
        applyCatchUp,
        pauseP2P,
        log: vi.fn(),
        runCollection: vi.fn((request: GCCollectionRequest) => runCoordinatedGCCollection(remoteService, request)),
    };
    const maintenance = createCoordinatedGCMaintenance(async (work) => await work(target));
    return { maintenance, target, remote, remoteId, local, info, settings, close, releaseP2P, publishPins, abort };
}

function observedTarget(status: CoordinatedGCStatus) {
    if (!status.target) {
        throw new Error("The test status has no membership target.");
    }
    return status.target;
}

it("allows inspection and refuses writes when Coordinated GC is disabled", async () => {
    const { maintenance, target, settings, remote } = await fixture();
    settings.useCoordinatedGC = false;
    const status = await maintenance.checkStatus();
    expect(status).toMatchObject({ useCoordinatedGC: false, isSetUp: false });
    expect(target.openConnection).toHaveBeenCalledExactlyOnceWith({ useCoordinatedGC: true, readChunksOnline: false, useEden: false });
    await expect(maintenance.enrol(observedTarget(status))).rejects.toBeInstanceOf(GCSettingsIncompatibleError);
    expect(target.openConnection).toHaveBeenCalledTimes(2);
    expect(await readCouchDBGCControl(remote)).toBeUndefined();
});

async function enrolDisplayedDevice(maintenance: ReturnType<typeof createCoordinatedGCMaintenance>) {
    await maintenance.enrol(observedTarget(await maintenance.checkStatus()));
}

it("passes the observed generation and revision to explicit Catch-up and refuses a stale view", async () => {
    const { maintenance, target, remote, close } = await fixture();
    await enrolDisplayedDevice(maintenance);
    const control = (await readCouchDBGCControl(remote))!;
    await (remote as PouchDB.Database).put({ ...control, completedGeneration: 1 });
    const observed = observedTarget(await maintenance.checkStatus());
    expect(target.applyCatchUp).not.toHaveBeenCalled();
    const closedBeforeApply = close.mock.calls.length;
    await expect(maintenance.catchUp(observed)).resolves.toBe(1);
    expect(target.stopLocalTransfers).toHaveBeenCalledOnce();
    expect(target.applyCatchUp).toHaveBeenCalledExactlyOnceWith(
        {
            member: { deviceId: observed.deviceId, databaseId: observed.databaseId },
            remoteId: observed.remoteId,
            expectedControlRev: (await readCouchDBGCControl(remote))!._rev,
        }
    );
    expect(close).toHaveBeenCalledTimes(closedBeforeApply);

    const current = (await readCouchDBGCControl(remote))!;
    await (remote as PouchDB.Database).put({ ...current, completedGeneration: 2 });
    const closedBefore = close.mock.calls.length;
    await expect(maintenance.catchUp(observed)).rejects.toBeInstanceOf(GCLockConflictError);
    expect(target.stopLocalTransfers).toHaveBeenCalledTimes(2);
    expect(target.applyCatchUp).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(closedBefore);
});

it("reads status on demand, enrols, and rejoins a replacement physical database", async () => {
    const { maintenance, target, remote, remoteId, local, close } = await fixture();
    expect(target.openConnection).not.toHaveBeenCalled();
    const initial = await maintenance.checkStatus();
    expect(initial).toMatchObject({
        remoteId,
        hasRemoteMilestone: true,
        isSetUp: false,
        remoteGeneration: undefined,
        lockState: undefined,
        memberCount: 0,
        enrolled: false,
        lastAppliedGC: 0,
        activeRun: false,
        guidance: [],
    });
    expect(await readLocalGCPosition(local)).toBeUndefined();

    expect(observedTarget(initial)).toEqual({
        configurationIdentity: target.configurationIdentity,
        deviceId: target.deviceId,
        databaseId: await physicalDatabaseId(local),
        remoteId,
        expectedControl: { exists: false },
    });
    await maintenance.enrol(observedTarget(initial));
    expect(await readLocalGCPosition(local)).toMatchObject({ remoteId, deviceId: "device", lastAppliedGC: 0 });
    expect(await maintenance.checkStatus()).toMatchObject({
        remoteGeneration: 0,
        lockState: "open",
        memberCount: 1,
        enrolled: true,
    });

    target.local = openLocal();
    const replacementStatus = await maintenance.checkStatus();
    expect(replacementStatus).toMatchObject({ memberCount: 1, enrolled: false, rejoinRequired: true });
    await maintenance.rejoin(observedTarget(replacementStatus));
    const member = { deviceId: "device", databaseId: await physicalDatabaseId(target.local) };
    expect(await readCouchDBGCControl(remote)).toMatchObject({ members: [member] });
    expect(close).toHaveBeenCalledTimes(target.openConnection.mock.calls.length);
});

it.each([
    ["readChunksOnline", "Fetch chunks on demand"],
    ["useEden", "Incubate Chunks in Document"],
] as const)("rejects maintenance with %s enabled and still reports the setting on demand", async (key, label) => {
    const { maintenance, settings, target, close } = await fixture();
    await enrolDisplayedDevice(maintenance);
    const expected = observedTarget(await maintenance.checkStatus());
    target.openConnection.mockClear();
    close.mockClear();

    settings[key] = true;
    await expect(maintenance.enrol(expected)).rejects.toThrow(label);
    await expect(maintenance.collect(expected)).rejects.toBeInstanceOf(GCSettingsIncompatibleError);
    expect(target.openConnection).toHaveBeenCalledTimes(2);

    const status = await maintenance.checkStatus();
    expect(status[key]).toBe(true);
    expect(status.guidance).toEqual([expect.stringContaining(label)]);
    expect(status.enrolled).toBe(true);
    expect(target.openConnection).toHaveBeenCalledWith({ useCoordinatedGC: true, readChunksOnline: false, useEden: false });
    expect(close).toHaveBeenCalledTimes(3);
});

it("uses the configured Pin codec, retains a failed run for resume, and closes after each attempt", async () => {
    const { maintenance, target, remote, remoteId, local, close, releaseP2P, publishPins } = await fixture(true);
    await enrolDisplayedDevice(maintenance);
    const position = (await readLocalGCPosition(local))!;
    await publishPins();
    const pinId = `_local/livesync-gc-pin-v1-summary-${encodeURIComponent(JSON.stringify(["device", position.databaseId]))}`;
    const pin = await remote.get<{ ciphertext: string }>(pinId);
    expect(pin.ciphertext).toEqual(expect.any(String));
    const remoteReads = vi.spyOn(remote, "get");
    await (remote as PouchDB.Database).put({ _id: "h:unused", type: "leaf", data: "unused" });
    const interrupted = new Error("The connection closed after the first deletion write.");
    const put: (
        document: PouchDB.Core.PutDocument<EntryDoc>,
        options?: PouchDB.Core.PutOptions
    ) => Promise<PouchDB.Core.Response> = (local.put<object>).bind(local);
    const expected = observedTarget(await maintenance.checkStatus());
    const write = vi.spyOn(local, "put").mockImplementation(async (document, options) => {
        if ("done" in document && document.done === true) {
            // The deletion is durable by the time the collector records page completion.
            throw interrupted;
        }
        return options === undefined ? await put(document) : await put(document, options);
    });
    close.mockClear();

    try {
        await expect(maintenance.collect(expected)).rejects.toBe(interrupted);
    } finally {
        write.mockRestore();
    }
    expect(await readLocalGCPosition(local)).toMatchObject({ lastAppliedGC: 0, activeRun: { remoteId } });
    expect((await readCouchDBGCControl(remote))?.state).toBe("deleting");
    await expect(remote.get("h:unused")).rejects.toMatchObject({ status: 404, reason: "deleted" });
    const interruptedStatus = await maintenance.checkStatus();
    expect(interruptedStatus).toMatchObject({
        lockState: "deleting",
        activeRun: true,
        ownedUnfinishedRun: true,
        lastAppliedGC: 0,
    });

    expect(await maintenance.resume(observedTarget(interruptedStatus))).toEqual({
        status: "completed", generation: 1, appliedLocally: true,
    });
    expect(target.runCollection.mock.calls[0][0].member).toEqual({
        deviceId: target.deviceId, databaseId: position.databaseId,
    });
    expect(await readCouchDBGCControl(remote)).toMatchObject({ state: "open", completedGeneration: 1 });
    expect((await readLocalGCPosition(local))?.activeRun).toBeUndefined();
    expect(remoteReads.mock.calls.filter(([id]) => id === pinId)).toHaveLength(1);
    expect(target.stopLocalTransfers).toHaveBeenCalledTimes(3);
    expect(target.stopLocalTransfers).toHaveBeenCalledBefore(target.pauseP2P);
    expect(releaseP2P).toHaveBeenCalledTimes(2);
    expect(releaseP2P).toHaveBeenCalledBefore(target.applyCatchUp);
    expect(releaseP2P).toHaveBeenCalledBefore(close);
    expect(close).toHaveBeenCalledTimes(3);
});

it("applies a committed generation even if closing the collection connection fails", async () => {
    const { maintenance, target, remote, close, publishPins } = await fixture();
    await enrolDisplayedDevice(maintenance);
    await publishPins();
    const expected = observedTarget(await maintenance.checkStatus());
    const closeError = new Error("The collection connection could not close.");
    close.mockRejectedValueOnce(closeError);

    await expect(maintenance.collect(expected)).resolves.toEqual({
        status: "completed", generation: 1, appliedLocally: true,
    });
    expect(await readCouchDBGCControl(remote)).toMatchObject({ state: "open", completedGeneration: 1 });
    expect(target.applyCatchUp).toHaveBeenCalledOnce();
    expect(target.log).toHaveBeenCalledWith(closeError, LOG_LEVEL_VERBOSE);
});

it("preserves the collection error even if closing the connection and logging both fail", async () => {
    const { maintenance, target, close } = await fixture();
    await enrolDisplayedDevice(maintenance);
    const expected = observedTarget(await maintenance.checkStatus());
    const collectionError = new GCLockConflictError("The Coordinated GC collection changed.");
    const closeError = new Error("The collection connection could not close.");
    target.runCollection.mockRejectedValueOnce(collectionError);
    close.mockRejectedValueOnce(closeError);
    target.log.mockImplementationOnce(() => { throw new Error("Diagnostics are unavailable."); });

    await expect(maintenance.collect(expected)).rejects.toBe(collectionError);
    expect(target.applyCatchUp).not.toHaveBeenCalled();
    expect(target.log).toHaveBeenCalledWith(closeError, LOG_LEVEL_VERBOSE);
});

it.each([false, true])("keeps a completed generation available for explicit retry (logger throws: %s)", async (logThrows) => {
    const { maintenance, target, remote, local, publishPins } = await fixture();
    await enrolDisplayedDevice(maintenance);
    await publishPins();
    const pullError = new Error("The connection closed during the Pull.");
    target.applyCatchUp.mockRejectedValueOnce(pullError);
    if (logThrows) {
        target.log.mockImplementationOnce(() => { throw new Error("Diagnostics are unavailable."); });
    }
    await expect(maintenance.collect(observedTarget(await maintenance.checkStatus()))).resolves.toEqual({
        status: "completed", generation: 1, appliedLocally: false,
    });
    expect(await readCouchDBGCControl(remote)).toMatchObject({ state: "open", completedGeneration: 1 });
    expect(await readLocalGCPosition(local)).toMatchObject({ lastAppliedGC: 0 });
    expect(target.log.mock.calls[0]?.[0]).toBe(pullError);
    const status = await maintenance.checkStatus();
    await expect(maintenance.catchUp(observedTarget(status))).resolves.toBe(1);
});

it("refuses collection when the target changes while peer transfers are pausing", async () => {
    const { maintenance, target, remote, local, close, releaseP2P, publishPins, abort } = await fixture();
    await enrolDisplayedDevice(maintenance);
    await publishPins();
    await (remote as PouchDB.Database).put({ _id: "h:unused", type: "leaf", data: "unused" });
    const expected = observedTarget(await maintenance.checkStatus());
    const control = await readCouchDBGCControl(remote);
    const position = await readLocalGCPosition(local);
    const failure = new GCSettingsIncompatibleError("The collection settings changed while pausing peer transfers.");
    target.pauseP2P.mockImplementationOnce(async () => {
        abort.abort(failure);
        return releaseP2P;
    });
    close.mockClear();

    await expect(maintenance.collect(expected)).rejects.toBe(failure);
    expect(await readCouchDBGCControl(remote)).toEqual(control);
    expect(await readLocalGCPosition(local)).toEqual(position);
    await expect(remote.get("h:unused")).resolves.toMatchObject({ data: "unused" });
    expect(target.applyCatchUp).not.toHaveBeenCalled();
    expect(releaseP2P).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
});

it("reports a skipped collection and leaves Chunks readable when the remote changes during planning", async () => {
    const { maintenance, remote, close, publishPins } = await fixture();
    await enrolDisplayedDevice(maintenance);
    await publishPins();
    await (remote as PouchDB.Database).put({ _id: "h:unused", type: "leaf", data: "unused" });
    const readRemoteInfo = remote.info.bind(remote);
    const remoteInfo = vi.spyOn(remote, "info").mockImplementationOnce(async () => {
        const snapshot = await readRemoteInfo();
        await (remote as PouchDB.Database).put({ _id: "changed", type: "plain", children: [] });
        return snapshot;
    });
    const expected = observedTarget(await maintenance.checkStatus());
    close.mockClear();

    try {
        expect(await maintenance.collect(expected)).toEqual({ status: "skipped" });
    } finally {
        remoteInfo.mockRestore();
    }
    await expect(remote.get("h:unused")).resolves.toMatchObject({ data: "unused" });
    expect(await readCouchDBGCControl(remote)).toMatchObject({ state: "open", completedGeneration: 0 });
    expect(close).toHaveBeenCalledOnce();
});

it("preserves the typed Catch-up error from the transfer boundary and closes the connection", async () => {
    const { maintenance, target, close } = await fixture();
    await enrolDisplayedDevice(maintenance);
    const error = new GCCatchUpRequiredError("Apply the newer Coordinated GC generation.");
    target.stopLocalTransfers.mockRejectedValueOnce(error);
    const expected = observedTarget(await maintenance.checkStatus());
    close.mockClear();

    await expect(maintenance.collect(expected)).rejects.toBe(error);
    expect(target.pauseP2P).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
});

it("reports a missing milestone without writing membership, and closes both connections", async () => {
    const { maintenance, remote, close } = await fixture();
    const expected = observedTarget(await maintenance.checkStatus());
    const milestone = await remote.get(MILESTONE_DOCID);
    await remote.remove(milestone);
    await expect(maintenance.checkStatus()).resolves.toMatchObject({
        hasRemoteMilestone: false,
        isSetUp: false,
        target: undefined,
    });
    await expect(maintenance.enrol(expected)).rejects.toBeInstanceOf(GCRemoteMismatchError);
    await expect(readCouchDBGCControl(remote)).resolves.toBeUndefined();
    expect(close).toHaveBeenCalledTimes(3);
});

it("refuses enrolment after the physical database from the displayed status changes", async () => {
    const { maintenance, target, remote } = await fixture();
    const status = await maintenance.checkStatus();
    expect(status).toMatchObject({ isSetUp: false, enrolled: false });

    target.local = openLocal();
    target.openConnection.mockClear();

    await expect(maintenance.enrol(observedTarget(status))).rejects.toThrow("target changed");
    expect(target.openConnection).not.toHaveBeenCalled();
    await expect(readCouchDBGCControl(remote)).resolves.toBeUndefined();
});

it("does not rejoin over another database registered after the enrolment status was displayed", async () => {
    const { maintenance, target, remote, remoteId } = await fixture();
    const status = await maintenance.checkStatus();
    expect(status.rejoinRequired).toBe(false);
    const replacement = { deviceId: target.deviceId, databaseId: await physicalDatabaseId(openLocal()) };
    await enrolGCDevice({ remote, remoteId }, replacement);
    const before = await readCouchDBGCControl(remote);

    await expect(maintenance.enrol(observedTarget(status))).rejects.toBeInstanceOf(GCLockConflictError);
    await expect(readCouchDBGCControl(remote)).resolves.toEqual(before);
    await expect(readLocalGCPosition(target.local)).resolves.toBeUndefined();
});

it("refuses collection when a G0 remote is recreated for the same configured database", async () => {
    const { maintenance, target, remote, close } = await fixture();
    await enrolDisplayedDevice(maintenance);
    const status = await maintenance.checkStatus();
    const confirmed = observedTarget(status);
    const member = { deviceId: confirmed.deviceId, databaseId: confirmed.databaseId };
    expect(status).toMatchObject({ enrolled: true, lastAppliedGC: 0 });

    const name = remote.name;
    await remote.destroy();
    const index = databases.indexOf(remote);
    const recreated = new PouchDB<EntryDoc>(name, { adapter: "memory" });
    databases[index] = recreated;
    const replacementRemote: PouchDB.Database = recreated;
    await replacementRemote.put({ _id: MILESTONE_DOCID, created: 2 });
    const remoteId = await readCouchDBGCRemoteId(recreated);
    expect(remoteId).toBeDefined();
    expect(remoteId).not.toBe(confirmed.remoteId);
    if (remoteId === undefined) throw new Error("The recreated database has no GC identity.");
    await enrolGCDevice({ remote: recreated, remoteId }, member);
    target.openConnection.mockResolvedValue({ db: recreated, info: await recreated.info(), close });
    const before = await readCouchDBGCControl(recreated);
    close.mockClear();

    await expect(maintenance.collect(confirmed)).rejects.toBeInstanceOf(GCRemoteMismatchError);
    await expect(readCouchDBGCControl(recreated)).resolves.toEqual(before);
    expect(close).toHaveBeenCalledOnce();
});

it.each(["enrol", "rejoin"] as const)(
    "rejects %s after another membership write, preserving the current members",
    async (action) => {
        const { maintenance, target, remote, remoteId, close } = await fixture();
        const context = { remote, remoteId };
        const differentDatabase = { deviceId: target.deviceId, databaseId: "previous-database" };
        if (action === "rejoin") {
            await enrolGCDevice(context, differentDatabase);
        } else {
            await enrolGCDevice(context, { deviceId: "first-device", databaseId: "first-database" });
        }
        const displayed = observedTarget(await maintenance.checkStatus());
        if (action === "rejoin") {
            await rejoinGCDevice(context, { ...differentDatabase, databaseId: "newer-database" });
        } else {
            await enrolGCDevice(context, { deviceId: "other-device", databaseId: "other-database" });
        }
        const latest = await readCouchDBGCControl(remote);
        close.mockClear();

        await expect(maintenance[action](displayed)).rejects.toBeInstanceOf(GCLockConflictError);
        await expect(readCouchDBGCControl(remote)).resolves.toEqual(latest);
        expect(close).toHaveBeenCalledOnce();
    }
);

it.each(["collect", "resume"] as const)(
    "rejects %s if the displayed control no longer applies",
    async (operation) => {
        const { maintenance, remote, target } = await fixture();
        await enrolDisplayedDevice(maintenance);
        const open = await readCouchDBGCControl(remote);
        if (!open || open.state !== "open") {
            throw new Error("Expected open control for this fixture.");
        }
        if (operation === "resume") {
            await (remote as PouchDB.Database).put({
                ...open, state: "preparing", targetGeneration: 1, owner: open.members[0], runId: "first",
            });
        }
        const expected = observedTarget(await maintenance.checkStatus());
        const observed = await readCouchDBGCControl(remote);
        if (!observed) {
            throw new Error("Expected a Coordinated GC control document.");
        }
        if (operation === "resume") {
            await (remote as PouchDB.Database).put({ ...observed, runId: "replacement" });
        } else {
            await (remote as PouchDB.Database).put({ ...observed, members: [...observed.members], updatedByPeer: true });
        }
        const current = await readCouchDBGCControl(remote);
        expect(current?._rev).not.toBe(observed._rev);

        await expect(maintenance[operation](expected)).rejects.toBeInstanceOf(GCLockConflictError);
        expect(target.stopLocalTransfers).not.toHaveBeenCalled();
        expect(await readCouchDBGCControl(remote)).toEqual(current);
    }
);

it.each([
    ["enrol", "useEden"],
    ["rejoin", "readChunksOnline"],
] as const)("vetoes %s if %s changes during the final remote identity check", async (operation, setting) => {
    const { maintenance, target, remote, remoteId, abort } = await fixture();
    if (operation === "rejoin") {
        await enrolGCDevice({ remote, remoteId }, { deviceId: target.deviceId, databaseId: "previous-db" });
    }
    const observed = observedTarget(await maintenance.checkStatus());
    const control = await readCouchDBGCControl(remote);
    const changed = new GCSettingsIncompatibleError("The settings changed during membership verification.");
    const reader: {
        get(id: string, options?: PouchDB.Core.GetOptions): Promise<PouchDB.Core.ExistingDocument<object>>;
    } = remote;
    const get = reader.get.bind(reader);
    let milestoneReads = 0;
    const read = vi.spyOn(reader, "get").mockImplementation(async (id, options) => {
        const doc = await get(id, options ?? {});
        // The Commonlib operation owns both identity checks on the selected connection.
        if (id === MILESTONE_DOCID && ++milestoneReads === 2) abort.abort(changed);
        return doc;
    });
    const write = vi.spyOn(remote, "put");
    try {
        await expect(maintenance[operation](observed)).rejects.toBe(changed);
        expect(write).not.toHaveBeenCalled();
        expect(milestoneReads).toBe(2);
        expect(await readCouchDBGCControl(remote)).toEqual(control);
    } finally {
        read.mockRestore();
        write.mockRestore();
    }
});
