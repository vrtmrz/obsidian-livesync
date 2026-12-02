import {
    publishDeviceSyncSummary,
    readDeviceSyncSummaries,
    REMOTE_RESOURCE_KINDS,
    type DeviceSyncSummaryEvidence,
    type DeviceSyncSummaryFingerprint,
    type DeviceSyncSummaryParticipant,
    type DeviceSyncSummarySession,
    type DeviceSyncSummaryStore,
} from "@vrtmrz/livesync-commonlib/replication";
import type { RemoteDBSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { IReplicatorService } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import { cancelableDelay } from "octagonal-wheels/promises";
import { getCouchDBReplicatorConfigurationIdentity } from "@/common/core/replication/configurationIdentity";
import type { FileReflectionProvenanceStoreFactory } from "@/serviceModules/FileReflectionProvenance";
import type { PreparedDeviceObservations } from "./index";

export type ObservedDeviceSummaries = {
    readonly remoteId: string;
    readonly participants: readonly DeviceSyncSummaryParticipant[];
};

async function prepareSummary(view: PreparedDeviceObservations): Promise<DeviceSyncSummaryEvidence> {
    const anchors: DeviceSyncSummaryEvidence["anchors"][number][] = [];
    for await (const anchor of view.branchAnchors()) {
        const observation = await view.readDocument(anchor.id);
        const exact = observation?.kind === "metadata" && observation.revisions.find(({ rev }) => rev === anchor.rev);
        anchors.push(exact ? { ...anchor, chunkIds: exact.chunkIds } : anchor);
    }
    return { databaseId: view.databaseId, through: view.through, lastAppliedGC: null, anchors };
}

// Reuse the owner's verified reads during this exchange. A page PUT must be verified against the remote.
function bindStore(store: DeviceSyncSummaryStore, check: () => void): DeviceSyncSummaryStore {
    const reads = new Map<string, ReturnType<DeviceSyncSummaryStore["read"]>>();
    return {
        read(id) {
            check();
            const previous = reads.get(id);
            if (previous) return previous;
            const read = store.read(id);
            reads.set(id, read);
            return read;
        },
        async prepare(id, payload, rev) {
            check();
            const document = await store.prepare(id, payload, rev);
            return {
                bytes: document.bytes,
                write() {
                    check();
                    reads.delete(id);
                    return document.write();
                },
            };
        },
        remove(id, rev) {
            check();
            reads.delete(id);
            return store.remove(id, rev);
        },
    };
}

export async function exchangeDeviceSyncSummaries(
    remote: DeviceSyncSummarySession,
    view: PreparedDeviceObservations,
    storage: FileReflectionProvenanceStoreFactory,
    check: () => void
): Promise<ObservedDeviceSummaries> {
    check();
    const session = { ...remote, store: bindStore(remote.store, check) };
    const indexes = storage.openSimpleStore<Record<string, DeviceSyncSummaryFingerprint>>("gc-summary-observers-v1");
    const key = JSON.stringify([view.databaseId, remote.remoteId, remote.deviceId]);
    const previous = (await indexes.get(key)) ?? {};
    const evidence = await prepareSummary(view);
    check();
    const next = new Map(Object.entries(previous));
    const own = await publishDeviceSyncSummary(session, evidence, next.get(session.deviceId));
    if (own) next.set(session.deviceId, own);
    const reports = await readDeviceSyncSummaries(session, Object.fromEntries(next));
    check();
    const participants = reports.map(
        (report): DeviceSyncSummaryParticipant =>
            report.status === "verified" &&
            report.deviceId === session.deviceId &&
            (!own || report.evidence.databaseId !== view.databaseId)
                ? { status: "unknown", deviceId: report.deviceId }
                : report
    );
    for (const report of participants) {
        if (report.status === "verified") {
            next.set(report.deviceId, {
                databaseId: report.evidence.databaseId,
                publication: report.publication,
                fingerprint: report.fingerprint,
            });
        }
    }
    const changed = [...next].some(([id, seen]) => {
        const old = previous[id];
        return (
            old?.publication !== seen.publication ||
            old.fingerprint !== seen.fingerprint ||
            old.databaseId !== seen.databaseId
        );
    });
    if (changed) await indexes.set(key, Object.fromEntries(next));
    check();
    return { remoteId: remote.remoteId, participants };
}

export function createDeviceSummaryExchange(
    getPrepared: () => PreparedDeviceObservations | undefined,
    settings: () => RemoteDBSettings,
    replicator: Pick<IReplicatorService, "createRemoteResource">,
    storage: FileReflectionProvenanceStoreFactory,
    failed: () => void
) {
    let retired = 0;
    let running = false;
    let pending = false;
    let timer: ReturnType<typeof cancelableDelay> | undefined;
    let observed: ObservedDeviceSummaries | undefined;

    async function run() {
        if (running || !pending || timer !== undefined) return;
        pending = false;
        const view = getPrepared();
        if (!view) return;
        const epoch = retired;
        const snapshot = { ...settings() };
        const identity = getCouchDBReplicatorConfigurationIdentity(snapshot);
        function check() {
            if (epoch !== retired || getCouchDBReplicatorConfigurationIdentity(settings()) !== identity) {
                throw new Error("Device Sync Summary exchange retired");
            }
        }
        running = true;
        observed = undefined;
        try {
            const resource = await replicator.createRemoteResource(
                REMOTE_RESOURCE_KINDS.DEVICE_SYNC_SUMMARIES,
                snapshot
            );
            if (!resource) return;
            try {
                check();
                const result = await resource.withSession((remote) =>
                    exchangeDeviceSyncSummaries(remote, view, storage, check)
                );
                check();
                observed = result;
            } finally {
                await resource.dispose();
            }
        } catch {
            if (retired === epoch) failed();
        } finally {
            running = false;
            void run();
        }
    }

    return {
        request(delay = 0) {
            pending = true;
            if (delay) {
                if (timer) return;
                const scheduled = cancelableDelay(delay);
                timer = scheduled;
                void scheduled.promise.then(() => {
                    if (timer !== scheduled) return;
                    timer = undefined;
                    void run();
                });
                return;
            }
            timer?.cancel();
            timer = undefined;
            void run();
        },
        retire() {
            retired++;
            timer?.cancel();
            timer = undefined;
            pending = false;
            observed = undefined;
        },
        getObserved: () => observed,
    };
}
