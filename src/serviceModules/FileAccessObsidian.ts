import { type App } from "@/deps";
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
    constructor(app: App, dependencies: FileAccessBaseDependencies) {
        const adapter = new ObsidianFileSystemAdapter(app);
        super(adapter, dependencies);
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
