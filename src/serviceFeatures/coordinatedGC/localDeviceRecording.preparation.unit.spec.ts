import { describe, expect, it, vi } from "vitest";
import { sampleBranchAnchors, takeDuePreparation } from "./localDeviceRecording.preparation";

describe("background GC preparation", () => {
    it("keeps future deadlines and records anchors only for a snapshot or a due Pin", () => {
        const deadlines = { snapshotAt: 30, continueAt: 20, pin: { at: 10, due: false } };
        expect(takeDuePreparation(deadlines, 10)).toEqual({
            preparePage: false,
            recordAnchors: false,
            capturePin: true,
        });
        expect(takeDuePreparation(deadlines, 20)).toEqual({
            preparePage: true,
            recordAnchors: false,
            capturePin: false,
        });
        expect(takeDuePreparation(deadlines, 30)).toEqual({ preparePage: true, recordAnchors: true, capturePin: true });
        expect(takeDuePreparation(deadlines, 31)).toEqual({
            preparePage: false,
            recordAnchors: false,
            capturePin: false,
        });
        expect(takeDuePreparation({ pin: { at: 40, due: true } }, 40)).toEqual({
            preparePage: true,
            recordAnchors: true,
            capturePin: true,
        });
    });

    it("restarts a partial sample and reuses a complete sample only while the session is active", async () => {
        const heads = [
            { id: "first", rev: "1-a" },
            { id: "second", rev: "2-b" },
        ];
        const read = vi.fn(async function* () {
            yield* heads;
        });
        const check = vi.fn();
        const sample = sampleBranchAnchors(read, check);
        const partial = sample();
        expect((await partial.next()).value).toEqual(heads[0]);
        await partial.return(undefined);
        const collect = async () => {
            const result = [];
            for await (const anchor of sample()) {
                result.push(anchor);
            }
            return result;
        };
        expect(await collect()).toEqual(heads);
        expect(await collect()).toEqual(heads);
        expect(read).toHaveBeenCalledTimes(2);
        check.mockImplementation(() => {
            throw new Error("session ended");
        });
        await expect(collect()).rejects.toThrow("session ended");
    });
});
