import type { PreparedDeviceObservations } from "./deviceObservations.types";
import { LOG_LEVEL_VERBOSE } from "@vrtmrz/livesync-commonlib/compat/common/types";
import {
    createServiceFeature,
    type NecessaryServices,
} from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { ChunkCandidateResult } from "@vrtmrz/livesync-commonlib/diagnostics";
import { createInstanceLogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import type { AgreementReportInspectionOptions } from "./inspectAgreementReports";
import { registerAppliedGcAcknowledgement } from "./appliedGcAcknowledgement";
import { createAgreementHistory } from "./agreementPoints.exchange";
import { createDeviceMembershipManagement, type DeviceMembershipManagement } from "./deviceMembership";
import { createDeviceSummaryPublication } from "./deviceSummaryPublication";
import { createDeviceSummaryInspection } from "./deviceSyncSummaries.inspection";
import { createDeviceSummarySessionFactory } from "./deviceSyncSummaries.session";
import { createHistoryPinService } from "./historyPinService";
import { createLocalDeviceRecording, localDatabaseId, type LocalRecordingSession } from "./localDeviceRecording";

import {
    createDeviceSummaryExchange,
    type DeviceSyncReadmissionScope,
    type ObservedDeviceSummaries,
    type VerifiedReadmissionPublication,
} from "./deviceSyncSummaries";
import type { FileReflectionProvenance } from "@/serviceModules/FileReflectionProvenance";
import { createGCReviewOperations } from "./managementView.review";
import { createGCCollectionOperations } from "./managementView.collection";
import { createGCProviderSession } from "./providerSession";
import { withDiagnosticSource } from "./managementReview.inspection";

export type { DeviceSyncReadmissionScope, VerifiedReadmissionPublication } from "./deviceSyncSummaries";
export {
    type CoordinatedGcBlocker,
    type CoordinatedGcBlockerCode,
    type CoordinatedGcManagementView,
    type CoordinatedGcReview,
    type CoordinatedGcStatus,
} from "./managementView";
import { createCoordinatedGcManagementView } from "./managementView";

type PreparationHost = NecessaryServices<
    | "database"
    | "databaseEvents"
    | "replicator"
    | "replication"
    | "setting"
    | "appLifecycle"
    | "keyValueDB"
    | "path"
    | "API",
    never
> & { serviceModules: { fileReflectionProvenance: FileReflectionProvenance } };

export type { PreparedDeviceObservations } from "./deviceObservations.types";

export interface DeviceSyncPreparationView {
    readonly management: import("./managementView").CoordinatedGcManagementView;
    readonly membership: DeviceMembershipManagement;
    clearHistoryPins(): Promise<void>;
    getPrepared(): PreparedDeviceObservations | undefined;
    /** Apply the admitted publication floor to that device's latest observation. */
    getObservedSummaries(admitted?: VerifiedReadmissionPublication): ObservedDeviceSummaries | undefined;
    /** The management caller supplies the durable applied GC generation of the identified local database. */
    publishForReadmission(scope: DeviceSyncReadmissionScope): Promise<VerifiedReadmissionPublication | undefined>;
    /** Inspect this configured CouchDB remote. Pending local work requires independent evidence from its owners. */
    inspectRemoteCandidates(
        options?: Pick<AgreementReportInspectionOptions, "range" | "signal" | "readPendingReferences">
    ): Promise<ChunkCandidateResult>;
}

export const useCoordinatedGC = createServiceFeature(
    ({ services, serviceModules }: PreparationHost): DeviceSyncPreparationView => {
        const log = createInstanceLogFunction("SF:CoordinatedGC", services.API);
        const logVerbose = (message: string) => log(message, LOG_LEVEL_VERBOSE);
        const historyPins = createHistoryPinService(services.keyValueDB, () => services.setting.currentSettings());
        const recording = createLocalDeviceRecording(
            services,
            serviceModules.fileReflectionProvenance,
            historyPins,
            logVerbose
        );
        const captureSummarySession = createDeviceSummarySessionFactory(
            () => services.setting.currentSettings(),
            services.replicator
        );
        const summaries = createDeviceSummaryExchange(captureSummarySession, services.keyValueDB, logVerbose);
        const agreements = createAgreementHistory(services.keyValueDB, logVerbose);
        const { assertActive } = recording;
        function exchangeObservations(active: LocalRecordingSession) {
            const connection = captureSummarySession(() => assertActive(active));
            return summaries.withHeadWriter(connection, async ({ check, withSession, publishAndRead }) => {
                const view = await recording.openVerifiedPrefix(active);
                check();
                if (!view) {
                    return;
                }
                agreements.setObserved(undefined);
                const observed = await withSession(async (remote) => {
                    const [editions, authority] = await Promise.all([
                        publishAndRead(remote, view),
                        remote.readAgreementAuthority?.().catch((): undefined => undefined),
                    ]);
                    check();
                    try {
                        await historyPins.publishForExchange(remote, authority, view, check);
                    } catch {
                        check();
                        logVerbose("History Pins could not be exchanged with this remote.");
                    }
                    return await agreements.record(remote, view, editions, authority, check);
                });
                check();
                agreements.setObserved(observed);
            });
        }
        const publication = createDeviceSummaryPublication(services, recording, exchangeObservations, logVerbose);
        recording.installHooks({
            continuousStarted: publication.request,
            continuousStopped: publication.cancelLiveTimer,
            retired() {
                publication.retire();
                summaries.retire();
                agreements.retire();
                historyPins.retire();
            },
            changed: publication.onLocalChange,
            pinSettingsChanged: publication.onPinSettingsChanged,
        });
        publication.installHooks();
        registerAppliedGcAcknowledgement(services.replication, recording, summaries, publication.request, logVerbose);
        const inspection = {
            services,
            recording,
            summaries: createDeviceSummaryInspection(
                captureSummarySession,
                summaries.readPreviousSummaries,
                agreements.readRevisionReferencesForInspection,
                historyPins.forInspection
            ),
        };

        const provider = createGCProviderSession(services);
        const management = createCoordinatedGcManagementView({
            ...createGCReviewOperations(inspection, provider),
            ...createGCCollectionOperations(inspection, provider, historyPins.pruneExpiredPins),
        });

        async function publishForReadmission(scope: DeviceSyncReadmissionScope, check?: () => void) {
            const active = recording.currentSession();
            if (!active) return;
            return summaries.publishForReadmission(
                scope,
                () => {
                    check?.();
                    assertActive(active);
                },
                () => recording.getPrepared(active)
            );
        }

        return {
            management,
            membership: createDeviceMembershipManagement(provider.withMembership, (scope, _previous, check) =>
                publishForReadmission(scope, check)
            ),
            async clearHistoryPins() {
                const active = recording.currentSession();
                if (!active) throw new Error("The local database is unavailable for clearing history Pins.");
                await historyPins.clear(await localDatabaseId(active.owner), () => assertActive(active));
                publication.request(active);
            },
            getPrepared: recording.getPrepared,
            getObservedSummaries: agreements.getObserved,
            async inspectRemoteCandidates(options = {}) {
                const active = recording.currentSession();
                if (!active) throw new Error("The local database is unavailable for Garbage Collection inspection.");
                return await withDiagnosticSource(inspection, active, options.signal, async (source, databaseId) => {
                    return await inspection.summaries.inspectRemote(
                        {
                            ...options,
                            source,
                            readMissingRevisionReferences: (id, rev) =>
                                recording.readRevisionReferences(active, id, rev, options.signal),
                        },
                        databaseId,
                        () => assertActive(active)
                    );
                });
            },
            publishForReadmission,
        };
    }
);
