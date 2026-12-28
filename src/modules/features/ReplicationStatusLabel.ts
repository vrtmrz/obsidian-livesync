import { reactiveSource, type ReactiveValue } from "octagonal-wheels/dataobject/reactive";
import type { ReplicationStatics } from "@vrtmrz/livesync-commonlib/replication";
import { compatGlobal } from "@vrtmrz/livesync-commonlib/compat/common/coreEnvFunctions";

import type { DisposableReactiveValue } from "./StatusBarDisplay.ts";
import type { StatusBarPart } from "./StatusBarRenderer.ts";
import {
    formatRemoteActivityStatusLabel,
    REMOTE_OPERATION_ACTIVITY_ICON,
    REMOTE_REQUEST_ACTIVITY_ICON,
    type RemoteActivityStatus,
} from "./RemoteActivityStatus.ts";
import {
    RECEIVED_ARROW_ICON,
    REPLICATION_STATUS_CLOSED_ICON,
    REPLICATION_STATUS_CONNECTED_ICON,
    REPLICATION_STATUS_ERRORED_ICON,
    REPLICATION_STATUS_IDLE_ICON,
    REPLICATION_STATUS_JOURNAL_RECEIVE_ICON,
    REPLICATION_STATUS_JOURNAL_SEND_ICON,
    REPLICATION_STATUS_PAUSED_ICON,
    REPLICATION_STATUS_STARTED_ICON,
    REPLICATION_STATUS_UNKNOWN_ICON,
    SENT_ARROW_ICON,
    STATUS_FAST_FORWARD_ICON,
} from "./statusIcons.ts";

export const FAST_FORWARD_COUNT_LINGER_MS = 3_000;

export type FastForwardCheckedChanges = {
    push?: number;
    pull?: number;
};

function readPositiveCheckedChanges(
    source: ReactiveValue<ReplicationStatics>,
    direction: keyof FastForwardCheckedChanges
): number | undefined {
    const count = source.value.couchDB?.[direction]?.checkedChanges;
    return typeof count === "number" && Number.isFinite(count) && count > 0 ? count : undefined;
}

function copyCheckedChanges(counts: FastForwardCheckedChanges): FastForwardCheckedChanges {
    return { ...counts };
}

/**
 * Briefly displays changing CouchDB push- and pull-feed comparison counts.
 *
 * Unrelated replication-stat changes do not extend the linger or redisplay an
 * expired count. A positive initial snapshot is displayed to late subscribers.
 */
export function createFastForwardCheckedChangesDisplay(
    source: ReactiveValue<ReplicationStatics>,
    lingerMs = FAST_FORWARD_COUNT_LINGER_MS
): DisposableReactiveValue<FastForwardCheckedChanges> {
    const displayed = reactiveSource<FastForwardCheckedChanges>({});
    const linger = Math.max(0, lingerMs);
    const directions: (keyof FastForwardCheckedChanges)[] = ["push", "pull"];
    const lastObserved: FastForwardCheckedChanges = {};
    const clearTimers = new Map<keyof FastForwardCheckedChanges, number>();
    let disposed = false;

    const cancelClear = (direction: keyof FastForwardCheckedChanges) => {
        const timer = clearTimers.get(direction);
        if (timer === undefined) return;
        compatGlobal.clearTimeout(timer);
        clearTimers.delete(direction);
    };
    const scheduleClear = (direction: keyof FastForwardCheckedChanges) => {
        const timer = compatGlobal.setTimeout(() => {
            clearTimers.delete(direction);
            if (disposed) return;
            if (readPositiveCheckedChanges(source, direction) !== lastObserved[direction]) {
                update();
                return;
            }
            const nextDisplayed = copyCheckedChanges(displayed.value);
            delete nextDisplayed[direction];
            displayed.value = nextDisplayed;
        }, linger);
        clearTimers.set(direction, timer);
    };
    const update = () => {
        if (disposed) return;
        const nextDisplayed = copyCheckedChanges(displayed.value);
        let changed = false;
        for (const direction of directions) {
            const nextCount = readPositiveCheckedChanges(source, direction);
            if (nextCount === lastObserved[direction]) continue;
            lastObserved[direction] = nextCount;
            cancelClear(direction);
            if (nextCount === undefined) {
                delete nextDisplayed[direction];
                changed = true;
                continue;
            }
            nextDisplayed[direction] = nextCount;
            scheduleClear(direction);
            changed = true;
        }
        if (changed) displayed.value = nextDisplayed;
    };

    for (const direction of directions) {
        const count = readPositiveCheckedChanges(source, direction);
        if (count === undefined) continue;
        lastObserved[direction] = count;
        displayed.value = { ...displayed.value, [direction]: count };
        scheduleClear(direction);
    }
    source.onChanged(update);

    return {
        get value() {
            return displayed.value;
        },
        onChanged(handler) {
            displayed.onChanged(handler);
        },
        offChanged(handler) {
            displayed.offChanged(handler);
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            for (const direction of directions) cancelClear(direction);
            source.offChanged(update);
        },
    };
}

