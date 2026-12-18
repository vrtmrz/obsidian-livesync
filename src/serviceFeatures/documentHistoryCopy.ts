import type { FileAccessObsidian } from "@/serviceModules/FileAccessObsidian";
import { splitFileExtension } from "@/common/core/fileName";
import type { LoadedEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { displayRev, readAsBlob } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import type { IVaultService } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import { shouldBeIgnored } from "@vrtmrz/livesync-commonlib/compat/string_and_binary/path";
import { parseDocumentPath, parseFilePath, splitDocumentPath } from "@vrtmrz/livesync-commonlib/storage";

type HistoryCopyHost = {
    services: { vault: Pick<IVaultService, "isValidPath" | "isTargetFile"> };
    serviceModules: { vaultAccess: Pick<FileAccessObsidian, "vaultCreate"> };
};

export type ChooseCopyName = (suggestedBase: string, extension: string) => Promise<string | null>;

/** Write a new file beside the source, including when the source is absent from the Vault. */
export async function saveHistoryCopy(
    doc: LoadedEntry,
    { services: { vault }, serviceModules: { vaultAccess } }: HistoryCopyHost,
    chooseName: ChooseCopyName
): Promise<string | null> {
    const { prefix, path } = splitDocumentPath(parseDocumentPath(doc.path));
    if (prefix || !doc._rev || /[/\\]/.test(doc._rev) || !vault.isValidPath(path)) {
        throw new Error("Invalid Vault path or revision for History export");
    }
    const folder = path.slice(0, path.lastIndexOf("/") + 1);
    const { base, extension } = splitFileExtension(path.slice(folder.length));
    const label = /^[1-9]\d*-[A-Za-z0-9]+$/.test(doc._rev) ? displayRev(doc._rev) : doc._rev;
    const body = await readAsBlob(doc).arrayBuffer();
    const name = await chooseName(base + ".rev-" + label, extension);
    if (!name?.trim()) return null;
    if (name === base || name.includes("/")) {
        throw new Error("Invalid filename for History export");
    }
    const destination = parseFilePath(folder + name + extension);
    // Flag files at the Vault root also take effect on case-insensitive file systems.
    if (
        !vault.isValidPath(destination) ||
        shouldBeIgnored(destination.toLowerCase()) ||
        !(await vault.isTargetFile(destination))
    ) {
        throw new Error("Invalid Vault path for History export");
    }
    await vaultAccess.vaultCreate(destination, body);
    return destination;
}
