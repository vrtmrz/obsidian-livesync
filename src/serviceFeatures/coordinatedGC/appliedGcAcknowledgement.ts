import type { DeviceSummaryExchange } from "./deviceSyncSummaries";
import {
    localDatabaseId,
    type LocalDeviceRecording,
    type LocalRecordingServices,
    type LocalRecordingSession,
} from "./localDeviceRecording";
import { isNonNegativeSafeInteger } from "./validation";

/** Publish the applied position of the local database that completed Catch-up. */
export function registerAppliedGcAcknowledgement(
    replication: LocalRecordingServices["replication"],
    recording: Pick<LocalDeviceRecording, "currentSession" | "isActive" | "assertActive" | "openVerifiedPrefix">,
    summaries: Pick<DeviceSummaryExchange, "acknowledgeAppliedGeneration">,
    requestReport: (active: LocalRecordingSession) => void,
    log: (message: string) => void
) {
    replication.onCouchDBGcApplied?.addHandler(async (position) => {
        const active = recording.currentSession();
        if (!active || !isNonNegativeSafeInteger(position.lastAppliedGC)) {
            return true;
        }
        const scope = { ...position };
        try {
            recording.assertActive(active);
            if ((await localDatabaseId(active.owner)) !== scope.databaseId) {
                return true;
            }
            const acknowledged = await summaries.acknowledgeAppliedGeneration(
                scope,
                () => recording.assertActive(active),
                () => recording.openVerifiedPrefix(active)
            );
            if (acknowledged) {
                requestReport(active);
            }
        } catch {
            if (recording.isActive(active)) {
                log("The applied GC generation could not be published to the remote.");
            }
        }
        return true;
    });
}