export type ReplicationStatusProjection = {
    icon: string;
    message: string;
    parts: StatusBarPart[];
};

function numericSequencePosition(lastSeq: string | number | undefined): number | undefined {
    if (typeof lastSeq === "number") {
        return Number.isFinite(lastSeq) && lastSeq >= 0 ? lastSeq : undefined;
    }
    if (typeof lastSeq !== "string") return undefined;
    const numericPrefix = /^(\d+)(?:-|$)/u.exec(lastSeq)?.[1];
    if (numericPrefix === undefined) return undefined;
    const parsed = Number(numericPrefix);
    return Number.isFinite(parsed) ? parsed : undefined;
}

function remainingSequenceLabel(
    key: string,
    maxSeq: number,
    lastSeq: string | number | undefined
): { text: string; part?: StatusBarPart } {
    const currentPosition = numericSequencePosition(lastSeq);
    if (currentPosition === undefined || !Number.isFinite(maxSeq)) return { text: "" };
    const remaining = Math.max(0, maxSeq - currentPosition);
    if (!Number.isFinite(remaining)) return { text: "" };
    return {
        text: " (" + remaining + ")",
        part: { key, text: " (", value: remaining, suffix: ")" },
    };
}

function lastTransferPosition(transferredDocuments: number, lastSyncSeq: number): number | undefined {
    return transferredDocuments > 0 && lastSyncSeq > 0 ? lastSyncSeq : undefined;
}

