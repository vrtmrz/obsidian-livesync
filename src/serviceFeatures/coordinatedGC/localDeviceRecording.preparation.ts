import type { LocalBranchAnchor, LocalObservationPageSource } from "./deviceObservationIndex";
import type { BackgroundPreparation, ObservationData } from "./localDeviceRecording.types";
import { checkCancellation } from "./localObservations";

type Deadlines = Pick<BackgroundPreparation, "snapshotAt" | "continueAt" | "pin">;

export function takeDuePreparation(deadlines: Deadlines, now: number) {
    const snapshot = (deadlines.snapshotAt ?? Infinity) <= now;
    const continued = (deadlines.continueAt ?? Infinity) <= now;
    const pin = deadlines.pin;
    const pinRequested = pin !== undefined && pin.at <= now;
    const recordAnchors = snapshot || (pinRequested && pin.due);
    if (snapshot) {
        deadlines.snapshotAt = undefined;
    }
    if (continued) {
        deadlines.continueAt = undefined;
    }
    if (pinRequested) {
        deadlines.pin = undefined;
    }
    return { preparePage: recordAnchors || continued, recordAnchors, capturePin: snapshot || pinRequested };
}

/** Share a complete provenance sample between this pass's observation page and Pin capture. */
export function sampleBranchAnchors(read: () => AsyncIterable<LocalBranchAnchor>, check: () => void) {
    let completed: LocalBranchAnchor[] | undefined;
    return async function* sample() {
        check();
        if (completed) {
            yield* completed;
            return;
        }
        const anchors: LocalBranchAnchor[] = [];
        for await (const anchor of read()) {
            anchors.push(anchor);
            yield anchor;
        }
        completed = anchors;
    };
}

export async function advanceObservationPage(
    data: ObservationData,
    source: LocalObservationPageSource,
    anchors: (() => AsyncIterable<LocalBranchAnchor>) | undefined,
    signal: AbortSignal,
    assertActive: () => void
) {
    const { index, through } = data;
    const record = anchors ? () => index.recordCurrentAnchors(source, anchors(), signal) : undefined;
    const result = await index.preparePage(source, through ?? 0, record, signal);
    assertActive();
    data.through = result.through;
    checkCancellation(signal);
    return { advanced: through !== result.through, more: result.more };
}
