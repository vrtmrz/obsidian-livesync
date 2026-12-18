import { beforeEach, describe, expect, it, vi } from "vitest";
import { LOG_LEVEL_NOTICE, REMOTE_COUCHDB, REMOTE_MINIO, VERSIONING_DOCID } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { createNewVaultSettings } from "@vrtmrz/livesync-commonlib/settings";

const mocks = vi.hoisted(() => ({
    logger: vi.fn(),
    initialFetchFastForwardResource: undefined as unknown,
    couchDB: [] as Array<{
        host: unknown;
        isMobile: ReturnType<typeof vi.fn>;
        connectRemoteCouchDBWithSetting: ReturnType<typeof vi.fn>;
        getRemoteStatus: ReturnType<typeof vi.fn>;
        getRemotePreferredTweakValues: ReturnType<typeof vi.fn>;
        getReplicationPBKDF2Salt: ReturnType<typeof vi.fn>;
        getJoinedDevices: ReturnType<typeof vi.fn>;
        forgetJoinedDevice: ReturnType<typeof vi.fn>;
        createInitialFetchFastForwardResource: ReturnType<typeof vi.fn>;
        closeReplication: ReturnType<typeof vi.fn>;
    }>,
    objectStorage: [] as Array<{
        host: unknown;
        tryConnectRemote: ReturnType<typeof vi.fn>;
        inspectRemotePathIdentity: ReturnType<typeof vi.fn>;
        getRemoteStatus: ReturnType<typeof vi.fn>;
        getRemotePreferredTweakValues: ReturnType<typeof vi.fn>;
        getReplicationPBKDF2Salt: ReturnType<typeof vi.fn>;
        getJoinedDevices: ReturnType<typeof vi.fn>;
        forgetJoinedDevice: ReturnType<typeof vi.fn>;
        closeReplication: ReturnType<typeof vi.fn>;
    }>,
    checkSyncInfo: vi.fn(async () => true),
}));

vi.mock("@vrtmrz/livesync-commonlib/compat/common/logger", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@vrtmrz/livesync-commonlib/compat/common/logger")>();
    return { ...actual, Logger: mocks.logger };
});

vi.mock("@vrtmrz/livesync-commonlib/compat/pouchdb/negotiation", () => ({
    checkSyncInfo: mocks.checkSyncInfo,
}));

vi.mock("@vrtmrz/livesync-commonlib/compat/replication/couchdb/LiveSyncReplicator", () => ({
    LiveSyncCouchDBReplicator: class {
        host: unknown;
        isMobile = vi.fn(() => false);
        connectRemoteCouchDBWithSetting = vi.fn();
        getRemoteStatus = vi.fn();
        getRemotePreferredTweakValues = vi.fn();
        getReplicationPBKDF2Salt = vi.fn();
        getJoinedDevices = vi.fn();
        forgetJoinedDevice = vi.fn();
        createInitialFetchFastForwardResource = vi.fn(() => mocks.initialFetchFastForwardResource);
        closeReplication = vi.fn();

        constructor(host: unknown) {
            this.host = host;
            mocks.couchDB.push(this);
        }
    },
}));

vi.mock("@vrtmrz/livesync-commonlib/compat/replication/journal/LiveSyncJournalReplicator", () => ({
    LiveSyncJournalReplicator: class {
        host: unknown;
        tryConnectRemote = vi.fn();
        inspectRemotePathIdentity = vi.fn();
        getRemoteStatus = vi.fn();
        getRemotePreferredTweakValues = vi.fn();
        getReplicationPBKDF2Salt = vi.fn();
        getJoinedDevices = vi.fn();
        forgetJoinedDevice = vi.fn();
        closeReplication = vi.fn();

        constructor(host: unknown) {
            this.host = host;
            mocks.objectStorage.push(this);
        }
    },
}));

