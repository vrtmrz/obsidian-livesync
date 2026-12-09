import { onAbort } from "@vrtmrz/livesync-commonlib/replication";
import type {
    CoordinatedGCStatus,
    createCoordinatedGCMaintenance,
} from "@/serviceFeatures/coordinatedGCMaintenance.ts";

type Maintenance = ReturnType<typeof createCoordinatedGCMaintenance>;
/** Maintenance operations available to the dialogue and the signal that owns its lifetime. */
export type CoordinatedGCDialogOptions = Pick<
    Maintenance,
    "checkStatus" | "enrol" | "rejoin" | "collect" | "resume" | "catchUp"
> & {
    initialNotice?: string;
    closeSignal: AbortSignal;
};

const FIRST_ENROLMENT_GUIDANCE =
    "Enrolling the first device sets up Coordinated GC on this CouchDB remote. All participating devices must turn off 'Fetch chunks on demand' and 'Incubate Chunks in Document'.";
/** The leading operation available for the displayed Coordinated GC state and its button label. */
export type PrimaryAction =
    | { kind: "enrol"; label: "Enable and enrol this device" | "Enrol this device" }
    | { kind: "rejoin"; label: "Rejoin this device" }
    | { kind: "collect"; label: "Collect unused Chunks" }
    | { kind: "catchUp"; label: `Apply generation ${number}` }
    | { kind: "resume"; label: "Resume collection" };

/** Check whether the status already provides a specific remote generation to apply. */
function isBehindRemote(status: CoordinatedGCStatus): boolean {
    if (status.remoteGeneration === undefined) {
        return false;
    }
    return status.lastAppliedGC < status.remoteGeneration;
}

function needsCatchUp(status: CoordinatedGCStatus): boolean {
    return isBehindRemote(status) || status.applyingGeneration !== undefined;
}

/** Check whether the remote is identified and its settings permit maintenance writes. */
function allowsRemoteChange(status: CoordinatedGCStatus): boolean {
    return status.hasRemoteMilestone && status.guidance.length === 0;
}

/**
 * Close the dialogue when the host's database or replication lifecycle changes.
 * @param signal - The dialogue's active target lifetime.
 * @param setResult - The dialogue's result callback.
 * @returns A callback that detaches the lifecycle listener.
 */
export function closeOnLifecycleTransition(signal: AbortSignal, setResult: (result: "close") => void): () => void {
    return onAbort(signal, () => setResult("close"));
}

/**
 * Keep ordinary collection behind Catch-up while allowing the run owner to resume.
 * @param status - The observed membership, lock, and generation.
 * @returns The primary action to offer, if one is safe.
 */
export function primaryAction(status: CoordinatedGCStatus): PrimaryAction | undefined {
    if (!allowsRemoteChange(status)) {
        return undefined;
    }
    if (status.ownedUnfinishedRun) {
        return { kind: "resume", label: "Resume collection" };
    }
    if (status.isSetUp && status.lockState !== "open") {
        return undefined;
    }
    if (!status.isSetUp) {
        if (status.activeRun) {
            return undefined;
        }
        return { kind: "enrol", label: "Enable and enrol this device" };
    }
    if (status.rejoinRequired) {
        return { kind: "rejoin", label: "Rejoin this device" };
    }
    if (!status.enrolled) {
        return { kind: "enrol", label: "Enrol this device" };
    }
    if (status.activeRun) {
        return undefined;
    }
    if (needsCatchUp(status) && status.remoteGeneration !== undefined) {
        return { kind: "catchUp", label: `Apply generation ${status.remoteGeneration}` };
    }
    return { kind: "collect", label: "Collect unused Chunks" };
}

/**
 * Describe the remote generation, membership count, or current collection owner.
 * @param status - The observed Coordinated GC state.
 * @returns A summary for the dialogue.
 */
export function remoteStatus(status: CoordinatedGCStatus): string {
    if (!status.isSetUp) {
        return "Not set up on this CouchDB remote yet";
    }
    if (status.lockState === "open") {
        return `Generation ${status.remoteGeneration} (Open) · Enrolled devices: ${status.memberCount}`;
    }
    const state = `Generation ${status.remoteGeneration} (${status.lockState})`;
    if (status.ownedUnfinishedRun) {
        return `${state} · Owned by this device (unfinished collection)`;
    }
    return `${state} · In progress on another device`;
}

/**
 * Explain the conditions that affect the displayed maintenance actions.
 * @param status - The observed Coordinated GC state.
 * @returns The guidance to display alongside the available actions.
 */
export function statusGuidance(status: CoordinatedGCStatus): string[] {
    const guidance = [...status.guidance];
    if (!status.isSetUp) {
        guidance.unshift(FIRST_ENROLMENT_GUIDANCE);
    }
    if (status.ownedUnfinishedRun) {
        guidance.push(
            "This device owns an unfinished collection. Please resume it on this remote before resetting or switching databases."
        );
    } else if (status.activeRun && status.lockState === "open") {
        guidance.push(
            "This local database still holds a stale collection marker while the remote is open. Please synchronise with CouchDB to clear it before resetting or switching databases."
        );
    }
    if (needsCatchUp(status) && status.remoteGeneration !== undefined) {
        guidance.push(
            `Please apply generation ${status.remoteGeneration} to protect unsent edits and apply remote deletions before resuming synchronisation.`
        );
    }
    if (!status.hasRemoteMilestone) {
        guidance.push("Please synchronise with the configured CouchDB remote before using Coordinated GC.");
    }
    return guidance;
}
