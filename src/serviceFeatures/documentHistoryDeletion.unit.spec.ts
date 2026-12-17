import { expect, it, vi } from "vitest";
import type { AnyEntry, DocumentID, FilePath } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import { storeHistoricalDeletion } from "./documentHistoryDeletion";

const id = "note.md" as DocumentID;
const path = "note.md" as FilePath;

it.each([
    { type: "plain", children: ["h:body"], deleted: true, accepted: true },
    { type: "newnote", children: [], deleted: true, accepted: true },
    { type: "newnote", children: [], hasRetainedContent: false, deleted: true, accepted: true },
    { type: "notes", data: "SGVsbG8=", deleted: true, accepted: false },
    { data: "", deleted: true, accepted: false },
    { type: "plain", children: [], deleted: false, accepted: false },
])("replays only current-format deletions: %j", async ({ accepted, ...fields }) => {
    const source = { _id: id, _rev: "2-source", path, ctime: 10, mtime: 12, ...fields } as AnyEntry;
    const getRaw = vi.fn(async () => source);
    const putRaw = vi.fn<LiveSyncLocalDB["putRaw"]>().mockResolvedValue({ ok: true, id, rev: "5-successor" });
    const before = Date.now();
    await storeHistoricalDeletion(
        { getRaw, putRaw } as unknown as LiveSyncLocalDB,
        id,
        "2-source",
        "4-winner",
        path,
        20
    );
    expect(getRaw).toHaveBeenCalledWith(id, { rev: "2-source" });
    if (accepted) {
        expect(putRaw).toHaveBeenCalledWith(expect.objectContaining({ ...fields, _rev: "4-winner", path, ctime: 20 }));
        const [written] = putRaw.mock.calls[0];
        const mtime = "mtime" in written ? written.mtime : undefined;
        expect(mtime).toBeGreaterThanOrEqual(before);
        expect(mtime).toBeLessThanOrEqual(Date.now());
        expect(written._deleted).toBeUndefined();
    } else expect(putRaw).not.toHaveBeenCalled();
});
