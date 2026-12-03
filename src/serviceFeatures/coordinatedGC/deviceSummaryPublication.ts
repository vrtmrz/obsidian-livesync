import { cancelableDelay } from "octagonal-wheels/promises";
import type { DeviceSummaryExchange } from "./deviceSyncSummaries";
import {
    isContinuousCouchDB,
    LIVE_SUMMARY_INTERVAL_MS,
    type LocalDeviceRecording,
    type LocalRecordingServices,
    type LocalRecordingSession,
} from "./localDeviceRecording";

export function createDeviceSummaryPublication(
    { replication, replicator }: Pick<LocalRecordingServices, "replication" | "replicator">,
    recording: Pick<LocalDeviceRecording, "currentSession" | "isActive" | "assertActive" | "openVerifiedPrefix">,
    summaries: Pick<DeviceSummaryExchange, "exchange">,
    log: (message: string) => void
) {
    const statistics = replicator.replicationStatics;
    let pending: LocalRecordingSession | undefined;
    let running = false;
    let liveTimer: ReturnType<typeof cancelableDelay> | undefined;
    let unobserve: (() => void) | undefined;

    async function run() {
        if (running || !pending) {
            return;
        }
        const active = pending;
        pending = undefined;
        running = true;
        try {
            await summaries.exchange(
                () => recording.assertActive(active),
                () => recording.openVerifiedPrefix(active)
            );
        } catch {
            if (recording.isActive(active)) {
                log("Device Sync Summaries could not be refreshed.");
            }
        } finally {
            running = false;
            void run();
        }
    }

    function cancelLiveTimer() {
        liveTimer?.cancel();
        liveTimer = undefined;
    }

    function request(active = recording.currentSession()) {
        if (!active || !recording.isActive(active)) {
            return;
        }
        cancelLiveTimer();
        pending = active;
        void run();
    }

    return {
        installHooks() {
            replication.onCheckReplicationReady.addHandler(() => {
                // An exchange uses the last verified prefix independently of the next local page and transfer.
                request();
                return Promise.resolve(true);
            });
        },
        start(active: LocalRecordingSession) {
            let wasContinuous = false;
            const onStatus = () => {
                const continuous = isContinuousCouchDB(statistics.value);
                if (continuous && !wasContinuous) {
                    request(active);
                } else if (!continuous && wasContinuous) {
                    cancelLiveTimer();
                }
                wasContinuous = continuous;
            };
            statistics.onChanged(onStatus);
            unobserve = () => statistics.offChanged(onStatus);
            onStatus();
        },
        onLocalChange() {
            const active = recording.currentSession();
            if (!active || liveTimer || !isContinuousCouchDB(statistics.value)) {
                return;
            }
            const scheduled = cancelableDelay(LIVE_SUMMARY_INTERVAL_MS);
            liveTimer = scheduled;
            void scheduled.promise.then(() => {
                if (liveTimer === scheduled) {
                    liveTimer = undefined;
                    request(active);
                }
            });
        },
        onPinSettingsChanged() {
            if (isContinuousCouchDB(statistics.value)) {
                request();
            }
        },
        request,
        retire() {
            pending = undefined;
            cancelLiveTimer();
            unobserve?.();
            unobserve = undefined;
        },
    };
}
