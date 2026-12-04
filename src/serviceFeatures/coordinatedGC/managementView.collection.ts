import { hasConfiguredCouchDB } from "./providerSession.predicates";
import { getCouchDBReplicatorConfigurationIdentity } from "@/common/core/replication/configurationIdentity";
import type { DeviceSyncSummarySession, GcCollectionPlan } from "@vrtmrz/livesync-commonlib/replication";
import { localDatabaseId, type LocalRecordingSession } from "./localDeviceRecording";
import { inspectGCSelection, type GCInspectionContext } from "./managementReview.inspection";
import type { ConfirmedGcSelection, CoordinatedGcManagementDependencies } from "./managementView";
import type { GCProviderSession } from "./providerSession";
import type { HistoryPinService } from "./historyPinService";
import {
    confirmedCandidateIntersection,
    hasAcceptableCollectionCoverage,
    matchesConfirmedGcSelection,
    matchesLockedCollectionPlan,
} from "./collectionRecheck";

/** Execute confirmed collection and recovery operations against a bound CouchDB session. */
export function createGCCollectionOperations(
    inspection: GCInspectionContext,
    provider: GCProviderSession,
    pruneExpiredPins: HistoryPinService["pruneExpiredPins"]
): Pick<CoordinatedGcManagementDependencies, "enrol" | "collect" | "resume" | "cancel" | "release"> {
    const { services, recording } = inspection;
    const { assertActive } = recording;

    async function recheckCandidates(
        plan: GcCollectionPlan,
        confirmation?: { selection: ConfirmedGcSelection; remote: DeviceSyncSummarySession }
    ): Promise<ReadonlySet<string>> {
        const active = recording.currentSession();
        const settings = services.setting.currentSettings();
        if (!active || !hasConfiguredCouchDB(settings) || !recording.isActive(active)) {
            return new Set<string>();
        }
        try {
            const latest = await inspectGCSelection(
                inspection,
                active,
                getCouchDBReplicatorConfigurationIdentity(settings),
                plan.runId,
                plan.candidates
            );
            if (!matchesLockedCollectionPlan(plan, latest) || !hasAcceptableCollectionCoverage(latest)) {
                return new Set<string>();
            }
            if (confirmation) {
                if (!matchesConfirmedGcSelection(plan, confirmation.selection, latest.scope)) {
                    return new Set<string>();
                }
                // Optional Pin maintenance uses the collector's already bound connection.
                await pruneExpiredPins(confirmation.remote, latest.scope, plan.runId, () => assertActive(active)).catch(
                    () => {}
                );
            }
            assertActive(active);
            const candidates = confirmedCandidateIntersection(plan.candidates, latest.candidates);
            return new Set(candidates.map(({ id }) => id));
        } catch {
            return new Set<string>();
        }
    }

    return {
        async enrol() {
            const settings = { ...services.setting.currentSettings() };
            const active = recording.currentSession();
            if (!hasConfiguredCouchDB(settings) || !active) {
                throw new Error("A configured active CouchDB Replicator is required to enrol this device.");
            }
            assertActive(active);
            return await provider.withManagement(settings, (replicator) => replicator.enrolCouchDBGc(settings));
        },
        async collect(request, context, selection) {
            const settings = { ...services.setting.currentSettings() };
            const active = context.session as LocalRecordingSession;
            const reviewedRemoteId = selection.scope?.remoteId;
            if (
                !hasConfiguredCouchDB(settings) ||
                !recording.isActive(active) ||
                !reviewedRemoteId ||
                getCouchDBReplicatorConfigurationIdentity(settings) !== context.settingsFingerprint ||
                (await localDatabaseId(active.owner)) !== context.localDatabaseId
            ) {
                throw new Error("The configured CouchDB remote changed before collection.");
            }
            assertActive(active);
            return await provider.withCollectionSession(settings, (management, summaries) =>
                summaries.withDeviceSyncSummaryStore(settings, async (remote) => {
                    if (remote.remoteId !== reviewedRemoteId) {
                        throw new Error("The physical CouchDB database changed after the Garbage Collection review.");
                    }
                    return await management.collectCouchDBGcBatch(settings, {
                        ...request,
                        recheckCandidates: (plan) => recheckCandidates(plan, { selection, remote }),
                    });
                })
            );
        },
        async resume(request) {
            const settings = { ...services.setting.currentSettings() };
            if (!hasConfiguredCouchDB(settings)) {
                throw new Error("The configured CouchDB remote changed before recovery.");
            }
            return await provider.withManagement(settings, (replicator) =>
                replicator.resumeCouchDBGcBatch(settings, { ...request, recheckCandidates })
            );
        },
        async cancel(request) {
            const settings = { ...services.setting.currentSettings() };
            if (!hasConfiguredCouchDB(settings)) {
                throw new Error("The configured CouchDB remote changed before cancellation.");
            }
            return await provider.withManagement(settings, (replicator) =>
                replicator.cancelCouchDBGcBatch(settings, request)
            );
        },
        async release() {
            const settings = { ...services.setting.currentSettings() };
            if (!hasConfiguredCouchDB(settings)) {
                throw new Error("The configured CouchDB remote changed before recovery release.");
            }
            return await provider.withManagement(settings, (replicator) =>
                replicator.releaseCouchDBGcRecovery(settings)
            );
        },
    };
}
