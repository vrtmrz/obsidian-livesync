import { describe, expect, it, vi } from "vitest";
import type {
    DocumentID,
    FilePath,
    FilePathWithPrefix,
    LoadedEntry,
    MetaEntry,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { restoreDocumentHistoryRevision } from "./documentHistoryRestoration";

const path = "history.md" as FilePathWithPrefix;
const currentPath = "History.md" as FilePathWithPrefix;

function createSource() {
    return {
        _id: "f:history" as DocumentID,
        _rev: "2-source",
        path,
        ctime: 10,
        mtime: 20,
        size: 18,
        type: "plain",
        datatype: "plain",
        children: ["h:source"],
        data: ["historical content"],
        eden: {},
    } satisfies LoadedEntry;
}

function createCurrent(): MetaEntry {
    return {
        _id: "f:history" as DocumentID,
        _rev: "4-deleted",
        path: currentPath,
        ctime: 10,
        mtime: 40,
        size: 18,
        type: "plain",
        children: ["h:current"],
        deleted: true,
        eden: {},
    } satisfies MetaEntry;
}

function createCore(source: LoadedEntry | false = createSource(), current: MetaEntry | false = createCurrent()) {
    const fetchEntry = vi.fn(async () => source);
    const fetchEntryMeta = vi.fn(async () => current);
    const writeVaultEdit = vi
        .fn<(path: FilePath, data: string | ArrayBuffer) => Promise<void>>()
        .mockResolvedValue(undefined);
    const path2id = vi.fn(async () => "f:history");
    const core = {
        services: { path: { path2id } },
        serviceModules: {
            databaseFileAccess: { fetchEntry, fetchEntryMeta },
            vaultAccess: { writeVaultEdit },
        },
    } as unknown as Parameters<typeof restoreDocumentHistoryRevision>[0];
    const restore = (validate: (path: FilePath) => boolean = () => true) =>
        restoreDocumentHistoryRevision(core, path, "2-source", validate);
    return { restore, fetchEntry, fetchEntryMeta, writeVaultEdit, path2id };
}

describe("restoreDocumentHistoryRevision", () => {
    it("writes the selected text as a Vault edit and leaves the parent to the ordinary watcher", async () => {
        const { restore, writeVaultEdit, fetchEntry, fetchEntryMeta } = createCore();
        await expect(restore()).resolves.toEqual({ status: "restored", path: currentPath });
        expect(fetchEntry).toHaveBeenCalledWith(path, "2-source", true, true);
        expect(fetchEntryMeta).toHaveBeenCalledWith(path, undefined, true);
        expect(writeVaultEdit).toHaveBeenCalledExactlyOnceWith(currentPath, "historical content");
    });

    it("restores retained empty text from a logical deletion", async () => {
        const { restore, writeVaultEdit } = createCore({ ...createSource(), size: 0, deleted: true, data: [] });
        await expect(restore()).resolves.toEqual({ status: "restored", path: currentPath });
        expect(writeVaultEdit).toHaveBeenCalledExactlyOnceWith(currentPath, "");
    });

    it("preserves the bytes of a binary revision", async () => {
        const { restore, writeVaultEdit } = createCore({
            ...createSource(),
            type: "newnote",
            datatype: "newnote",
            size: 3,
            data: ["AP+B"],
        });
        await restore();
        expect(writeVaultEdit).toHaveBeenCalledExactlyOnceWith(currentPath, new Uint8Array([0, 255, 129]).buffer);
    });

    it("propagates a failed Vault write without claiming a completed restore", async () => {
        const { restore, writeVaultEdit } = createCore();
        writeVaultEdit.mockRejectedValueOnce(new Error("Vault write failed"));
        await expect(restore()).rejects.toThrow("Vault write failed");
        expect(writeVaultEdit).toHaveBeenCalledOnce();
    });

    it("does not restore an empty file from a converted deletion with no retained body", async () => {
        const source = { ...createSource(), size: 0, deleted: true, hasRetainedContent: false as const, data: [] };
        const { restore, fetchEntryMeta, writeVaultEdit } = createCore(source);
        await expect(restore()).resolves.toEqual({ status: "source-unavailable" });
        expect(fetchEntryMeta).not.toHaveBeenCalled();
        expect(writeVaultEdit).not.toHaveBeenCalled();
    });

    it("does not read or mutate the current tree when the historical source is unavailable", async () => {
        const { restore, fetchEntryMeta, writeVaultEdit } = createCore(false);
        await expect(restore()).resolves.toEqual({ status: "source-unavailable" });
        expect(fetchEntryMeta).not.toHaveBeenCalled();
        expect(writeVaultEdit).not.toHaveBeenCalled();
    });

    it("does not write when the current document is unavailable", async () => {
        const { restore, writeVaultEdit } = createCore(createSource(), false);
        await expect(restore()).resolves.toEqual({ status: "current-unavailable" });
        expect(writeVaultEdit).not.toHaveBeenCalled();
    });

    it("rejects internal Metadata", async () => {
        const current = { ...createCurrent(), path: "i:.obsidian/config.json" as FilePathWithPrefix };
        const { restore, writeVaultEdit } = createCore(createSource(), current);
        await expect(restore()).resolves.toEqual({ status: "unsupported-path" });
        expect(writeVaultEdit).not.toHaveBeenCalled();
    });

    it("checks the host path validator before writing to the Vault", async () => {
        const { restore, writeVaultEdit } = createCore();
        await expect(restore(() => false)).resolves.toEqual({ status: "unsupported-path" });
        expect(writeVaultEdit).not.toHaveBeenCalled();
    });

    it("rejects a destination belonging to another document", async () => {
        const { restore, writeVaultEdit, path2id } = createCore();
        path2id.mockResolvedValue("f:other");
        await expect(restore()).resolves.toEqual({ status: "unsupported-path" });
        expect(writeVaultEdit).not.toHaveBeenCalled();
    });
});
