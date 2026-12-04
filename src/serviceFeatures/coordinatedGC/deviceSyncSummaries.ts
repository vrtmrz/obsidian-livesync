import {
    publishAppliedDeviceSyncSummary,
    readDeviceSyncSummaries,
    type DeviceSyncSummarySession,
} from "@vrtmrz/livesync-commonlib/replication";
import { Semaphore, withSemaphore } from "octagonal-wheels/concurrency/semaphore";
import type { FileReflectionProvenanceStoreFactory } from "@/serviceModules/FileReflectionProvenance";
import type { DeviceObservationPrefix } from "./deviceObservations.types";
import type { DeviceSyncReadmissionScope, VerifiedReadmissionPublication } from "./deviceSyncSummaries.observed";
import type { CaptureDeviceSummarySession, CapturedDeviceSummarySession } from "./deviceSyncSummaries.session";
import {
    bindStore,
    exchangeDeviceSyncSummaries,
    openSummaryIndex,
    prepareSummary,
    publishReadmissionSummary,
} from "./deviceSyncSummaries.publication";
import { deviceScopeKey } from "./deviceScope";
import { isNonNegativeSafeInteger } from "./validation";

export type {
    DeviceSyncReadmissionScope,
    ObservedDeviceSummaries,
    VerifiedReadmissionPublication,
} from "./deviceSyncSummaries.observed";

type HeadWriter = CapturedDeviceSummarySession & {
    publishAndRead(
        this: void,
        remote: DeviceSyncSummarySession,
        view: DeviceObservationPrefix
    ): ReturnType<typeof exchangeDeviceSyncSummaries>;
};

/** Publish this device's Head through a single writer shared by sync and readmission. */
export function createDeviceSummaryExchange(
    captureSession: CaptureDeviceSummarySession,
    storage: FileReflectionProvenanceStoreFactory,
    reportFailure: (message: string) => void
) {
    const publishing = Semaphore(1);
    let acknowledged: { key: string; generation: number } | undefined;

    function withHeadWriter<T>(
        connection: CapturedDeviceSummarySession,
        use: (writer: HeadWriter) => Promise<T>
    ): Promise<T> {
        return withSemaphore(publishing, async () => {
            connection.check();
            return await use({
                ...connection,
                publishAndRead: (remote, view) => exchangeDeviceSyncSummaries(remote, view, storage, connection.check),
            });
        });
    }

    async function publishForReadmission(
        request: DeviceSyncReadmissionScope,
        checkCurrent: () => void,
        getReadmissionView: () => DeviceObservationPrefix | undefined
    ): Promise<VerifiedReadmissionPublication | undefined> {
        const scope = { ...request };
        if (!isNonNegativeSafeInteger(scope.lastAppliedGC)) {
            return;
        }
        try {
            const connection = captureSession(checkCurrent);
            const receipt = await withHeadWriter(connection, async ({ check, withSession }) => {
                const view = getReadmissionView();
                check();
                if (!view || view.databaseId !== scope.databaseId) {
                    return;
                }
                return await withSession((remote) => publishReadmissionSummary(remote, view, scope, storage, check));
            });
            connection.check();
            return receipt;
        } catch {
            return;
        }
    }

    async function acknowledgeAppliedGeneration(
        scope: DeviceSyncReadmissionScope,
        checkCurrent: () => void,
        getView: () => Promise<DeviceObservationPrefix | undefined>
    ) {
        const key = deviceScopeKey(scope.databaseId, scope);
        return await withHeadWriter(captureSession(checkCurrent), async ({ check, withSession }) => {
            if (acknowledged?.key === key && acknowledged.generation === scope.lastAppliedGC) return;
            return await withSession(async (remote) => {
                if (
                    remote.remoteId !== scope.remoteId ||
                    remote.deviceId !== scope.deviceId ||
                    !remote.deviceIds.includes(scope.deviceId) ||
                    (await remote.readAppliedGC?.()) !== scope.lastAppliedGC
                )
                    return;
                check();
                const indexes = openSummaryIndex(storage);
                const previous = (await indexes.get(key)) ?? {};
                const store = bindStore(remote.store, check);
                const own = await publishAppliedDeviceSyncSummary(
                    { ...remote, store },
                    scope,
                    async () => {
                        const view = await getView();
                        if (!view || view.databaseId !== scope.databaseId) {
                            throw new Error("The local database changed during GC acknowledgement.");
                        }
                        return prepareSummary(view, { includeExactReferences: false });
                    },
                    Object.prototype.hasOwnProperty.call(previous, scope.deviceId)
                        ? previous[scope.deviceId]
                        : undefined
                );
                check();
                if (!own) return;
                const [verified] = await readDeviceSyncSummaries(
                    { ...remote, store, deviceIds: [scope.deviceId] },
                    { [scope.deviceId]: own }
                );
                check();
                if (verified?.status !== "verified" || verified.evidence.lastAppliedGC !== scope.lastAppliedGC) {
                    return;
                }
                try {
                    await indexes.set(key, { ...previous, [scope.deviceId]: own });
                } catch {
                    check();
                    reportFailure("The verified GC acknowledgement could not be recorded locally.");
                }
                check();
                acknowledged = { key, generation: scope.lastAppliedGC };
                return true;
            });
        });
    }

    return {
        withHeadWriter,
        publishForReadmission,
        acknowledgeAppliedGeneration,
        readPreviousSummaries(this: void, databaseId: string) {
            const index = openSummaryIndex(storage);
            return (remote: Pick<DeviceSyncSummarySession, "remoteId" | "deviceId">) =>
                index.get(deviceScopeKey(databaseId, remote));
        },
        retire() {
            acknowledged = undefined;
        },
    };
}

export type DeviceSummaryExchange = ReturnType<typeof createDeviceSummaryExchange>;
