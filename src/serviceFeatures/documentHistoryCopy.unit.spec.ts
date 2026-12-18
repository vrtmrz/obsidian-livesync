import { expect, it, vi } from "vitest";
import type { LoadedEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { isValidPath } from "@/common/utils";
import { saveHistoryCopy } from "./documentHistoryCopy";

vi.mock("@/deps.ts", () => ({ Platform: { isIosApp: true } }));

const image = {
    _id: "image-id",
    _rev: "2-abc",
    path: "notes/image.png",
    type: "newnote",
    datatype: "newnote",
    data: ["AP+B"],
} as LoadedEntry;

function writer() {
    const vaultCreate = vi.fn();
    const isTargetFile = vi.fn(async () => true);
    const host = {
        services: { vault: { isValidPath, isTargetFile } },
        serviceModules: { vaultAccess: { vaultCreate } },
    };
    return { host, vaultCreate, isTargetFile };
}

it.each([
    ["note.md", "2-abc", "note.rev-2-abc", ".md"],
    ["pic.test.png", "2-abc", "pic.test.rev-2-abc", ".png"],
    ["folder.v1/.settings", "2-abc", ".settings.rev-2-abc", ""],
    ["folder/.settings.json", "2-abc", ".settings.rev-2-abc", ".json"],
    ["README", "2-abc", "README.rev-2-abc", ""],
    ["draft.md", "123-abcdef0123456789", "draft.rev-123-abcdef", ".md"],
    ["draft.md", "legacy-rev-1", "draft.rev-legacy-rev-1", ".md"],
])("offers only the name before the extension for %s at %s", async (path, _rev, stem, extension) => {
    const { host, vaultCreate } = writer();
    const chooseName = vi.fn(async (suggestion: string) => suggestion);
    const result = await saveHistoryCopy({ ...image, path, _rev } as LoadedEntry, host, chooseName);
    expect(chooseName).toHaveBeenCalledExactlyOnceWith(stem, extension);
    expect(result).toBe(path.slice(0, path.lastIndexOf("/") + 1) + stem + extension);
    expect(vaultCreate).toHaveBeenCalledExactlyOnceWith(result, new Uint8Array([0, 255, 129]).buffer);
});

it("keeps the selected bytes if the preview changes while the user chooses a different name", async () => {
    const { host, vaultCreate } = writer();
    const data = ["AP+B"];
    await saveHistoryCopy({ ...image, data }, host, async () => {
        expect(vaultCreate).not.toHaveBeenCalled();
        data[0] = "AAAA";
        return "separate";
    });
    expect(new Uint8Array(vaultCreate.mock.calls[0][1])).toEqual(new Uint8Array([0, 255, 129]));
});

it("keeps the original folder and extension even when the edited name contains a dot", async () => {
    const { host, vaultCreate } = writer();
    const result = await saveHistoryCopy(image, host, async () => "図 1.txt");
    expect(result).toBe("notes/図 1.txt.png");
    expect(vaultCreate).toHaveBeenCalledExactlyOnceWith(result, new Uint8Array([0, 255, 129]).buffer);
});

it.each([null, "", "  "])("treats %j as cancellation without checking or writing a destination", async (name) => {
    const { host, isTargetFile, vaultCreate } = writer();
    expect(await saveHistoryCopy(image, host, async () => name)).toBeNull();
    expect(isTargetFile).not.toHaveBeenCalled();
    expect(vaultCreate).not.toHaveBeenCalled();
});

it("checks the edited destination against the current sync settings after confirmation", async () => {
    const { host, isTargetFile, vaultCreate } = writer();
    isTargetFile.mockResolvedValue(false);
    await expect(saveHistoryCopy(image, host, async () => "private.copy")).rejects.toThrow("Invalid Vault path");
    expect(isTargetFile).toHaveBeenCalledExactlyOnceWith("notes/private.copy.png");
    expect(vaultCreate).not.toHaveBeenCalled();
});

it("rejects the original name even when the source is absent", async () => {
    const { host, isTargetFile, vaultCreate } = writer();
    await expect(saveHistoryCopy(image, host, async () => "image")).rejects.toThrow("Invalid filename");
    expect(isTargetFile).not.toHaveBeenCalled();
    expect(vaultCreate).not.toHaveBeenCalled();
});

it.each(["../name", "a/b", "a\\b"])("rejects a destination outside the source folder for %j", async (name) => {
    const { host, vaultCreate } = writer();
    await expect(saveHistoryCopy(image, host, async () => name)).rejects.toThrow();
    expect(vaultCreate).not.toHaveBeenCalled();
});

it.each(["12:30", "i:name", ".", ".."])("leaves the completed name %j to the Vault checks", async (name) => {
    const { host, vaultCreate } = writer();
    const path = "notes/" + name + ".png";
    expect(await saveHistoryCopy(image, host, async () => name)).toBe(path);
    expect(vaultCreate).toHaveBeenCalledWith(path, expect.any(ArrayBuffer));
});

it.each([".", ".."])("rejects %j as a complete path segment for an extensionless file", async (name) => {
    const { host, vaultCreate } = writer();
    const file = { ...image, path: "notes/README" } as LoadedEntry;
    await expect(saveHistoryCopy(file, host, async () => name)).rejects.toThrow();
    expect(vaultCreate).not.toHaveBeenCalled();
});

it.each(["redflag", "RedFlag2", "flag_fetch", "livesync_log_copy", "bad\u0001name"])(
    "checks the completed Vault path before creating a copy named %j",
    async (name) => {
        const { host, vaultCreate } = writer();
        const note = { ...image, path: "note.md" } as LoadedEntry;
        await expect(saveHistoryCopy(note, host, async () => name)).rejects.toThrow("Invalid Vault path");
        expect(vaultCreate).not.toHaveBeenCalled();
    }
);

it("allows a flag filename outside the Vault root", async () => {
    const { host } = writer();
    const note = { ...image, path: "notes/note.md" } as LoadedEntry;
    expect(await saveHistoryCopy(note, host, async () => "redflag")).toBe("notes/redflag.md");
});

it("rejects a revision identifier containing a path separator before asking for a name", async () => {
    const { host, vaultCreate } = writer();
    const chooseName = vi.fn();
    await expect(saveHistoryCopy({ ...image, _rev: "2-../other" }, host, chooseName)).rejects.toThrow(
        "Invalid Vault path or revision"
    );
    expect(chooseName).not.toHaveBeenCalled();
    expect(vaultCreate).not.toHaveBeenCalled();
});

it("propagates a refusal by the composed Vault writer", async () => {
    const { host, vaultCreate } = writer();
    vaultCreate.mockRejectedValue(new Error("Refusing a path"));
    await expect(saveHistoryCopy(image, host, async () => "copy")).rejects.toThrow("Refusing a path");
});
