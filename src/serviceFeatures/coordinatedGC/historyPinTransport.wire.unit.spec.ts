import { describe, expect, it } from "vitest";
import type { Scope, WorkPart } from "./historyPinTransport.types";
import {
    decodeCatalog,
    decodePinPartAnchors,
    isPendingPinPartForRetirement,
    makeCatalog,
    makePart,
    partId,
    samePayload,
} from "./historyPinTransport.wire";

const scope: Scope = {
    remoteId: "remote-one",
    deviceId: "device-a",
    databaseId: "database-one",
    namespace: "namespace-one",
    catalogId: "_local/catalog-one",
};

const anchors = [{ id: "file.md", rev: "1-leaf" }];

describe("history pin wire decisions", () => {
    it("compares the serialised payload and preserves property-order behaviour", () => {
        expect(samePayload({ kind: "pin", sequence: 1 }, { kind: "pin", sequence: 1 })).toBe(true);
        expect(samePayload({ kind: "pin", sequence: 1 }, { sequence: 1, kind: "pin" })).toBe(false);
    });

    it("accepts only complete pin-part identities for read and retirement", () => {
        const payload = makePart(scope, 4, 1_800_000_000_000, 0, 1, anchors);
        const pending: Extract<WorkPart, { state: "pending" }> = {
            state: "pending",
            sequence: 4,
            part: 0,
            id: "part-id",
            bytes: 100,
        };

        expect(isPendingPinPartForRetirement(payload, scope, pending)).toBe(true);
        expect(
            decodePinPartAnchors(payload, scope, {
                sequence: 4,
                capturedAt: payload.capturedAt,
                part: 0,
                partCount: 1,
            })
        ).toEqual(anchors);

        expect(isPendingPinPartForRetirement({ ...payload, unexpected: true }, scope, pending)).toBe(false);
        expect(
            decodePinPartAnchors(payload, scope, {
                sequence: 4,
                capturedAt: payload.capturedAt,
                part: 0,
                partCount: 2,
            })
        ).toBeUndefined();
    });

    it("decodes a catalog with deterministic part IDs and rejects extra wire fields", async () => {
        const id = await partId(scope, 4, 0);
        const payload = makeCatalog(scope, [{
            sequence: 4,
            capturedAt: 1_800_000_000_000,
            anchorCount: 1,
            payloadBytes: 100,
            parts: [{ part: 0, id, rev: "opaque-revision", bytes: 100 }],
        }], []);

        await expect(decodeCatalog(payload, "opaque-catalog-revision", scope)).resolves.toEqual({
            payload,
            rev: "opaque-catalog-revision",
        });
        await expect(
            decodeCatalog({ ...payload, unexpected: true }, "opaque-catalog-revision", scope)
        ).resolves.toBeUndefined();
    });
});
