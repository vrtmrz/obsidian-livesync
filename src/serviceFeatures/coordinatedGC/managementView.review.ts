import { hasConfiguredCouchDB, isCurrentGCProvider } from "./providerSession.predicates";
import { getCouchDBReplicatorConfigurationIdentity } from "@/common/core/replication/configurationIdentity";
import { localDatabaseId } from "./localDeviceRecording";
import { inspectGCSelection, type GCInspectionContext } from "./managementReview.inspection";
import type { CoordinatedGcManagementDependencies } from "./managementView";
import { blockedGcReview } from "./managementReview";
import type { GCProviderSession } from "./providerSession";

/** Inspect the active session without claiming the control revision. */
export function createGCReviewOperations(
    inspection: GCInspectionContext,
    provider: GCProviderSession
): Pick<CoordinatedGcManagementDependencies, "readStatus" | "inspect" | "currentContext"> {
    const { services, recording, summaries } = inspection;
    const { assertActive } = recording;
    return {
        async readStatus() {
            const settings = services.setting.currentSettings();
            const active = recording.currentSession();
            if (!hasConfiguredCouchDB(settings) || !active || !recording.isActive(active)) {
                return { kind: "unavailable" };
            }
            const status = await summaries.readAgreementStatus(() => assertActive(active));
            if (!status) {
                return { kind: "unavailable" };
            }
            return { kind: "available", ...status };
        },
        async inspect() {
            const settings = services.setting.currentSettings();
            const active = recording.currentSession();
            if (!hasConfiguredCouchDB(settings)) {
                const localId = active
                    ? await localDatabaseId(active.owner).catch((): undefined => undefined)
                    : undefined;
                return {
                    review: blockedGcReview("unconfigured", localId),
                    context: {
                        localDatabaseId: localId ?? "",
                        session: active ?? {},
                        settingsFingerprint: getCouchDBReplicatorConfigurationIdentity(settings),
                    },
                };
            }
            if (!active || !recording.isActive(active)) {
                return {
                    review: blockedGcReview("source-unavailable"),
                    context: {
                        localDatabaseId: "",
                        session: {},
                        settingsFingerprint: getCouchDBReplicatorConfigurationIdentity(settings),
                    },
                };
            }

            const settingsFingerprint = getCouchDBReplicatorConfigurationIdentity(settings);
            try {
                assertActive(active);
                const databaseId = await localDatabaseId(active.owner);
                await provider.withManagement(settings, () => Promise.resolve(true));
                const review = await inspectGCSelection(inspection, active, settingsFingerprint);
                return {
                    review,
                    context: {
                        localDatabaseId: databaseId,
                        session: active,
                        settingsFingerprint,
                    },
                };
            } catch {
                const localId = await localDatabaseId(active.owner).catch((): undefined => undefined);
                return {
                    review: blockedGcReview("source-unavailable", localId),
                    context: {
                        localDatabaseId: localId ?? "",
                        session: active,
                        settingsFingerprint,
                    },
                };
            }
        },
        async currentContext(expected) {
            const active = recording.currentSession();
            const settings = services.setting.currentSettings();
            if (
                !active ||
                !hasConfiguredCouchDB(settings) ||
                !recording.isActive(active) ||
                getCouchDBReplicatorConfigurationIdentity(settings) !== expected.settingsFingerprint
            ) {
                return;
            }
            const settingsFingerprint = getCouchDBReplicatorConfigurationIdentity(settings);
            try {
                assertActive(active);
                const databaseId = await localDatabaseId(active.owner);
                const admitted = await services.replicator.runWithActiveReplicatorContext((context) => {
                    const replicator = context.replicator;
                    if (!isCurrentGCProvider(context, settings) || !replicator.couchDBGC?.management) {
                        return;
                    }
                    return { localDatabaseId: databaseId, session: active, settingsFingerprint };
                });
                return admitted;
            } catch {
                return;
            }
        },
    };
}
