import type { GcGenerationControl } from "@vrtmrz/livesync-commonlib/replication";
import type { createAgreementHistory } from "./agreementPoints.exchange";
import type { DeviceSummaryExchange } from "./deviceSyncSummaries";
import type { CaptureDeviceSummarySession } from "./deviceSyncSummaries.session";
import type { HistoryPinService } from "./historyPinService";
import type { AgreementReportInspectionOptions } from "./inspectAgreementReports";
import { isNonEmptyString } from "./validation";

type AgreementStatus = {
    readonly observerDeviceId: string;
    readonly control: GcGenerationControl | undefined;
};

/** Read the collector's status and verified reference sources for preview. */
export function createDeviceSummaryInspection(
    captureSession: CaptureDeviceSummarySession,
    readPreviousSummaries: DeviceSummaryExchange["readPreviousSummaries"],
    readLocalAgreementHistory: ReturnType<typeof createAgreementHistory>["readRevisionReferencesForInspection"],
    readHistoryPins: HistoryPinService["forInspection"]
) {
    return {
        async readAgreementStatus(checkCurrent: () => void): Promise<AgreementStatus | undefined> {
            const { check, withSession } = captureSession(checkCurrent);
            const status = await withSession(async (remote) => {
                if (!isNonEmptyString(remote.deviceId)) {
                    return;
                }
                if (!remote.readAgreementAuthority) {
                    return;
                }
                const authority = await remote.readAgreementAuthority();
                check();
                return { observerDeviceId: remote.deviceId, control: authority.gc };
            });
            check();
            return status;
        },
        async inspectRemote(
            options: Omit<AgreementReportInspectionOptions, "readPreviousSummaries" | "withSession">,
            databaseId: string,
            checkCurrent: () => void
        ) {
            const { check, withSession } = captureSession(checkCurrent);
            const readPrevious = readPreviousSummaries(databaseId);
            const { inspectAgreementReports } = await import("./inspectAgreementReports");
            return await inspectAgreementReports({
                ...options,
                readPreviousSummaries: readPrevious,
                readHistoryPins: (remote, members) => readHistoryPins(remote, members, check),
                readLocalAgreementHistory: (remote, participants, members) =>
                    readLocalAgreementHistory(databaseId, remote, participants, members, check),
                withSession: async (use) => {
                    const value = await withSession(async (remote) => {
                        const result = await use(remote);
                        check();
                        return { result };
                    });
                    if (!value) throw new Error("The remote is unavailable for Garbage Collection inspection.");
                    return value.result;
                },
            });
        },
    };
}

export type DeviceSummaryInspection = ReturnType<typeof createDeviceSummaryInspection>;
