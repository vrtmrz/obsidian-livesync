import {
    DEFAULT_SETTINGS,
    type DocumentID,
    type FilePath,
    type UXFileInfoStub,
    type UXFolderInfo,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { FileReflectionProvenanceRecord } from "@vrtmrz/livesync-commonlib/compat/interfaces/FileReflectionProvenance";
import { computeFileContentHash } from "@vrtmrz/livesync-commonlib/hashing";
import { expect, it, vi } from "vitest";
import { applyHistoryLeaf, restoreHistoryContent, restoreHistoryDeletion } from "./documentHistoryState";

import type { DeletionDatabase } from "./documentHistoryDeletion";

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
    const bytes = new Uint8Array([65]).buffer;
    const storage = {
        isExistsIncludeHidden: vi.fn(async () => false),
        readHiddenFileBinary: vi.fn(async () => bytes),
        getStub: vi.fn<() => Promise<UXFileInfoStub | UXFolderInfo | null>>(async () => null),
    };
    const get = vi.fn<(path: FilePath) => Promise<FileReflectionProvenanceRecord | undefined>>(async () => undefined);
    const databaseFileAccess = {
        fetchEntryMeta: vi.fn(async (_path: unknown, revision?: string) => (revision ? source : winner)),
        readRevisionPath: vi.fn<() => Promise<string | undefined>>(async () => undefined),
    };
    const reflect = vi.fn(async () => true);
    const host = {
        services: { path: { path2id: async () => id }, setting: { currentSettings: () => DEFAULT_SETTINGS } },
        serviceModules: {
            databaseFileAccess,
            storageAccess: storage,
            fileHandler: { dbToStorageWithSpecificRev: reflect },
        },
        provenance: { get },
    };
    const putRaw = vi.fn<DeletionDatabase["putRaw"]>().mockResolvedValue({ ok: true, id, rev: "6-restored" });
    const db: DeletionDatabase = {
        getRaw: vi.fn(async () => source),
        putRaw,
    };
    return { source, winner, host, db, putRaw, databaseFileAccess, reflect, bytes, storage, get };
}

it("applies an exact live deletion and verifies file absence and cleared provenance", async () => {
    const f = fixture();
    expect(await applyHistoryLeaf(f.host, path, deleted, consent)).toMatchObject({
        status: "applied",
        revision: deleted.revision,
    });
    expect(f.reflect).toHaveBeenCalledWith(path, deleted.revision, true);
    expect(f.get).toHaveBeenCalledWith(path);
    f.storage.isExistsIncludeHidden.mockResolvedValueOnce(true);
    expect(await applyHistoryLeaf(f.host, path, deleted, consent)).toMatchObject({ status: "unconfirmed" });
    f.get.mockResolvedValueOnce({ revision: "1-old" });
    expect(await applyHistoryLeaf(f.host, path, deleted, consent)).toMatchObject({ status: "unconfirmed" });
});

it("restores a historical deletion under the current winner and reflects the new revision", async () => {
    const f = fixture();
    expect(await restoreHistoryDeletion(f.host, f.db, path, deleted.revision, consent)).toMatchObject({
        status: "applied",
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
    expect(await restoreHistoryDeletion(f.host, f.db, path, deleted.revision, consent)).toEqual({ status: "stale" });
    expect(f.reflect).not.toHaveBeenCalled();
});

it.each(["before", "during"] as const)("refuses a folder present %s deletion confirmation", async (when) => {
    const f = fixture();
    const folder: UXFolderInfo = { name: path, path, isFolder: true, children: [], parent: undefined };
    f.storage.getStub.mockResolvedValue(folder);
    if (when === "during") f.storage.getStub.mockResolvedValueOnce(null);
    const confirm = vi.fn(consent);
    expect(await restoreHistoryDeletion(f.host, f.db, path, deleted.revision, confirm)).toEqual({
        status: "folder",
        path,
    });
    expect(confirm).toHaveBeenCalledTimes(when === "before" ? 0 : 1);
    expect(f.putRaw).not.toHaveBeenCalled();
    expect(f.reflect).not.toHaveBeenCalled();
    expect(f.get).not.toHaveBeenCalled();
});

it("confirms the exact recorded target and rechecks the Vault spelling after confirmation", async () => {
    const f = fixture();
    const stored = "Note.md" as FilePath;
    f.databaseFileAccess.readRevisionPath.mockResolvedValue(stored);
    const confirm = vi.fn(consent);
    expect(await applyHistoryLeaf(f.host, path, deleted, confirm)).toMatchObject({ status: "applied", path: stored });
    expect(confirm).toHaveBeenCalledWith(stored);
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
        restoreHistoryDeletion(f.host, f.db, path, deleted.revision, async () => {
            f.databaseFileAccess.fetchEntryMeta.mockResolvedValueOnce({
                ...f.winner,
                path: newPath,
                _rev: "6-same-path",
            });
            return true;
        });
    expect(await restore("Note.md" as FilePath)).toEqual({ status: "stale" });
    expect(f.putRaw).not.toHaveBeenCalled();
    expect(await restore(path)).toMatchObject({ status: "applied" });
    expect(f.putRaw).toHaveBeenCalledWith(
        expect.objectContaining({ _id: id, _rev: "6-same-path", path, ctime: f.winner.ctime })
    );
});

it("checks the applied content against the recorded revision, hash and byte length", async () => {
    const f = fixture();
    f.source.deleted = false;
    const hash = await computeFileContentHash(new Blob([f.bytes]));
    const record = { revision: deleted.revision, contentHash: hash, contentSize: 1 };
    f.storage.isExistsIncludeHidden.mockResolvedValue(true);
    const apply = () => applyHistoryLeaf(f.host, path, { ...deleted, deleted: false }, consent);
    f.get.mockResolvedValue(record);
    expect(await apply()).toMatchObject({ status: "applied" });
    for (const mismatch of [{ revision: "5-winner" }, { contentHash: "sha256:wrong" }, { contentSize: 0 }]) {
        f.get.mockResolvedValue({ ...record, ...mismatch });
        expect(await apply()).toMatchObject({ status: "unconfirmed" });
    }
});

it("distinguishes verified content restoration from a saved revision with unconfirmed provenance", async () => {
    const f = fixture();
    const revision = "6-restored";
    const access = {
        ...f.databaseFileAccess,
        fetchEntry: vi.fn(async () => ({ ...f.winner, datatype: "plain" as const, data: ["A"] })),
        storeWithLiveBaseRevision: vi.fn(async () => revision),
        getConflictedRevs: vi.fn(async () => []),
    };
    const host = { ...f.host, serviceModules: { ...f.host.serviceModules, databaseFileAccess: access } };
    f.storage.isExistsIncludeHidden.mockResolvedValue(true);
    const restore = () => restoreHistoryContent(host, path, deleted.revision);
    expect(await restore()).toEqual({ status: "unconfirmed", revision });
    const cause = new Error("storage read failed");
    f.storage.readHiddenFileBinary.mockRejectedValueOnce(cause);
    expect(await restore()).toEqual({ status: "unconfirmed", revision, cause });
    f.get.mockResolvedValue({
        revision,
        contentHash: await computeFileContentHash(new Blob([f.bytes])),
        contentSize: 1,
    });
    expect(await restore()).toMatchObject({ status: "restored", revision, path });
});