/** Projects the existing replication labels into reusable numeric status items. */
export function projectReplicationStatusLabel(
    stats: ReplicationStatics,
    networkStatus: RemoteActivityStatus,
    fastForwardCounts?: FastForwardCheckedChanges
): ReplicationStatusProjection {
    const { sent, arrived, maxPullSeq, maxPushSeq, lastSyncPullSeq, lastSyncPushSeq } = stats;
    const networkActivity = formatRemoteActivityStatusLabel(networkStatus);
    let icon: string;
    switch (stats.syncStatus) {
        case "CLOSED":
            icon = REPLICATION_STATUS_CLOSED_ICON;
            break;
        case "COMPLETED":
        case "NOT_CONNECTED":
            icon = REPLICATION_STATUS_IDLE_ICON;
            break;
        case "STARTED":
            icon = REPLICATION_STATUS_STARTED_ICON;
            break;
        case "PAUSED":
            icon = REPLICATION_STATUS_PAUSED_ICON;
            break;
        case "CONNECTED":
        case "JOURNAL_SEND":
        case "JOURNAL_RECEIVE":
            icon =
                stats.syncStatus === "JOURNAL_SEND"
                    ? REPLICATION_STATUS_JOURNAL_SEND_ICON
                    : stats.syncStatus === "JOURNAL_RECEIVE"
                      ? REPLICATION_STATUS_JOURNAL_RECEIVE_ICON
                      : REPLICATION_STATUS_CONNECTED_ICON;
            break;
        case "ERRORED":
            icon = REPLICATION_STATUS_ERRORED_ICON;
            break;
        default:
            icon = REPLICATION_STATUS_UNKNOWN_ICON;
    }

    const couchDB = stats.couchDB;
    // Commonlib can publish new maxima while the previous one-shot checkpoint is still idle.
    // Within an attempt, only its directional checkpoints identify a current CouchDB position.
    const checkpoints = stats.syncStatus === "STARTED" && couchDB?.phase === "idle" ? undefined : couchDB;
    const pushRemaining = remainingSequenceLabel(
        "push-remaining",
        maxPushSeq,
        couchDB ? checkpoints?.push?.lastSeq : lastTransferPosition(sent, lastSyncPushSeq)
    );
    const pullRemaining = remainingSequenceLabel(
        "pull-remaining",
        maxPullSeq,
        couchDB ? checkpoints?.pull?.lastSeq : lastTransferPosition(arrived, lastSyncPullSeq)
    );
    const isFastForwardChecking =
        stats.syncStatus !== "ERRORED" &&
        couchDB !== undefined &&
        couchDB.phase !== "idle" &&
        (couchDB.pull?.checking === true || couchDB.push?.checking === true);
    if (isFastForwardChecking) icon = STATUS_FAST_FORWARD_ICON;

    const visibleFastForwardCounts: FastForwardCheckedChanges = {};
    if (couchDB !== undefined) {
        for (const direction of ["push", "pull"] as const) {
            const count = fastForwardCounts?.[direction];
            if (typeof count === "number" && Number.isFinite(count) && count > 0) {
                visibleFastForwardCounts[direction] = count;
            }
        }
    }
    const fastForwardLabels = (["push", "pull"] as const)
        .filter((direction) => visibleFastForwardCounts[direction] !== undefined)
        .map(
            (direction) =>
                ` (${STATUS_FAST_FORWARD_ICON}${direction === "push" ? SENT_ARROW_ICON : RECEIVED_ARROW_ICON} ${visibleFastForwardCounts[direction]})`
        );
    const fastForwardLabel = fastForwardLabels.join("");

    const parts: StatusBarPart[] = [];
    if (networkStatus.trackedRequestCount > 0) {
        parts.push({
            key: "network",
            text:
                (networkStatus.remoteOperationCount > 0 ? `${REMOTE_OPERATION_ACTIVITY_ICON} ` : "") +
                REMOTE_REQUEST_ACTIVITY_ICON,
            value: networkStatus.trackedRequestCount,
            suffix: " ",
        });
    } else if (networkActivity !== "") {
        parts.push({ key: "network", text: networkActivity });
    }
    parts.push({ key: "sync", text: icon });
    for (const direction of ["push", "pull"] as const) {
        const count = visibleFastForwardCounts[direction];
        if (count === undefined) continue;
        parts.push({
            key: `ff-${direction}`,
            text: ` (${STATUS_FAST_FORWARD_ICON}${direction === "push" ? SENT_ARROW_ICON : RECEIVED_ARROW_ICON} `,
            value: count,
            suffix: ")",
        });
    }
    parts.push({ key: "sent", text: ` ${SENT_ARROW_ICON} `, value: sent });
    if (pushRemaining.part !== undefined) parts.push(pushRemaining.part);
    parts.push({ key: "arrived", text: ` ${RECEIVED_ARROW_ICON} `, value: arrived });
    if (pullRemaining.part !== undefined) parts.push(pullRemaining.part);

    return {
        icon,
        message:
            networkActivity +
            icon +
            fastForwardLabel +
            ` ${SENT_ARROW_ICON} ` +
            sent +
            pushRemaining.text +
            ` ${RECEIVED_ARROW_ICON} ` +
            arrived +
            pullRemaining.text,
        parts,
    };
}
