import { isValidPath } from "@/common/utils";
import type { FileAccessObsidian } from "@/serviceModules/FileAccessObsidian";
import { splitFileExtension } from "@/common/core/fileName";
import type { LoadedEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { readAsBlob } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { parseDocumentPath, parseFilePath, splitDocumentPath } from "@vrtmrz/livesync-commonlib/storage";

/** Keep the extension so Obsidian opens the copy with the same viewer. */
export function revisionCopyPath(path: string, rev: string): string {
    const { base, extension } = splitFileExtension(path);
    return base + ".rev-" + rev + extension;
}

/** Write a new file beside the source, including when the source is absent from the Vault. */
export async function saveHistoryCopy(
    doc: LoadedEntry,
    vaultAccess: Pick<FileAccessObsidian, "vaultCreate">
): Promise<string> {
    const { prefix, path } = splitDocumentPath(parseDocumentPath(doc.path));
    if (prefix || !doc._rev || /[/\\:]/.test(doc._rev) || !isValidPath(path)) {
        throw new Error("Invalid Vault path or revision for History export");
    }
    const destination = parseFilePath(revisionCopyPath(path, doc._rev));
    if (!isValidPath(destination)) throw new Error("Invalid Vault path for History export");
    await vaultAccess.vaultCreate(destination, await readAsBlob(doc).arrayBuffer());
    return destination;
}
