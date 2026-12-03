import {
    publishDeviceAgreementReport,
    publishDeviceSyncSummary,
    publishDeviceSyncSummaryForReadmission,
    readDeviceSyncSummaries,
    type DeviceSyncSummaryEvidence,
    type DeviceSyncSummaryFingerprint,
    type DeviceSyncSummaryParticipant,
    type DeviceSyncSummarySession,
    type DeviceSyncSummaryStore,
} from "@vrtmrz/livesync-commonlib/replication";
import type { FileReflectionProvenanceStoreFactory } from "@/serviceModules/FileReflectionProvenance";
import type { AgreementPointHistory } from "./agreementPoints";
import { deviceScopeKey } from "./deviceScope";
import type {
    DeviceSyncReadmissionScope,
    ObservedDeviceSummaries,
    VerifiedReadmissionPublication,
} from "./deviceSyncSummaries.observed";
import type { PreparedDeviceObservations } from "./localDeviceRecording.types";

export async function prepareSummary(
    view: PreparedDeviceObservations,
    { includeExactReferences }: { includeExactReferences: boolean }
): Promise<Omit<DeviceSyncSummaryEvidence, "lastAppliedGC">> {
    const anchors: DeviceSyncSummaryEvidence["anchors"][number][] = [];
    for await (const anchor of view.branchAnchors()) {
        if (!includeExactReferences) {
            anchors.push({ id: anchor.id, rev: anchor.rev });
            continue;
        }
        const chunkIds = await view.readRevisionReferences(anchor.id, anchor.rev);
        anchors.push(chunkIds !== undefined ? { ...anchor, chunkIds } : anchor);
    }
    return { databaseId: view.databaseId, through: view.through, anchors };
}

// Reuse the owner's verified reads during this exchange. A page PUT must be verified against the remote.
export function bindStore(store: DeviceSyncSummaryStore, check: () => void): DeviceSyncSummaryStore {
    const reads = new Map<string, ReturnType<DeviceSyncSummaryStore["read"]>>();
    return {
        read(id) {
            check();
            const previous = reads.get(id);
            if (previous) {
                return previous;
            }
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

export function openSummaryIndex(storage: FileReflectionProvenanceStoreFactory) {
    return storage.openSimpleStore<Record<string, DeviceSyncSummaryFingerprint>>("gc-summary-observers-v1");
}

export async function exchangeDeviceSyncSummaries(
    remote: DeviceSyncSummarySession,
    view: PreparedDeviceObservations,
    storage: FileReflectionProvenanceStoreFactory,
    check: () => void
): Promise<ObservedDeviceSummaries> {
    check();
    const session = { ...remote, store: bindStore(remote.store, check) };
    const indexes = openSummaryIndex(storage);
    const key = deviceScopeKey(view.databaseId, remote);
    const previous = (await indexes.get(key)) ?? {};
    const [evidence, lastAppliedGC] = await Promise.all([
        prepareSummary(view, { includeExactReferences: false }),
        remote.readAppliedGC?.(),
    ]);
    check();
    const next = new Map(Object.entries(previous));
    const own = await publishDeviceSyncSummary(
        session,
        { ...evidence, lastAppliedGC: lastAppliedGC ?? null },
        next.get(session.deviceId)
    );
    const minimums = own ? { ...previous, [session.deviceId]: own } : previous;
    const reports = await readDeviceSyncSummaries(session, minimums);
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
    if (changed) {
        await indexes.set(key, Object.fromEntries(next));
    }
    check();
    return { remoteId: remote.remoteId, participants };
}

export async function publishReadmissionSummary(
    remote: DeviceSyncSummarySession,
    view: PreparedDeviceObservations,
    scope: DeviceSyncReadmissionScope,
    storage: FileReflectionProvenanceStoreFactory,
    check: () => void
): Promise<VerifiedReadmissionPublication | undefined> {
    if (remote.remoteId !== scope.remoteId || remote.deviceId !== scope.deviceId) {
        return;
    }
    const indexes = openSummaryIndex(storage);
    const key = deviceScopeKey(view.databaseId, remote);
    const previous = (await indexes.get(key)) ?? {};
    const evidence = await prepareSummary(view, { includeExactReferences: true });
    check();
    const own = await publishDeviceSyncSummaryForReadmission(
        remote,
        { ...evidence, lastAppliedGC: scope.lastAppliedGC },
        Object.prototype.hasOwnProperty.call(previous, scope.deviceId) ? previous[scope.deviceId] : undefined,
        check
    );
    check();
    if (!own || own.databaseId !== scope.databaseId) {
        return;
    }
    await indexes.set(key, { ...previous, [scope.deviceId]: own });
    check();
    return { ...scope, ...own };
}

export async function publishObservedHistory(
    remote: DeviceSyncSummarySession,
    view: PreparedDeviceObservations,
    history: AgreementPointHistory,
    checkAuthority: () => Promise<boolean>,
    check: () => void
): Promise<"complete" | "partial" | "stale"> {
    const report = await history.exportReport(check, async (id, revision, qualified) => {
        if (qualified) {
            return;
        }
        return await view.readRevisionReferences(id, revision);
    });
    if (!(await checkAuthority())) return "stale";
    check();
    const stored = await publishDeviceAgreementReport({ ...remote, store: bindStore(remote.store, check) }, report);
    check();
    return stored ? report.coverage : "partial";
}
