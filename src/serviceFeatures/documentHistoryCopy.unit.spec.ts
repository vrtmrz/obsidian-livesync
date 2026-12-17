import { expect, it, vi } from "vitest";
import type { LoadedEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { FileAccessObsidian } from "@/serviceModules/FileAccessObsidian";
import { revisionCopyPath, saveHistoryCopy } from "./documentHistoryCopy";

vi.mock("@/common/utils", () => ({ isValidPath: () => true }));

it.each([
    ["note.md", "note.rev-2-abc.md"],
    ["pic.test.png", "pic.test.rev-2-abc.png"],
    ["folder.v1/.settings", "folder.v1/.settings.rev-2-abc"],
    ["folder/.settings.json", "folder/.settings.rev-2-abc.json"],
    ["README", "README.rev-2-abc"],
])("includes the revision in the copy name for %s", (name, expected) =>
    expect(revisionCopyPath(name, "2-abc")).toBe(expected)
);

const image = {
    _id: "image-id",
    _rev: "2-abc",
    path: "notes/image.png",
    type: "newnote",
    datatype: "newnote",
    data: ["AP+B"],
} as LoadedEntry;

it("exports the original bytes of a binary revision beside its source", async () => {
    const vaultCreate = vi.fn();
    const result = await saveHistoryCopy(image, { vaultCreate } as unknown as FileAccessObsidian);
    expect(result).toBe("notes/image.rev-2-abc.png");
    expect(vaultCreate).toHaveBeenCalledWith(result, new Uint8Array([0, 255, 129]).buffer);
});

it("rejects a revision identifier containing a path separator", async () => {
    const vaultCreate = vi.fn();
    await expect(
        saveHistoryCopy({ ...image, _rev: "2-../other" }, { vaultCreate } as unknown as FileAccessObsidian)
    ).rejects.toThrow("Invalid Vault path or revision");
    expect(vaultCreate).not.toHaveBeenCalled();
});

it("propagates a refusal by the composed Vault writer", async () => {
    const vaultCreate = vi.fn().mockRejectedValue(new Error("Refusing a path"));
    await expect(saveHistoryCopy(image, { vaultCreate } as unknown as FileAccessObsidian)).rejects.toThrow(
        "Refusing a path"
    );
});
