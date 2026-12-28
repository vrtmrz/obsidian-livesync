import type { StatusBarPart } from "./StatusBarRenderer.ts";
import {
    OUTGOING_CONFIRMED_ICON,
    OUTGOING_PENDING_ICON,
    OUTGOING_UNKNOWN_ICON,
    OUTGOING_UNVERIFIED_ICON,
} from "./statusIcons.ts";

const outgoingIcons = {
    unverified: OUTGOING_UNVERIFIED_ICON,
    pending: OUTGOING_PENDING_ICON,
    confirmed: OUTGOING_CONFIRMED_ICON,
    unknown: OUTGOING_UNKNOWN_ICON,
};

export type OutgoingChangesState = keyof typeof outgoingIcons;

export interface OutgoingStatusInput {
    /** Whether the configured synchronisation-mode badge is shown. */
    hasSyncModeBadge: boolean;
    state: OutgoingChangesState | undefined;
    /** Raw local file-processing counts; a lingering zero display does not count. */
    processing: number;
    totalQueued: number;
    batched: number;
}

/** Local file work takes priority without clearing an uncertain upload. */
export function projectOutgoingStatusPart(input: OutgoingStatusInput): StatusBarPart | undefined {
    if (!input.hasSyncModeBadge) return undefined;
    const hasLocalWork = input.processing > 0 || input.totalQueued > 0 || input.batched > 0;
    const state = hasLocalWork ? "pending" : (input.state ?? "unverified");
    return { key: "outgoing", text: outgoingIcons[state] };
}
