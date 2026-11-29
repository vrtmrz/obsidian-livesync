import { afterEach, describe, expect, it, vi } from "vitest";
import type { FilePath } from "@vrtmrz/livesync-commonlib/compat/common/types";
import {
    StorageEventManagerBase,
    type StorageEventManagerBaseDependencies,
} from "@vrtmrz/livesync-commonlib/compat/managers/StorageEventManager";
import { StorageEventManagerObsidian } from "./StorageEventManagerObsidian";
import { ObsidianStorageEventManagerAdapter } from "./ObsidianStorageEventManagerAdapter";
vi.mock("@/deps", () => ({ TFile: class {}, TFolder: class {} }));

afterEach(() => vi.restoreAllMocks());
describe("Obsidian storage event watch", () => {
    it("does not forward external file events to storage handlers", async () => {
        const listeners = new Map<string, (file: unknown, ...args: unknown[]) => void>();
        const handlers = {
            onCreate: vi.fn(),
            onChange: vi.fn(),
            onDelete: vi.fn(),
            onRename: vi.fn(),
            onRaw: vi.fn(),
            onEditorChange: vi.fn(),
        };
        const plugin = {
            app: {
                vault: {
                    on: (event: string, callback: (file: unknown, ...args: unknown[]) => void) => {
                        listeners.set(event, callback);
                        return {};
                    },
                },
                workspace: {
                    on: (event: string, callback: (file: unknown, ...args: unknown[]) => void) => {
                        listeners.set(event, callback);
                        return {};
                    },
                },
            },
            registerEvent: vi.fn(),
        };
        const adapter = new ObsidianStorageEventManagerAdapter(plugin as any, {} as any, {} as any);
        await adapter.watch.beginWatch(handlers as any);

        listeners.get("modify")?.({ path: "file:/outside/vault/note.md" });
        listeners.get("modify")?.({ path: "inside/note.md" });
        listeners.get("editor-change")?.(
            {},
            { path: "file:/outside/vault/note.md", file: { path: "file:/outside/vault/note.md" } }
        );

        expect(handlers.onChange).toHaveBeenCalledTimes(1);
        expect(handlers.onChange).toHaveBeenCalledWith({ path: "inside/note.md" });
        expect(handlers.onEditorChange).not.toHaveBeenCalled();
    });
});

describe("Obsidian internal file event admission", () => {
    it("wires isTargetInternalFile to vaultService.isTargetFile with internalFileEvent: true", async () => {
        const isTargetFile = vi.fn(async () => true);
        const dependencies = {
            vaultService: { isTargetFile },
            fileProcessing: {},
            setting: { currentSettings: () => ({}) },
            storageAccess: {},
            appLifecycle: {},
            context: {},
        } as unknown as StorageEventManagerBaseDependencies;
        const manager = new StorageEventManagerObsidian({} as any, {} as any, dependencies);
        const internalChecker = (manager as any).admission.isTargetInternal as (path: FilePath) => Promise<boolean>;

        await expect(internalChecker(".obsidian/snippets/a.css" as FilePath)).resolves.toBe(true);
        expect(isTargetFile).toHaveBeenCalledWith(".obsidian/snippets/a.css", { internalFileEvent: true });
    });

    it("admits config-directory files accepted by isTargetFileInExtra and rejects siblings and folders", async () => {
        const appendQueue = vi.fn();
        const isTargetFileInExtra = vi.fn(async (path: string) => path === ".obsidian/snippets/a.css");
        const receiver = {
            settings: {
                syncInternalFiles: false,
                usePluginSync: true,
                watchInternalFileChanges: true,
                handleFilenameCaseSensitive: true,
            },
            core: { services: { API: { getSystemConfigDir: () => ".obsidian" } } },
            vaultService: { isTargetFileInExtra, isStorageInsensitive: () => false },
            adapter: { converter: { toInternalFileInfo: (path: FilePath) => ({ path, isInternal: true }) } },
            appendQueue,
        };
        const watchRaw = (StorageEventManagerObsidian.prototype as any)._watchVaultRawEvents;

        await watchRaw.call(receiver, ".obsidian-other/snippets/a.css" as FilePath);
        await watchRaw.call(receiver, ".obsidian/snippets/" as FilePath);
        await watchRaw.call(receiver, ".obsidian/snippets/ignored.css" as FilePath);
        await watchRaw.call(receiver, ".obsidian/snippets/a.css" as FilePath);

        expect(isTargetFileInExtra).toHaveBeenCalledTimes(2);
        expect(appendQueue).toHaveBeenCalledTimes(1);
        expect(appendQueue).toHaveBeenCalledWith(
            [
                {
                    type: "INTERNAL",
                    file: { path: ".obsidian/snippets/a.css", isInternal: true },
                    skipBatchWait: true,
                },
            ],
            null
        );
    });
});

describe("Obsidian file-processing failure boundary", () => {
    it("requests an owned database check without awaiting recovery which may drain this file event", async () => {
        const cause = new Error("file processing failed");
        const selected = {};
        const onLocalDatabaseError = vi.fn(() => new Promise<boolean>(() => {}));
        vi.spyOn(StorageEventManagerBase.prototype as any, "handleFileEvent").mockRejectedValue(cause);
        const receiver = { core: { services: { database: { localDatabaseDirect: selected, onLocalDatabaseError } } } };
        const handle = (StorageEventManagerObsidian.prototype as any).handleFileEvent;
        await expect(handle.call(receiver, {})).rejects.toBe(cause);
        expect(onLocalDatabaseError).toHaveBeenCalledWith(selected, cause);
    });
});
