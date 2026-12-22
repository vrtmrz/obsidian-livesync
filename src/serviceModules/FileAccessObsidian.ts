import type { App, TFile } from "@/deps";
import type { FilePath } from "@vrtmrz/livesync-commonlib/compat/common/types";
import {
    FileAccessBase,
    type FileAccessBaseDependencies,
} from "@vrtmrz/livesync-commonlib/compat/serviceModules/FileAccessBase";
import { ObsidianFileSystemAdapter } from "./FileSystemAdapters/ObsidianFileSystemAdapter";

/**
 * Obsidian-specific implementation of FileAccessBase
 * Uses ObsidianFileSystemAdapter for platform-specific operations
 */
export class FileAccessObsidian extends FileAccessBase<ObsidianFileSystemAdapter> {
    // On iOS, DataAdapter.read strips the leading UTF-8 BOM. LiveSync preserves it as part of
    // the file content so that rescanning an unchanged file does not create a conflict.
    private readonly shouldReadTextAsBinary: boolean;

    constructor(app: App, dependencies: FileAccessBaseDependencies) {
        const adapter = new ObsidianFileSystemAdapter(app);
        super(adapter, dependencies);
        this.shouldReadTextAsBinary = this.APIService.getPlatform() === "ios";
    }

    protected override async readTextContent(file: TFile): Promise<string | Blob> {
        if (!this.shouldReadTextAsBinary) return super.readTextContent(file);

        const bytes = await this.adapter.vault.readBinary(file);
        return new Blob([bytes], { type: "text/plain" });
    }

    /**
     * Write a user edit through Obsidian so the watcher can save it. The inherited
     * vaultCreate and vaultModify suppress notifications during database reflection.
     */
    async writeVaultEdit(path: FilePath, data: string | ArrayBuffer): Promise<void> {
        const file = await this.getAbstractFileByPath(path);
        const { vault } = this.adapter;
        if (!file) {
            await this.ensureDirectory(path);
            if (typeof data === "string") {
                await vault.create(path, data);
            } else {
                await vault.createBinary(path, data);
            }
            return;
        }
        if (!this.isFile(file) || file.path !== path) throw new Error("Expected a file at the exact Vault path");
        if (typeof data === "string") {
            await vault.modify(file, data);
        } else {
            await vault.modifyBinary(file, data);
        }
    }

    dispose(): void {
        this.adapter.dispose();
    }
}
