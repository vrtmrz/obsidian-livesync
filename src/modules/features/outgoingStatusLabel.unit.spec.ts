import { describe, expect, it } from "vitest";

import { projectOutgoingStatusPart } from "./outgoingStatusLabel.ts";
import {
    OUTGOING_CONFIRMED_ICON,
    OUTGOING_PENDING_ICON,
    OUTGOING_UNKNOWN_ICON,
    OUTGOING_UNVERIFIED_ICON,
} from "./statusIcons.ts";

const idle = { processing: 0, totalQueued: 0, batched: 0 };

describe("projectOutgoingStatusPart", () => {
    it("is absent without the synchronisation-mode badge", () => {
        expect(projectOutgoingStatusPart({ hasSyncModeBadge: false, state: "pending", ...idle })).toBeUndefined();
        expect(
            projectOutgoingStatusPart({
                hasSyncModeBadge: false,
                state: "confirmed",
                processing: 1,
                totalQueued: 0,
                batched: 0,
            })
        ).toBeUndefined();
    });

    it.each([
        ["unknown", OUTGOING_UNKNOWN_ICON],
        ["unverified", OUTGOING_UNVERIFIED_ICON],
        ["pending", OUTGOING_PENDING_ICON],
        ["confirmed", OUTGOING_CONFIRMED_ICON],
        [undefined, OUTGOING_UNVERIFIED_ICON],
    ] as const)("maps the %s state to its icon", (state, icon) => {
        expect(projectOutgoingStatusPart({ hasSyncModeBadge: true, state, ...idle })).toEqual({
            key: "outgoing",
            text: icon,
        });
    });

    it.each([
        { processing: 1, totalQueued: 0, batched: 0 },
        { processing: 0, totalQueued: 1, batched: 0 },
        { processing: 0, totalQueued: 0, batched: 1 },
    ])("shows processing while any local count is positive: %j", (counts) => {
        for (const state of ["confirmed", "unknown", "unverified"] as const) {
            expect(projectOutgoingStatusPart({ hasSyncModeBadge: true, state, ...counts })).toEqual({
                key: "outgoing",
                text: OUTGOING_PENDING_ICON,
            });
        }
    });
});
