import { describe, expect, it } from "vitest";
import type { Anchor } from "./historyPinTransport.types";
import { regroupOversizedGroup } from "./historyPinTransport.planning";

describe("history pin byte planning decisions", () => {
    it("splits an oversized multi-anchor group at its midpoint", () => {
        const anchors: Anchor[] = [
            { id: "a.md", rev: "1-a" },
            { id: "b.md", rev: "1-b" },
            { id: "c.md", rev: "1-c" },
        ];
        const groups = [anchors];

        expect(regroupOversizedGroup(anchors, groups, 0, anchors)).toEqual({
            status: "split",
            groups: [[anchors[0], anchors[1]], [anchors[2]]],
        });
        expect(groups).toEqual([anchors]);
    });

    it("drops only optional chunk IDs when one row remains too large", () => {
        const withChunks: Anchor = { id: "a.md", rev: "1-a", chunkIds: ["h:chunk-a"] };
        const withoutChunks: Anchor = { id: "b.md", rev: "1-b" };
        const anchors = [withChunks, withoutChunks];

        expect(regroupOversizedGroup(anchors, [anchors], 0, [withChunks])).toEqual({
            status: "drop-optional-chunk-ids",
            anchors: [{ id: "a.md", rev: "1-a" }, withoutChunks],
            groups: [[{ id: "a.md", rev: "1-a" }, withoutChunks]],
        });
        expect(regroupOversizedGroup(anchors, [anchors], 0, [withoutChunks])).toEqual({ status: "pin-too-large" });
    });
});
