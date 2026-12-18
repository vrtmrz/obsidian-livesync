import { expect, it, vi } from "vitest";
import type { DocumentID, FilePathWithPrefix, LoadedEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { createDocumentHistoryOperations, type HistoryHost } from "./documentHistoryOperations";

vi.mock("@/common/utils", () => ({ isValidPath: () => true }));

const id = "file-id" as DocumentID;
const file = "File.md" as FilePathWithPrefix;

it("notifies for every change of the watched file and unregisters the exact callback on close", () => {
    type Listener = (change: { id: string }) => void;
    const listeners = new Set<Listener>();
    const changes = {
        addCallback: vi.fn((cb: Listener) => {
            listeners.add(cb);
            return () => listeners.delete(cb);
        }),
        removeCallback: vi.fn((cb: Listener) => {
            listeners.delete(cb);
        }),
    };
    const notify = (id: string) => listeners.forEach((cb) => cb({ id }));
    const changed = vi.fn();
    const host = {
        services: { database: { localDatabase: { managers: { changeManager: changes } } } },
        serviceModules: {},
    } as unknown as HistoryHost;
    const stop = createDocumentHistoryOperations(host, file, id).onFileChanged(changed);
    notify("other-id");
    expect(changed).not.toHaveBeenCalled();
    notify(id);
    notify(id);
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
    expect(changes.removeCallback).toHaveBeenCalledWith(changes.addCallback.mock.calls[0][0]);
    notify(id);
    expect(changed).toHaveBeenCalledTimes(2);
});

it("binds reads, revision copies, confirmation and writes to the selected file", async () => {
    const revision = "3-content";
    const doc = {
        _id: id,
        _rev: revision,
        path: file,
        type: "plain",
        datatype: "plain",
        data: ["test"],
    } as LoadedEntry;
    const db = {
        getDBEntry: vi.fn<() => Promise<LoadedEntry | false>>().mockResolvedValue(doc),
        getDBEntryMeta: vi.fn(async () => doc),
        getRaw: vi.fn(async () => doc),
    };
    const askYesNoDialog = vi.fn(async () => "yes");
    const vaultCreate = vi.fn(async () => true);
    const isTargetFile = vi.fn(async () => true);
    const fetchEntryMeta = vi.fn(async () => false);
    const fetchEntry = vi.fn(async () => false);
    const host = {
        services: {
            database: { localDatabase: db },
            UI: { confirm: { askYesNoDialog } },
            vault: { isValidPath: () => true, isTargetFile },
        },
        serviceModules: { databaseFileAccess: { fetchEntry, fetchEntryMeta }, vaultAccess: { vaultCreate } },
    } as unknown as HistoryHost;
    const ops = createDocumentHistoryOperations(host, file, id);
    expect(await ops.branches()).toMatchObject([{ head: revision }]);
    expect(db.getRaw).toHaveBeenCalledWith(id, { conflicts: true, revs_info: true });
    expect(await ops.read(revision)).toBe(doc);
    db.getDBEntry.mockResolvedValue(false);
    expect(await ops.read(revision)).toBe(false);
    expect(db.getDBEntry).toHaveBeenCalledWith(file, { rev: revision }, false, false, true);
    expect(await ops.readMeta(revision)).toBe(doc);
    expect(db.getDBEntryMeta).toHaveBeenCalledWith(file, { rev: revision }, true);
    expect(await ops.saveCopy(doc, async (suggestion) => suggestion)).toBe("File.rev-3-conten.md");
    expect(isTargetFile).toHaveBeenCalledExactlyOnceWith("File.rev-3-conten.md");
    expect(vaultCreate).toHaveBeenCalledOnce();
    await ops.confirm("Apply?");
    expect(askYesNoDialog).toHaveBeenCalledWith("Apply?", { defaultOption: "No" });
    const confirm = vi.fn();
    expect(await ops.applyLeaf({ revision, deleted: false }, confirm)).toEqual({ status: "stale" });
    expect(fetchEntryMeta).toHaveBeenCalledWith(file, revision, true);
    expect(await ops.restoreContent(revision)).toEqual({ status: "source-unavailable" });
    expect(fetchEntry).toHaveBeenCalledWith(file, revision, true, true);
    expect(confirm).not.toHaveBeenCalled();
});
