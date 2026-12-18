import type { LoadedEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { getDocData } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { decodeBinary, readString } from "@vrtmrz/livesync-commonlib/compat/string_and_binary/convert";

/** A member stored in a ConfigSync binder, including its Base64-encoded file bytes. */
export type PluginDataExFile = {
    filename: string;
    data: string[];
    mtime: number;
    size: number;
    version?: string;
    hash?: string;
    displayName?: string;
};

/** Revision identity and the body representation supplied to the hidden-file merge pane. */
export type HiddenFileRevision = Pick<LoadedEntry, "_id" | "_rev" | "mtime" | "datatype" | "data">;
type SourceRevision = Pick<LoadedEntry, "_id" | "_rev" | "path" | "ctime" | "deleted">;
/** One extracted binder member paired with the revision it came from. */
export type CustomisationFile = PluginDataExFile & SourceRevision & Pick<HiddenFileRevision, "datatype">;

/** The binder supplies revision identity. Its member supplies the encoded file contents. */
export function customisationFileFromBase64(source: SourceRevision, member: PluginDataExFile): CustomisationFile {
    const { _id, _rev, path, ctime, deleted } = source;
    return { ...member, _id, _rev, path, ctime, deleted, datatype: "newnote" };
}

/** Read plain text or decode the bytes of a binary revision, according to its loaded datatype. */
export function readHiddenFileContent(file: Pick<HiddenFileRevision, "datatype" | "data">): string | ArrayBuffer {
    return file.datatype === "plain" ? getDocData(file.data) : decodeBinary(file.data);
}

/** Read a hidden file as UTF-8 for text comparison, including JSON stored as binary chunks. */
export function readHiddenFileContentAsString(file: Pick<HiddenFileRevision, "datatype" | "data">): string {
    const content = readHiddenFileContent(file);
    return typeof content === "string" ? content : readString(new Uint8Array(content));
}
