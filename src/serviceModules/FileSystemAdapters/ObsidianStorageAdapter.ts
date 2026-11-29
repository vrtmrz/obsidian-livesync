import type { UXDataWriteOptions } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { IStorageAdapter } from "@vrtmrz/livesync-commonlib/compat/serviceModules/adapters";
import { toArrayBuffer } from "@vrtmrz/livesync-commonlib/compat/serviceModules/FileAccessBase";
import type { Stat, App } from "obsidian";
import { toIntegerTimestamps } from "./sanitizeWriteOptions";
import { assertNoExternalFilePath, createPathAliasGuard, type PathAliasGuard } from "./pathAliasGuard";

/**
 * Storage adapter implementation for Obsidian
 */

export class ObsidianStorageAdapter implements IStorageAdapter<Stat> {
    constructor(
        private app: App,
        private readonly aliasGuard: PathAliasGuard = createPathAliasGuard(app)
    ) {}

    async exists(path: string): Promise<boolean> {
        assertNoExternalFilePath(path);
        return await this.app.vault.adapter.exists(path);
    }

    async trystat(path: string): Promise<Stat | null> {
        assertNoExternalFilePath(path);
        if (!(await this.app.vault.adapter.exists(path))) return null;
        return await this.app.vault.adapter.stat(path);
    }

    async stat(path: string): Promise<Stat | null> {
        assertNoExternalFilePath(path);
        return await this.app.vault.adapter.stat(path);
    }

    async mkdir(path: string): Promise<void> {
        assertNoExternalFilePath(path);
        await this.aliasGuard.assertNoAlias(path);
        await this.app.vault.adapter.mkdir(path);
    }

    async remove(path: string): Promise<void> {
        assertNoExternalFilePath(path);
        await this.aliasGuard.assertNoAlias(path);
        await this.app.vault.adapter.remove(path);
    }

    async read(path: string): Promise<string> {
        assertNoExternalFilePath(path);
        return await this.app.vault.adapter.read(path);
    }

    async readBinary(path: string): Promise<ArrayBuffer> {
        assertNoExternalFilePath(path);
        return await this.app.vault.adapter.readBinary(path);
    }

    async write(path: string, data: string, options?: UXDataWriteOptions): Promise<void> {
        assertNoExternalFilePath(path);
        await this.aliasGuard.assertNoAlias(path);
        return await this.app.vault.adapter.write(path, data, toIntegerTimestamps(options));
    }

    async writeBinary(path: string, data: ArrayBuffer, options?: UXDataWriteOptions): Promise<void> {
        assertNoExternalFilePath(path);
        await this.aliasGuard.assertNoAlias(path);
        return await this.app.vault.adapter.writeBinary(path, toArrayBuffer(data), toIntegerTimestamps(options));
    }

    async append(path: string, data: string, options?: UXDataWriteOptions): Promise<void> {
        assertNoExternalFilePath(path);
        await this.aliasGuard.assertNoAlias(path);
        return await this.app.vault.adapter.append(path, data, toIntegerTimestamps(options));
    }

    list(basePath: string): Promise<{ files: string[]; folders: string[] }> {
        assertNoExternalFilePath(basePath);
        return Promise.resolve(this.app.vault.adapter.list(basePath));
    }
}
