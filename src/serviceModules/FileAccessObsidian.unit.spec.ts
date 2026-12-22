import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { App, TFile } from "obsidian";
import type { FileAccessBaseDependencies } from "@vrtmrz/livesync-commonlib/compat/serviceModules/FileAccessBase";
import { FileAccessObsidian } from "./FileAccessObsidian";

vi.mock("@/deps", () => ({ normalizePath: (path: string) => path }));
vi.mock("./FileSystemAdapters/ObsidianTypeGuardAdapter", () => ({ ObsidianTypeGuardAdapter: class {} }));
vi.mock("./FileSystemAdapters/ObsidianConversionAdapter", () => ({ ObsidianConversionAdapter: class {} }));

function setup(platform: string, content = "\ufeff字幕") {
    const getPlatform = vi.fn(() => platform);
    const bytes = new TextEncoder().encode(content);
    const file = { path: "test.csv", stat: { size: bytes.length, mtime: 10 } } as TFile;
    const vault = {
        on: vi.fn(() => ({})),
        offref: vi.fn(),
        getFiles: () => [file],
        getAbstractFileByPath: () => file,
        adapter: { read: vi.fn().mockResolvedValue(platform === "ios" ? content.replace(/^\ufeff/, "") : content) },
        readBinary: vi.fn().mockResolvedValue(bytes.buffer),
        modify: vi.fn(),
    };
    const run = (_path: string, operation: () => Promise<unknown>) => operation();
    const dependencies = {
        APIService: { getPlatform, addLog: vi.fn() },
        storageAccessManager: { processReadFile: run, processWriteFile: run },
        pathService: { markChangesAreSame: vi.fn() },
    } as unknown as FileAccessBaseDependencies;
    const access = new FileAccessObsidian({ vault } as unknown as App, dependencies);
    onTestFinished(() => access.dispose());
    return { access, vault, file, bytes, getPlatform };
}

describe("FileAccessObsidian", () => {
    it.each(["\ufeff字幕", "字幕"])("reads iOS text once and preserves the bytes of %j", async (content) => {
        const { access, vault, file, bytes } = setup("ios", content);
        const body = await access.vaultReadBlob(file);
        expect(body.type).toBe("text/plain");
        expect(new Uint8Array(await body.arrayBuffer())).toEqual(bytes);
        expect(vault.readBinary).toHaveBeenCalledExactlyOnceWith(file);
        expect(vault.adapter.read).not.toHaveBeenCalled();
    });

    it.each(["android-app", "desktop"])("uses the adapter text read on %s", async (platform) => {
        const { access, vault, file, bytes } = setup(platform);
        const body = await access.vaultReadBlob(file);
        expect(new Uint8Array(await body.arrayBuffer())).toEqual(bytes);
        expect(vault.adapter.read).toHaveBeenCalledExactlyOnceWith(file.path);
        expect(vault.readBinary).not.toHaveBeenCalled();
    });

    it("selects the text read strategy once when the instance is created", async () => {
        const { access, vault, file, getPlatform } = setup("ios");
        expect(getPlatform).toHaveBeenCalledTimes(1);
        await access.vaultReadBlob(file);
        await access.vaultModify(file, "\ufeff字幕");
        expect(getPlatform).toHaveBeenCalledTimes(1);
        expect(vault.readBinary).toHaveBeenCalledTimes(2);
    });

    it("skips identical iOS writes but honours removal of a BOM", async () => {
        const { access, vault, file } = setup("ios");
        await access.vaultModify(file, "\ufeff字幕");
        expect(vault.modify).not.toHaveBeenCalled();
        await access.vaultModify(file, "字幕");
        expect(vault.modify).toHaveBeenCalledExactlyOnceWith(file, "字幕", undefined);
        expect(vault.readBinary).toHaveBeenCalledTimes(2);
        expect(vault.adapter.read).not.toHaveBeenCalled();
    });
});
