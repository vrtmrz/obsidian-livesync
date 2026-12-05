import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { DiagnosticDatabaseSource } from "@vrtmrz/livesync-commonlib/diagnostics";
import { GC_COLLECTION_BATCH_SIZE, GC_MAX_COLLECTION_CANDIDATES } from "@vrtmrz/livesync-commonlib/replication";
import { arrayToChunkedArray } from "octagonal-wheels/collection";
import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import { getCouchDBReplicatorConfigurationIdentity } from "@/common/core/replication/configurationIdentity";
import type { DeviceSummaryInspection } from "./deviceSyncSummaries.inspection";
import { localDatabaseId, type LocalDeviceRecording, type LocalRecordingSession } from "./localDeviceRecording";
import type { CoordinatedGcReview, GcDeletion } from "./managementView";
import {
    createManagementReview,
    hasTrustedCollectionProjection,
    markManagementSourceChanged,
} from "./managementReview";
import {
    readCandidateRevisions,
    readLocalLiveLeafReferences,
    sameDiagnosticSourcePosition,
} from "./managementReview.sources";

type InspectionSource = {
    services: NecessaryServices<"API" | "setting", never>["services"];
    recording: Pick<LocalDeviceRecording, "assertActive" | "readRevisionReferences">;
};

/** Local observation and remote capabilities captured for a single inspection. */
export type GCInspectionContext = {
    services: NecessaryServices<"API" | "setting" | "replicator", never>["services"];
    recording: Pick<LocalDeviceRecording, "assertActive" | "isActive" | "currentSession" | "readRevisionReferences">;
    summaries: DeviceSummaryInspection;
};

/** Open a diagnostic reader for this local database and close it after the inspection. */
export async function withDiagnosticSource<T>(
    { services, recording }: InspectionSource,
    active: LocalRecordingSession,
    signal: AbortSignal | undefined,
    use: (source: DiagnosticDatabaseSource, databaseId: string, settings: ObsidianLiveSyncSettings) => Promise<T>
): Promise<T> {
    const { assertActive } = recording;
    assertActive(active);
    const [{ createCouchDBDiagnosticSource }, databaseId] = await Promise.all([
        import("@vrtmrz/livesync-commonlib/diagnostics"),
        localDatabaseId(active.owner),
    ]);
    assertActive(active);
    const settings = { ...services.setting.currentSettings() };
    const source = createCouchDBDiagnosticSource({
        settings,
        signal,
        fetch: (request, init) =>
            settings.useRequestAPI
                ? services.API.nativeFetch(request, init)
                : services.API.webCompatFetch(request, init),
    });
    try {
        assertActive(active);
        return await use(source, databaseId, settings);
    } finally {
        await source.close();
    }
}

/** Re-evaluate the confirmed candidates against current local and remote evidence. */
export async function inspectGCSelection(
    context: InspectionSource & { summaries: Pick<DeviceSummaryInspection, "inspectRemote"> },
    active: LocalRecordingSession,
    expectedSettingsIdentity: string,
    expectedLockedRunId?: string,
    confirmedCandidates?: readonly GcDeletion[]
): Promise<CoordinatedGcReview> {
    const { recording, summaries } = context;
    const { assertActive } = recording;
    const databaseId = await localDatabaseId(active.owner);
    return await withDiagnosticSource(context, active, undefined, async (source, currentDatabaseId, settings) => {
        if (
            databaseId !== currentDatabaseId ||
            getCouchDBReplicatorConfigurationIdentity(settings) !== expectedSettingsIdentity
        ) {
            throw new Error("The configured remote or local database changed during Garbage Collection inspection.");
        }
        const sourcePosition = await source.info();
        const inspection = await summaries.inspectRemote(
            {
                source,
                plannedCollection: true,
                readMissingRevisionReferences: (id, rev) => recording.readRevisionReferences(active, id, rev),
                async readPendingReferences(scope) {
                    assertActive(active);
                    const observed = await readLocalLiveLeafReferences(active.owner, scope, () => assertActive(active));
                    if ((await localDatabaseId(active.owner)) !== currentDatabaseId) {
                        throw new Error("The local database changed during Garbage Collection inspection.");
                    }
                    assertActive(active);
                    return [observed];
                },
            },
            currentDatabaseId,
            () => assertActive(active)
        );
        assertActive(active);
        const planned = inspection.planned;
        const confirmedIds = confirmedCandidates && new Set(confirmedCandidates.map(({ id }) => id));
        const ids = hasTrustedCollectionProjection(planned)
            ? planned.projectableCandidateIds
                  .filter((id) => !confirmedIds || confirmedIds.has(id))
                  .slice(0, GC_MAX_COLLECTION_CANDIDATES)
            : [];
        const candidates: GcDeletion[] = [];
        const failedIds: string[] = [];
        for (const page of arrayToChunkedArray(ids, GC_COLLECTION_BATCH_SIZE)) {
            const observed = await readCandidateRevisions(source, page);
            assertActive(active);
            candidates.push(...observed.candidates);
            failedIds.push(...observed.failedIds);
        }
        const currentSourcePosition = await source.info();
        assertActive(active);
        const stableInspection = sameDiagnosticSourcePosition(sourcePosition, currentSourcePosition)
            ? inspection
            : markManagementSourceChanged(inspection);
        return createManagementReview(
            stableInspection,
            currentDatabaseId,
            stableInspection.planned ? candidates : [],
            stableInspection.planned ? failedIds : [],
            expectedLockedRunId,
            confirmedCandidates !== undefined
        );
    });
}
