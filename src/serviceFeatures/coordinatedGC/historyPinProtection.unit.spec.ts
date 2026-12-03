import { describe, expect, it, vi } from "vitest";
import type { ChunkCandidateResult, DiagnosticDatabaseSource } from "@vrtmrz/livesync-commonlib/diagnostics";
import type { HistoryPin, HistoryPinAnchor } from "./historyPins";
import { protectHistoryPinChunks } from "./historyPinProtection";

function pin(...anchors: HistoryPinAnchor[]): HistoryPin {
    return { sequence: 1, capturedAt: 1, anchors };
}

const baseline: ChunkCandidateResult = {
    status: "complete",
    protected: ["h:current"],
    candidates: ["h:draft", "h:orphan"],
    held: [],
    coverage: {
        enumerationComplete: true,
        documentsInspected: 1,
        documentsRetainingAllAvailableHistory: 0,
        changedDuringRun: false,
    },
    issues: [],
};
const atDraft = { id: "note.md", rev: "2-draft" };

describe("history Pins in a Chunk collection plan", () => {
    it("keeps a Periodic draft solely from its owner's Pin when neither the remote nor the collector can read its Metadata", async () => {
        const source = {
            getRevisions: vi.fn(async () => [{ ...atDraft, error: new Error("missing") }]),
        } as unknown as DiagnosticDatabaseSource;
        const readLocal = vi.fn(async () => undefined);
        expect(await protectHistoryPinChunks(baseline, [pin(atDraft)], source, readLocal)).toBe(baseline);
        vi.mocked(source.getRevisions!).mockClear();
        const result = await protectHistoryPinChunks(
            baseline,
            [pin(atDraft), pin({ ...atDraft, chunkIds: ["h:draft"] })],
            source,
            readLocal
        );
        expect(source.getRevisions).not.toHaveBeenCalled();
        expect(result).toEqual({ ...baseline, protected: ["h:current", "h:draft"], candidates: ["h:orphan"] });
    });

    it("uses a readable exact revision once across Pins and rejects a different revision of the same file", async () => {
        const other = { id: "other.md", rev: "3-other" };
        const getRevisions = vi.fn(async () => [
            { ...atDraft, document: { _id: atDraft.id, _rev: atDraft.rev, type: "plain", children: ["h:draft"] } },
            { ...other, document: { _id: other.id, _rev: "2-wrong", type: "plain", children: ["h:orphan"] } },
        ]);
        const source = { getRevisions } as unknown as DiagnosticDatabaseSource;
        const result = await protectHistoryPinChunks(baseline, [pin(atDraft, other), pin(atDraft)], source);
        expect(getRevisions).toHaveBeenCalledExactlyOnceWith([atDraft, other]);
        expect(result.candidates).toEqual(["h:orphan"]);
    });

    it("can add protection to a provisional plan without making its participant coverage complete", async () => {
        const result: ChunkCandidateResult = {
            ...baseline,
            status: "partial",
            candidates: [],
            held: baseline.candidates,
            issues: [{ reason: "participant-coverage", scope: "all" }],
        };
        const source = { get: vi.fn().mockRejectedValue(new Error("missing")) } as unknown as DiagnosticDatabaseSource;
        const updated = await protectHistoryPinChunks(result, [pin(atDraft)], source, async () => ["h:draft"]);
        expect(updated).toEqual({ ...result, protected: ["h:current", "h:draft"], held: ["h:orphan"] });
    });
});
