import { expect, it, vi } from "vitest";
import type { AnyEntry, DocumentID, FilePath } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { storeHistoricalDeletion, type DeletionDatabase } from "./documentHistoryDeletion";

const id = "note.md" as DocumentID;
const path = "note.md" as FilePath;

it.each([
    { type: "plain", children: ["h:body"], deleted: true, accepted: true },
    { type: "newnote", children: [], deleted: true, accepted: true },
    { type: "notes", data: "SGVsbG8=", deleted: true, accepted: false },
    { data: "", deleted: true, accepted: false },
    { type: "plain", children: [], deleted: false, accepted: false },
])("replays only current-format deletions: %j", async ({ accepted, ...fields }) => {
    const source = { _id: id, _rev: "2-source", path, ctime: 10, ...fields } as AnyEntry;
    const getRaw = vi.fn<DeletionDatabase["getRaw"]>().mockResolvedValue(source);
    const putRaw = vi.fn<DeletionDatabase["putRaw"]>().mockResolvedValue({ ok: true, id, rev: "5-successor" });
    await storeHistoricalDeletion({ getRaw, putRaw }, id, "2-source", "4-winner", path, 20);
    expect(getRaw).toHaveBeenCalledWith(id, { rev: "2-source" });
    if (accepted)
        expect(putRaw).toHaveBeenCalledWith(expect.objectContaining({ ...fields, _rev: "4-winner", path, ctime: 20 }));
    else expect(putRaw).not.toHaveBeenCalled();
});
