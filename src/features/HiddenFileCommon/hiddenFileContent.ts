import type { LoadedEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { getDocData } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { decodeBinary } from "@vrtmrz/livesync-commonlib/compat/string_and_binary/convert";

export type PluginDataExFile = {
    filename: string;
    data: string[];
    mtime: number;
    size: number;
    version?: string;
    hash?: string;
    displayName?: string;
};

export type HiddenFileRevision = Pick<LoadedEntry, "_id" | "_rev" | "mtime" | "datatype" | "data">;
type SourceRevision = Pick<LoadedEntry, "_id" | "_rev" | "path" | "ctime" | "deleted">;
export type CustomisationFile = PluginDataExFile & SourceRevision & Pick<HiddenFileRevision, "datatype">;

/** The binder supplies revision identity. Its member supplies the encoded file contents. */
export function customisationFileFromBase64(source: SourceRevision, member: PluginDataExFile): CustomisationFile {
    const { _id, _rev, path, ctime, deleted } = source;
    return { ...member, _id, _rev, path, ctime, deleted, datatype: "newnote" };
}

export function readHiddenFileContent(file: Pick<HiddenFileRevision, "datatype" | "data">): string | ArrayBuffer {
    return file.datatype === "plain" ? getDocData(file.data) : decodeBinary(file.data);
}
