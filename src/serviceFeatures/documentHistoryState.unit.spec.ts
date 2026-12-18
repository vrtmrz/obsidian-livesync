import {
    type DocumentID,
    type FilePath,
    type UXFileInfoStub,
    type UXFolderInfo,
} from "@vrtmrz/livesync-commonlib/compat/common/types";

import { expect, it, vi } from "vitest";
import { applyHistoryLeaf } from "./documentHistoryState";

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

    const storage = {
        getStub: vi.fn<() => Promise<UXFileInfoStub | UXFolderInfo | null>>(async () => null),
    };
    const databaseFileAccess = {
        fetchEntryMeta: vi.fn(async () => source),
        readRevisionPath: vi.fn<() => Promise<string | undefined>>(async () => undefined),
    };
    const reflect = vi.fn(async () => true);
    const host = {
        services: {
            path: { path2id: async () => id },
        },
        serviceModules: {
            databaseFileAccess,
            storageAccess: storage,
            fileHandler: { dbToStorageWithSpecificRev: reflect },
        },
    } as unknown as Parameters<typeof applyHistoryLeaf>[0];
    return { source, host, databaseFileAccess, reflect, storage };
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

it("does not apply a deletion when the user cancels", async () => {
    const f = fixture();
    expect(await applyHistoryLeaf(f.host, path, deleted, async () => false)).toEqual({ status: "cancelled" });
    expect(f.reflect).not.toHaveBeenCalled();
});

it("rechecks the selected deletion after confirmation without following the winner", async () => {
    const f = fixture();
    const result = await applyHistoryLeaf(f.host, path, deleted, async () => {
        f.databaseFileAccess.fetchEntryMeta.mockResolvedValueOnce({ ...f.source, _rev: "5-other" });
        return true;
    });
    expect(f.databaseFileAccess.fetchEntryMeta).toHaveBeenLastCalledWith(path, deleted.revision, true);
    expect(result).toEqual({ status: "stale" });
    expect(f.reflect).not.toHaveBeenCalled();
});

it.each(["before", "during"] as const)("refuses a folder present %s deletion confirmation", async (when) => {
    const f = fixture();
    const folder: UXFolderInfo = { name: path, path, isFolder: true, children: [], parent: undefined };
    f.storage.getStub.mockResolvedValue(folder);
    if (when === "during") f.storage.getStub.mockResolvedValueOnce(null);
    const confirm = vi.fn(consent);
    expect(await applyHistoryLeaf(f.host, path, deleted, confirm)).toEqual({
        status: "folder",
        path,
    });
    expect(confirm).toHaveBeenCalledTimes(when === "before" ? 0 : 1);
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