import {
    createCouchDBConnectionProbeFactory,
    createCouchDBJoinedDevicesResourceFactory,
    createCouchDBInitialFetchFastForwardResourceFactory,
    createCouchDBPreferredTweakProbeFactory,
    createCouchDBSecuritySeedResourceFactory,
    createCouchDBSynchronisationInformationResourceFactory,
    createObjectStorageConnectionProbeFactory,
    createObjectStorageJoinedDevicesResourceFactory,
    createObjectStoragePreferredTweakProbeFactory,
    createObjectStorageSecuritySeedResourceFactory,
} from "./resources";

function createSettings(overrides: Partial<ObsidianLiveSyncSettings> = {}): ObsidianLiveSyncSettings {
    return Object.assign(createNewVaultSettings(), {
        remoteType: REMOTE_COUCHDB,
        couchDB_URI: "https://couch.example.test",
        couchDB_DBNAME: "vault",
        endpoint: "https://objects.example.test",
        bucket: "vault",
        ...overrides,
    });
}

describe("replicator probe factories", () => {
    beforeEach(() => {
        mocks.couchDB.length = 0;
        mocks.objectStorage.length = 0;
        mocks.initialFetchFastForwardResource = undefined;
        mocks.checkSyncInfo.mockReset().mockResolvedValue(true);
        mocks.logger.mockClear();
    });

    it("binds a CouchDB connection probe to a shallow settings snapshot and closes its owned connection", async () => {
        const host = { name: "host" };
        const source = createSettings();
        const snapshot = { ...source };
        const probe = await createCouchDBConnectionProbeFactory(host as never)(source);
        const replicator = mocks.couchDB[0];
        const close = vi.fn(async () => undefined);
        const databaseClose = vi.fn(async () => undefined);
        const fetch = vi.fn(async () => Response.json({}));
        replicator.isMobile.mockReturnValue(true);
        replicator.connectRemoteCouchDBWithSetting.mockResolvedValue({
            db: { close: databaseClose, fetch },
            info: {},
            close,
        });

        source.couchDB_URI = "https://changed.example.test";
        expect(await probe.check({ createIfMissing: false, showResult: true })).toEqual({ ok: true });

        expect(replicator.connectRemoteCouchDBWithSetting).toHaveBeenCalledWith(snapshot, true, false, true);
        expect(replicator.connectRemoteCouchDBWithSetting.mock.calls[0][0]).not.toBe(source);
        expect(fetch).toHaveBeenCalledExactlyOnceWith("");
        expect(mocks.logger).toHaveBeenCalledExactlyOnceWith("Connected to vault successfully", LOG_LEVEL_NOTICE);
        expect(close).toHaveBeenCalledOnce();
        expect(databaseClose).not.toHaveBeenCalled();
    });

    it("rejects HTTP 403 from the database even when the response contains valid JSON", async () => {
        const translate = vi.fn(() => "Connection failed");
        const settings = createSettings();
        const probe = await createCouchDBConnectionProbeFactory({ services: { context: { translate } } } as never)(
            settings
        );
        const fetch = vi.fn(async () => Response.json({ error: "forbidden" }, { status: 403 }));
        const close = vi.fn();
        mocks.couchDB[0].connectRemoteCouchDBWithSetting.mockResolvedValue({ db: { fetch }, info: {}, close });

        await expect(probe.check({ createIfMissing: false, showResult: true })).resolves.toEqual({
            ok: false,
            reason: "HTTP 403",
        });
        expect(translate).toHaveBeenCalledWith("liveSyncReplicator.couldNotConnectTo", {
            uri: settings.couchDB_URI,
            name: settings.couchDB_DBNAME,
            db: "HTTP 403",
        });
        expect(mocks.logger).toHaveBeenCalledExactlyOnceWith("Connection failed", LOG_LEVEL_NOTICE);
        expect(close).toHaveBeenCalledOnce();
    });

    it("reports HTTP errors thrown during automatic CouchDB setup and closes the connection", async () => {
        const settings = createSettings();
        const probe = await createCouchDBConnectionProbeFactory({} as never)(settings);
        const fetch = vi.fn().mockRejectedValue({ status: 403, error: "forbidden" });
        const close = vi.fn();
        const connect = mocks.couchDB[0].connectRemoteCouchDBWithSetting;
        connect.mockResolvedValue({ db: { fetch }, close });

        await expect(probe.check()).resolves.toEqual({ ok: false, reason: "HTTP 403" });
        expect(connect).toHaveBeenCalledWith(settings, false, true, true);
        expect(mocks.logger).not.toHaveBeenCalled();
        expect(close).toHaveBeenCalledOnce();
    });

    it("rejects a non-JSON success page in place of database information", async () => {
        const probe = await createCouchDBConnectionProbeFactory({} as never)(createSettings());
        const fetch = vi.fn(async () => new Response("<html>Login</html>"));
        const close = vi.fn();
        mocks.couchDB[0].connectRemoteCouchDBWithSetting.mockResolvedValue({ db: { fetch }, close });

        await expect(probe.check()).resolves.toMatchObject({ ok: false });
        expect(close).toHaveBeenCalledOnce();
    });

    it("inspects CouchDB identity without encryption setup or remote writes and closes on failure", async () => {
        const source = { ...createSettings(), encrypt: true };
        const probe = await createCouchDBConnectionProbeFactory({} as never)(source);
        const replicator = mocks.couchDB[0];
        const get = vi.fn(async () => ({ _id: VERSIONING_DOCID, type: "versioninfo", version: 13, used_features: ["nfc-path-identity-v1"] }));
        const close = vi.fn(async () => undefined);
        replicator.connectRemoteCouchDBWithSetting.mockResolvedValue({ db: { get }, close });
        await expect(probe.inspectPathIdentity!()).resolves.toEqual({
            status: "configured",
            pathNormalizationVersion: 1,
        });
        expect(replicator.connectRemoteCouchDBWithSetting).toHaveBeenCalledWith(
            { ...source, encrypt: false },
            false,
            false,
            false
        );
        expect(close).toHaveBeenCalledOnce();
        get.mockRejectedValueOnce(new Error("read unavailable"));
        await expect(probe.inspectPathIdentity!()).rejects.toThrow("read unavailable");
        expect(close).toHaveBeenCalledTimes(2);
        expect(replicator.getReplicationPBKDF2Salt).not.toHaveBeenCalled();
    });

    it("delegates Journal identity inspection to the owned settings snapshot", async () => {
        const source = createSettings();
        const snapshot = { ...source };
        const probe = await createObjectStorageConnectionProbeFactory({} as never)(source);
        const replicator = mocks.objectStorage[0];
        replicator.inspectRemotePathIdentity.mockResolvedValue({ status: "empty" });
        source.bucket = "changed";
        await expect(probe.inspectPathIdentity!()).resolves.toEqual({ status: "empty" });
        expect(replicator.inspectRemotePathIdentity).toHaveBeenCalledWith(snapshot);
        expect(replicator.tryConnectRemote).not.toHaveBeenCalled();
        expect(replicator.getReplicationPBKDF2Salt).not.toHaveBeenCalled();
        await probe.dispose();
        expect(replicator.closeReplication).toHaveBeenCalledOnce();
    });

    it("maps a CouchDB connection error string and delegates status to the same snapshot", async () => {
        const source = createSettings();
        const snapshot = { ...source };
        const probe = await createCouchDBConnectionProbeFactory({} as never)(source);
        const replicator = mocks.couchDB[0];
        replicator.connectRemoteCouchDBWithSetting.mockResolvedValue("connection failed");

        expect(await probe.check()).toEqual({ ok: false, reason: "connection failed" });

        const status = { estimatedSize: 12 };
        replicator.getRemoteStatus.mockResolvedValue(status);
        source.couchDB_DBNAME = "changed-vault";
        expect(await probe.getStatus()).toBe(status);
        expect(replicator.getRemoteStatus).toHaveBeenCalledWith(snapshot);
    });

    it("emits a result Notice only for an explicitly visible successful CouchDB probe", async () => {
        const probe = await createCouchDBConnectionProbeFactory({} as never)(createSettings());
        const replicator = mocks.couchDB[0];
        replicator.connectRemoteCouchDBWithSetting.mockResolvedValue({
            db: { fetch: async () => Response.json({ db_name: "server-vault" }) },
            info: {},
            close: vi.fn(async () => undefined),
        });

        await expect(probe.check({ showResult: true })).resolves.toEqual({ ok: true });

        expect(mocks.logger).toHaveBeenCalledTimes(1);
        expect(mocks.logger).toHaveBeenCalledWith("Connected to server-vault successfully", LOG_LEVEL_NOTICE);

        mocks.logger.mockClear();
        await expect(probe.check()).resolves.toEqual({ ok: true });
        expect(mocks.logger).not.toHaveBeenCalled();
    });

    it("emits a result Notice only for an explicitly visible CouchDB connection failure", async () => {
        const reason = "connection failed";
        const translatedFailure = "translated CouchDB connection failure";
        const translate = vi.fn(() => translatedFailure);
        const settings = createSettings();
        const probe = await createCouchDBConnectionProbeFactory({ services: { context: { translate } } } as never)(
            settings
        );
        const replicator = mocks.couchDB[0];
        replicator.connectRemoteCouchDBWithSetting.mockResolvedValue(reason);

        await expect(probe.check({ showResult: true })).resolves.toEqual({ ok: false, reason });

        expect(mocks.logger).toHaveBeenCalledTimes(1);
        expect(translate).toHaveBeenCalledWith("liveSyncReplicator.couldNotConnectTo", {
            uri: settings.couchDB_URI,
            name: settings.couchDB_DBNAME,
            db: reason,
        });
        expect(mocks.logger).toHaveBeenCalledWith(translatedFailure, LOG_LEVEL_NOTICE);

        mocks.logger.mockClear();
        translate.mockClear();
        await expect(probe.check()).resolves.toEqual({ ok: false, reason });
        expect(mocks.logger).not.toHaveBeenCalled();
        expect(translate).not.toHaveBeenCalled();
    });

    it("creates an unpublished Object Storage replicator for each probe and normalises connection results", async () => {
        const host = { name: "host" };
        const source = createSettings({ remoteType: REMOTE_MINIO });
        const snapshot = { ...source };
        const factory = createObjectStorageConnectionProbeFactory(host as never);
        const firstProbe = await factory(source);
        const secondProbe = await factory(source);
        expect(mocks.objectStorage).toHaveLength(2);

        const firstReplicator = mocks.objectStorage[0];
        firstReplicator.tryConnectRemote.mockResolvedValue(true);
        source.endpoint = "https://changed.example.test";
        expect(await firstProbe.check()).toEqual({ ok: true });
        expect(firstReplicator.tryConnectRemote).toHaveBeenCalledWith(snapshot, false);

        const secondReplicator = mocks.objectStorage[1];
        secondReplicator.tryConnectRemote.mockResolvedValue(false);
        expect(await secondProbe.check({ showResult: true })).toEqual({ ok: false });
        expect(secondReplicator.tryConnectRemote).toHaveBeenCalledWith(snapshot, true);

        const error = new Error("storage offline");
        secondReplicator.tryConnectRemote.mockRejectedValue(error);
        expect(await secondProbe.check()).toEqual({ ok: false, reason: error });
    });

    it("delegates Object Storage status and preferred-tweak reads to the trial snapshot", async () => {
        const source = createSettings({ remoteType: REMOTE_MINIO });
        const snapshot = { ...source };
        const connectionProbe = await createObjectStorageConnectionProbeFactory({} as never)(source);
        const preferredProbe = await createObjectStoragePreferredTweakProbeFactory({} as never)(source);
        const connectionReplicator = mocks.objectStorage[0];
        const preferredReplicator = mocks.objectStorage[1];
        const status = { estimatedSize: 42 };
        const preferred = { status: "unsupported" } as const;
        connectionReplicator.getRemoteStatus.mockResolvedValue(status);
        preferredReplicator.getRemotePreferredTweakValues.mockResolvedValue(preferred);

        source.bucket = "changed-vault";
        expect(await connectionProbe.getStatus()).toBe(status);
        expect(await preferredProbe.read()).toBe(preferred);
        expect(connectionReplicator.getRemoteStatus).toHaveBeenCalledWith(snapshot);
        expect(preferredReplicator.getRemotePreferredTweakValues).toHaveBeenCalledWith(snapshot);
    });

    it.each([
        {
            kind: "CouchDB",
            remoteType: REMOTE_COUCHDB,
            createFactory: createCouchDBJoinedDevicesResourceFactory,
            instances: () => mocks.couchDB,
        },
        {
            kind: "Object Storage",
            remoteType: REMOTE_MINIO,
            createFactory: createObjectStorageJoinedDevicesResourceFactory,
            instances: () => mocks.objectStorage,
        },
    ])(
        "keeps $kind joined-device operations on an owned settings snapshot",
        async ({ remoteType, createFactory, instances }) => {
            const host = { name: "host" };
            const source = createSettings({ remoteType });
            const snapshot = { ...source };
            const factory = createFactory(host as never);
            const resource = await factory(source);
            const nextResource = await factory(source);
            const [replicator, nextReplicator] = instances();
            expect(instances()).toHaveLength(2);
            expect(replicator.host).toBe(host);
            expect(replicator.getJoinedDevices).not.toHaveBeenCalled();
            expect(replicator.forgetJoinedDevice).not.toHaveBeenCalled();
            const devices = {
                milestonePresent: true,
                locked: false,
                cleaned: false,
                devices: [{ id: "other", accepted: true }],
            };
            replicator.getJoinedDevices.mockResolvedValue(devices);
            replicator.forgetJoinedDevice.mockResolvedValue("conflict");

            source.couchDB_DBNAME = "changed-vault";
            source.bucket = "changed-bucket";
            await expect(resource.read()).resolves.toBe(devices);
            await expect(resource.forget("other")).resolves.toBe("conflict");
            expect(replicator.getJoinedDevices).toHaveBeenCalledWith(snapshot);
            expect(replicator.getJoinedDevices.mock.calls[0][0]).not.toBe(source);
            expect(replicator.forgetJoinedDevice).toHaveBeenCalledWith(snapshot, "other");

            const failure = new Error("remote unavailable");
            replicator.getJoinedDevices.mockRejectedValue(failure);
            await expect(resource.read()).rejects.toBe(failure);
            replicator.forgetJoinedDevice.mockRejectedValue(failure);
            await expect(resource.forget("other")).rejects.toBe(failure);
            const disposal = resource.dispose();
            expect(resource.dispose()).toBe(disposal);
            await disposal;
            expect(replicator.closeReplication).toHaveBeenCalledOnce();
            expect(nextReplicator.closeReplication).not.toHaveBeenCalled();
            await nextResource.dispose();
            expect(nextReplicator.closeReplication).toHaveBeenCalledOnce();
        }
    );

    it("shares one successful asynchronous disposal promise for every probe kind", async () => {
        const couchProbe = await createCouchDBPreferredTweakProbeFactory({} as never)(createSettings());
        const objectProbe = await createObjectStoragePreferredTweakProbeFactory({} as never)(
            createSettings({ remoteType: REMOTE_MINIO })
        );
        const couchReplicator = mocks.couchDB[0];
        const objectReplicator = mocks.objectStorage[0];

        const couchDisposal = couchProbe.dispose();
        expect(couchProbe.dispose()).toBe(couchDisposal);
        const objectDisposal = objectProbe.dispose();
        expect(objectProbe.dispose()).toBe(objectDisposal);
        await Promise.all([couchDisposal, objectDisposal]);
        expect(couchReplicator.closeReplication).toHaveBeenCalledOnce();
        expect(objectReplicator.closeReplication).toHaveBeenCalledOnce();
    });

    it("shares a rejected disposal promise and never retries closeReplication", async () => {
        const probe = await createObjectStorageConnectionProbeFactory({} as never)(
            createSettings({ remoteType: REMOTE_MINIO })
        );
        const replicator = mocks.objectStorage[0];
        const failure = new Error("close failed");
        replicator.closeReplication.mockImplementation(() => {
            throw failure;
        });

        const disposal = probe.dispose();
        expect(probe.dispose()).toBe(disposal);
        await expect(disposal).rejects.toBe(failure);
        expect(replicator.closeReplication).toHaveBeenCalledOnce();
    });

    it("reads the Security Seed from a settings snapshot and disposes its private Replicator", async () => {
        const couchSettings = createSettings();
        const couchSnapshot = { ...couchSettings };
        const objectSettings = createSettings({ remoteType: REMOTE_MINIO });
        const objectSnapshot = { ...objectSettings };
        const couchResource = await createCouchDBSecuritySeedResourceFactory({} as never)(couchSettings);
        const objectResource = await createObjectStorageSecuritySeedResourceFactory({} as never)(objectSettings);
        const couchReplicator = mocks.couchDB[0];
        const objectReplicator = mocks.objectStorage[0];
        const couchSeed = new Uint8Array([1]);
        const objectSeed = new Uint8Array([2]);
        couchReplicator.getReplicationPBKDF2Salt.mockResolvedValue(couchSeed);
        objectReplicator.getReplicationPBKDF2Salt.mockResolvedValue(objectSeed);

        couchSettings.couchDB_URI = "https://changed.example.test";
        objectSettings.endpoint = "https://changed.example.test";
        await expect(couchResource.read()).resolves.toBe(couchSeed);
        await expect(objectResource.read()).resolves.toBe(objectSeed);
        expect(couchReplicator.getReplicationPBKDF2Salt).toHaveBeenCalledWith(couchSnapshot, true);
        expect(objectReplicator.getReplicationPBKDF2Salt).toHaveBeenCalledWith(objectSnapshot, true);

        await Promise.all([couchResource.dispose(), objectResource.dispose()]);
        expect(couchReplicator.closeReplication).toHaveBeenCalledOnce();
        expect(objectReplicator.closeReplication).toHaveBeenCalledOnce();
    });

    it("reads the Security Seed once per resource, including concurrent reads, and refreshes for a new resource", async () => {
        const settings = createSettings();
        const factory = createCouchDBSecuritySeedResourceFactory({} as never);
        const firstResource = await factory(settings);
        const firstReplicator = mocks.couchDB[0];
        const firstSeed = new Uint8Array([1]);
        firstReplicator.getReplicationPBKDF2Salt.mockResolvedValue(firstSeed);

        const [first, concurrent] = await Promise.all([firstResource.read(), firstResource.read()]);
        expect(first).toBe(firstSeed);
        expect(concurrent).toBe(firstSeed);
        await expect(firstResource.read()).resolves.toBe(firstSeed);
        expect(firstReplicator.getReplicationPBKDF2Salt).toHaveBeenCalledOnce();
        expect(firstReplicator.getReplicationPBKDF2Salt).toHaveBeenCalledWith({ ...settings }, true);
        await firstResource.dispose();

        const nextResource = await factory(settings);
        const nextReplicator = mocks.couchDB[1];
        const nextSeed = new Uint8Array([2]);
        nextReplicator.getReplicationPBKDF2Salt.mockResolvedValue(nextSeed);
        await expect(nextResource.read()).resolves.toBe(nextSeed);
        expect(nextReplicator.getReplicationPBKDF2Salt).toHaveBeenCalledOnce();
        expect(nextReplicator.getReplicationPBKDF2Salt).toHaveBeenCalledWith({ ...settings }, true);
        await nextResource.dispose();
    });

    it("retries a failed Security Seed read within the same resource", async () => {
        const resource = await createCouchDBSecuritySeedResourceFactory({} as never)(createSettings());
        const replicator = mocks.couchDB[0];
        const failure = new Error("connection interrupted");
        const seed = new Uint8Array([1]);
        replicator.getReplicationPBKDF2Salt.mockRejectedValueOnce(failure).mockResolvedValueOnce(seed);

        await expect(resource.read()).rejects.toBe(failure);
        await expect(resource.read()).resolves.toBe(seed);
        await expect(resource.read()).resolves.toBe(seed);
        expect(replicator.getReplicationPBKDF2Salt).toHaveBeenCalledTimes(2);
        await resource.dispose();
    });

    it("checks synchronisation information through an owned connection and disposes the private Replicator", async () => {
        const settings = createSettings();
        const snapshot = { ...settings };
        const resource = await createCouchDBSynchronisationInformationResourceFactory({} as never)(settings);
        const replicator = mocks.couchDB[0];
        const database = { close: vi.fn() };
        const close = vi.fn(async () => undefined);
        replicator.connectRemoteCouchDBWithSetting.mockResolvedValue({ db: database, close });

        settings.couchDB_DBNAME = "changed-vault";
        await expect(resource.check()).resolves.toBe(true);
        expect(replicator.connectRemoteCouchDBWithSetting).toHaveBeenCalledWith(snapshot, false, true);
        expect(mocks.checkSyncInfo).toHaveBeenCalledWith(database);
        expect(close).toHaveBeenCalledOnce();
        expect(database.close).not.toHaveBeenCalled();

        await resource.dispose();
        expect(replicator.closeReplication).toHaveBeenCalledOnce();
    });

    it("preserves a CouchDB connection or setup failure for the settings flow to report", async () => {
        const reason = "connection failed";
        const resource = await createCouchDBSynchronisationInformationResourceFactory({} as never)(createSettings());
        const replicator = mocks.couchDB[0];
        replicator.connectRemoteCouchDBWithSetting.mockResolvedValue(reason);

        await expect(resource.check()).rejects.toMatchObject({ message: reason });
    });

    it("closes the owned connection when synchronisation-information verification rejects", async () => {
        const resource = await createCouchDBSynchronisationInformationResourceFactory({} as never)(createSettings());
        const replicator = mocks.couchDB[0];
        const database = { close: vi.fn() };
        const close = vi.fn(async () => undefined);
        const failure = new Error("verification failed");
        replicator.connectRemoteCouchDBWithSetting.mockResolvedValue({ db: database, close });
        mocks.checkSyncInfo.mockRejectedValue(failure);

        await expect(resource.check()).rejects.toBe(failure);
        expect(close).toHaveBeenCalledOnce();
        expect(database.close).not.toHaveBeenCalled();

        await resource.dispose();
        expect(replicator.closeReplication).toHaveBeenCalledOnce();
    });

    it("creates an Initial Fetch Fast Forward resource from a settings snapshot and leaves ownership to the resource", async () => {
        const host = { name: "host" };
        const settings = createSettings();
        const snapshot = { ...settings };
        const prepare = vi.fn(async () => undefined);
        const dispose = vi.fn(async () => undefined);
        const resource = { prepare, dispose };
        const factory = createCouchDBInitialFetchFastForwardResourceFactory(host as never);
        mocks.initialFetchFastForwardResource = resource;

        const result = await factory(settings);
        const replicator = mocks.couchDB[0];

        settings.couchDB_URI = "https://changed.example.test";
        expect(replicator.createInitialFetchFastForwardResource).toHaveBeenCalledWith(snapshot);
        expect(replicator.createInitialFetchFastForwardResource.mock.calls[0][0]).not.toBe(settings);
        expect(replicator.host).toBe(host);
        expect(result).toBe(resource);

        await expect(result.prepare()).resolves.toBeUndefined();
        await result.dispose();
        expect(prepare).toHaveBeenCalledOnce();
        expect(dispose).toHaveBeenCalledOnce();
    });
});
