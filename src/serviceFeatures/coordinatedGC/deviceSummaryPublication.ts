import { cancelableDelay } from "octagonal-wheels/promises";
import {
    isContinuousCouchDB,
    LIVE_SUMMARY_INTERVAL_MS,
    type LocalDeviceRecording,
    type LocalRecordingServices,
    type LocalRecordingSession,
} from "./localDeviceRecording";

export function createDeviceSummaryPublication(
    { replication, replicator }: Pick<LocalRecordingServices, "replication" | "replicator">,
    recording: Pick<LocalDeviceRecording, "currentSession" | "isActive">,
    exchange: (active: LocalRecordingSession) => Promise<void>,
    log: (message: string) => void
) {
    const statistics = replicator.replicationStatics;
    let pending: LocalRecordingSession | undefined;
    let running = false;
    let liveTimer: ReturnType<typeof cancelableDelay> | undefined;

    async function run() {
        if (running || !pending) {
            return;
        }
        const active = pending;
        pending = undefined;
        running = true;
        try {
            await exchange(active);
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
        onLocalChange(this: void) {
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
        onPinSettingsChanged(this: void) {
            if (isContinuousCouchDB(statistics.value)) {
                request();
            }
        },
        cancelLiveTimer,
        request,
        retire() {
            pending = undefined;
            cancelLiveTimer();
        },
    };
}
