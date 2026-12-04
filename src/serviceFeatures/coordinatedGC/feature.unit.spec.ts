import { setup, setupSummaryRemote } from "./test/feature.fixture";
import { describe, expect, it, vi } from "vitest";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import { REMOTE_COUCHDB } from "@vrtmrz/livesync-commonlib/compat/common/types";

describe("Coordinated GC management status", () => {
    it("uses a declared provider capability and rejects structural method lookalikes", async () => {
        const { settings, services, feature } = await setup();
        settings.couchDB_URI = "https://couchdb.invalid";
        settings.couchDB_DBNAME = "gc-capability";
        await services.databaseEvents.onDatabaseHasReady();

        const enrol = vi.fn(async () => undefined as never);
        let activeReplicator: object = {
            couchDBGC: { management: { enrolCouchDBGc: enrol } },
        };
        const activeContext = {
            configurationIdentity: "configured",
            provider: {
                kind: REMOTE_COUCHDB,
                isConfigured: () => true,
                configurationIdentity: () => "configured",
            },
            get replicator() {
                return activeReplicator;
            },
        };
        Object.assign(services.replicator, {
            runWithActiveReplicatorContext: async (use: (context: typeof activeContext) => unknown) =>
                await use(activeContext),
            runBoundedRemoteActivity: async (operation: () => unknown) => await operation(),
        });

        await expect(feature.management.enrol()).resolves.toBeUndefined();
        expect(enrol).toHaveBeenCalledOnce();

        activeReplicator = {
            enrolCouchDBGc: enrol,
            withDeviceSyncSummaryStore: vi.fn(),
            collectCouchDBGcBatch: vi.fn(),
            resumeCouchDBGcBatch: vi.fn(),
            cancelCouchDBGcBatch: vi.fn(),
            releaseCouchDBGcRecovery: vi.fn(),
        };
        await expect(feature.management.enrol()).rejects.toThrow(
            "This CouchDB Replicator does not support coordinated Garbage Collection."
        );
    });

    it("reads the observer ID and GC control without reading or writing summary documents", async () => {
        const { settings, services, feature } = await setup();
        settings.couchDB_URI = "https://couchdb.invalid";
        settings.couchDB_DBNAME = "gc-status";
        const { remote, resource, read, write } = setupSummaryRemote("observer", []);
        const control = {
            completedGeneration: 4,
            state: "preparing" as const,
            runId: "run-one",
            owner: "observer",
            started: 123,
        };
        const readAgreementAuthority = vi
            .fn()
            .mockResolvedValueOnce({ revision: "control-one", deviceIds: [], gc: control })
            .mockResolvedValueOnce({ revision: "control-two", deviceIds: [] });
        remote.readAgreementAuthority = readAgreementAuthority;
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        await services.databaseEvents.onDatabaseHasReady();

        await expect(feature.management.readStatus()).resolves.toEqual({
            kind: "available",
            observerDeviceId: "observer",
            control,
        });
        await expect(feature.management.readStatus()).resolves.toEqual({
            kind: "available",
            observerDeviceId: "observer",
            control: undefined,
        });
        expect(readAgreementAuthority).toHaveBeenCalledTimes(2);
        expect(read).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
    });

    it("reports unavailable when no summary session or authority reader is available", async () => {
        const { services, feature } = await setup();
        await services.databaseEvents.onDatabaseHasReady();
        await expect(feature.management.readStatus()).resolves.toEqual({ kind: "unavailable" });

        const { remote, resource } = setupSummaryRemote();
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        await expect(feature.management.readStatus()).resolves.toEqual({ kind: "unavailable" });
        expect(remote.readAgreementAuthority).toBeUndefined();
    });

    it("reports unavailable after an authority read failure or a settings change during the read", async () => {
        const { settings, services, feature } = await setup();
        settings.couchDB_URI = "https://couchdb.invalid";
        settings.couchDB_DBNAME = "gc-status-read-failure";
        const { remote, resource } = setupSummaryRemote();
        remote.readAgreementAuthority = vi.fn(async () => {
            throw new Error("authority read failed");
        });
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        await services.databaseEvents.onDatabaseHasReady();
        await expect(feature.management.readStatus()).resolves.toEqual({ kind: "unavailable" });

        const started = promiseWithResolvers<void>();
        const release = promiseWithResolvers<void>();
        remote.readAgreementAuthority = vi.fn(async () => {
            started.resolve();
            await release.promise;
            return { revision: "control-one", deviceIds: [], gc: undefined };
        });
        const pending = feature.management.readStatus();
        await started.promise;
        settings.couchDB_DBNAME = "gc-status-after-switch";
        release.resolve();

        await expect(pending).resolves.toEqual({ kind: "unavailable" });
    });
});
