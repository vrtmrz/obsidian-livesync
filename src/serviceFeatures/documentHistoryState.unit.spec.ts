import {
    type DocumentID,
    type FilePath,
    type UXFileInfoStub,
    type UXFolderInfo,
} from "@vrtmrz/livesync-commonlib/compat/common/types";

import { expect, it, vi } from "vitest";
import { applyHistoryLeaf, restoreHistoryDeletion } from "./documentHistoryState";

import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";

vi.mock("@/common/utils", () => ({ isValidPath: () => true }));
const path = "note.md" as FilePath;
const id = "note.md" as DocumentID;
const deleted = { revision: "3-deleted", deleted: true };
const consent = async () => true;
function fixture() {
    const source = {
        _id: id,
        _rev: deleted.revision,
        path,
        type: "plain" as const,
        children: [],
        deleted: true,
        ctime: 1,
        mtime: 1,
        size: 0,
        eden: {},
    };
    const winner = { ...source, _rev: "5-winner", deleted: false };

    const storage = {
        getStub: vi.fn<() => Promise<UXFileInfoStub | UXFolderInfo | null>>(async () => null),
    };
    const databaseFileAccess = {
        fetchEntryMeta: vi.fn(async (_path: unknown, revision?: string) => (revision ? source : winner)),
        readRevisionPath: vi.fn<() => Promise<string | undefined>>(async () => undefined),
    };
    const reflect = vi.fn(async () => true);
    const putRaw = vi.fn<LiveSyncLocalDB["putRaw"]>().mockResolvedValue({ ok: true, id, rev: "6-restored" });
    const db = {
        getRaw: vi.fn(async () => source),
        putRaw,
    };
    const host = {
        services: {
            database: { localDatabase: db },
            path: { path2id: async () => id },
        },
        serviceModules: {
            databaseFileAccess,
            storageAccess: storage,
            fileHandler: { dbToStorageWithSpecificRev: reflect },
        },
    } as unknown as Parameters<typeof restoreHistoryDeletion>[0];
    return { source, winner, host, db, putRaw, databaseFileAccess, reflect, storage };
}

it("delegates an exact leaf to FileHandler and reports a refused or failed reflection", async () => {
    const f = fixture();
    const apply = () => applyHistoryLeaf(f.host, path, deleted, consent);
    expect(await apply()).toEqual({ status: "handled", revision: deleted.revision });
    expect(f.reflect).toHaveBeenCalledWith(path, deleted.revision, true);
    f.reflect.mockResolvedValueOnce(false);
    expect(await apply()).toEqual({ status: "reflection-failed", revision: deleted.revision });
    const cause = new Error("Vault unavailable");
    f.reflect.mockRejectedValueOnce(cause);
    expect(await apply()).toEqual({ status: "reflection-failed", revision: deleted.revision, cause });
});

it("restores a historical deletion under the current winner and reflects the new revision", async () => {
    const f = fixture();
    expect(await restoreHistoryDeletion(f.host, path, deleted.revision, consent)).toMatchObject({
        status: "handled",
        revision: "6-restored",
    });
    expect(f.db.getRaw).toHaveBeenCalledWith(id, { rev: deleted.revision });
    expect(f.putRaw).toHaveBeenCalledWith(
        expect.objectContaining({ _id: id, _rev: f.winner._rev, path, ctime: f.winner.ctime })
    );
    expect(f.reflect).toHaveBeenCalledWith(path, "6-restored", true);
});

it("keeps the Vault untouched when the parent write conflicts", async () => {
    const f = fixture();
    f.putRaw.mockRejectedValue({ status: 409 });
    expect(await restoreHistoryDeletion(f.host, path, deleted.revision, consent)).toEqual({ status: "stale" });
    expect(f.reflect).not.toHaveBeenCalled();
});

it.each(["before", "during"] as const)("refuses a folder present %s deletion confirmation", async (when) => {
    const f = fixture();
    const folder: UXFolderInfo = { name: path, path, isFolder: true, children: [], parent: undefined };
    f.storage.getStub.mockResolvedValue(folder);
    if (when === "during") f.storage.getStub.mockResolvedValueOnce(null);
    const confirm = vi.fn(consent);
    expect(await restoreHistoryDeletion(f.host, path, deleted.revision, confirm)).toEqual({
        status: "folder",
        path,
    });
    expect(confirm).toHaveBeenCalledTimes(when === "before" ? 0 : 1);
    expect(f.putRaw).not.toHaveBeenCalled();
    expect(f.reflect).not.toHaveBeenCalled();
});

it("confirms the exact recorded target and rechecks the Vault spelling after confirmation", async () => {
    const f = fixture();
    const stored = "Note.md" as FilePath;
    f.databaseFileAccess.readRevisionPath.mockResolvedValue(stored);
    const confirm = vi.fn(consent);
    expect(await applyHistoryLeaf(f.host, path, deleted, confirm)).toMatchObject({ status: "handled" });
    expect(confirm).toHaveBeenCalledWith(stored);
    expect(f.reflect).toHaveBeenCalledWith(stored, deleted.revision, true);
    f.reflect.mockClear();
    const result = await applyHistoryLeaf(f.host, path, deleted, async () => {
        f.storage.getStub.mockResolvedValue({ path, name: path, stat: { type: "file", size: 0, ctime: 1, mtime: 1 } });
        return true;
    });
    expect(result).toEqual({ status: "stale" });
    expect(f.reflect).not.toHaveBeenCalled();
});

it("requires the same confirmed path while permitting the winner to advance at that path", async () => {
    const f = fixture();
    const restore = (newPath: FilePath) =>
        restoreHistoryDeletion(f.host, path, deleted.revision, async () => {
            f.databaseFileAccess.fetchEntryMeta.mockResolvedValueOnce({
                ...f.winner,
                path: newPath,
                _rev: "6-same-path",
            });
            return true;
        });
    expect(await restore("Note.md" as FilePath)).toEqual({ status: "stale" });
    expect(f.putRaw).not.toHaveBeenCalled();
    expect(await restore(path)).toMatchObject({ status: "handled" });
    expect(f.putRaw).toHaveBeenCalledWith(
        expect.objectContaining({ _id: id, _rev: "6-same-path", path, ctime: f.winner.ctime })
    );
});

it("identifies the saved successor if FileHandler cannot complete the deletion", async () => {
    const f = fixture();
    f.reflect.mockResolvedValueOnce(false);
    expect(await restoreHistoryDeletion(f.host, path, deleted.revision, consent)).toEqual({
        status: "stored-not-reflected",
        revision: "6-restored",
    });
    expect(f.putRaw).toHaveBeenCalledOnce();
});
