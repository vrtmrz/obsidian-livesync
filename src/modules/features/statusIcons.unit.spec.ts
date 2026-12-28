import { describe, expect, it } from "vitest";

import {
    CONFLICT_PRESENT_ICON,
    OUTGOING_CONFIRMED_ICON,
    OUTGOING_PENDING_ICON,
    OUTGOING_UNKNOWN_ICON,
    OUTGOING_UNVERIFIED_ICON,
    QUEUE_CONFLICT_PROCESSING_ICON,
    REPLICATION_STATUS_CLOSED_ICON,
    REPLICATION_STATUS_CONNECTED_ICON,
    REPLICATION_STATUS_ERRORED_ICON,
    REPLICATION_STATUS_JOURNAL_RECEIVE_ICON,
    REPLICATION_STATUS_JOURNAL_SEND_ICON,
    REPLICATION_STATUS_IDLE_ICON,
    REPLICATION_STATUS_PAUSED_ICON,
    REPLICATION_STATUS_STARTED_ICON,
    SYNC_MODE_LIVESYNC_ICON,
    SYNC_MODE_MANUAL_ONLY_ICON,
    SYNC_MODE_ON_EVENTS_ICON,
    SYNC_MODE_PERIODIC_ICON,
} from "./statusIcons.ts";

describe("status icons", () => {
    it("keeps the idle icon distinct from other replication icons", () => {
        const icons = [
            REPLICATION_STATUS_CLOSED_ICON,
            REPLICATION_STATUS_IDLE_ICON,
            REPLICATION_STATUS_STARTED_ICON,
            REPLICATION_STATUS_PAUSED_ICON,
            REPLICATION_STATUS_CONNECTED_ICON,
            REPLICATION_STATUS_JOURNAL_SEND_ICON,
            REPLICATION_STATUS_JOURNAL_RECEIVE_ICON,
            REPLICATION_STATUS_ERRORED_ICON,
        ];
        expect(new Set(icons).size).toBe(icons.length);
        expect(REPLICATION_STATUS_JOURNAL_SEND_ICON).not.toBe(REPLICATION_STATUS_JOURNAL_RECEIVE_ICON);
    });

    it("keeps the configured synchronisation mode icons distinct", () => {
        const icons = [
            SYNC_MODE_LIVESYNC_ICON,
            SYNC_MODE_PERIODIC_ICON,
            SYNC_MODE_ON_EVENTS_ICON,
            SYNC_MODE_MANUAL_ONLY_ICON,
        ];
        expect(new Set(icons).size).toBe(icons.length);
    });

    it("keeps the outgoing-state icons distinct from each other and from the conflict icon", () => {
        const icons = [OUTGOING_UNVERIFIED_ICON, OUTGOING_PENDING_ICON, OUTGOING_CONFIRMED_ICON, OUTGOING_UNKNOWN_ICON];
        expect(new Set(icons).size).toBe(icons.length);
        expect(CONFLICT_PRESENT_ICON).not.toBe(QUEUE_CONFLICT_PROCESSING_ICON);
        for (const icon of icons) expect(CONFLICT_PRESENT_ICON).not.toBe(icon);
    });
});
