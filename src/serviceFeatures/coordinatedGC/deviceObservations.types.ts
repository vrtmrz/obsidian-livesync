import type { LocalBranchAnchor, LocalObservationSequence } from "./deviceObservationIndex";

/** A verified local changes prefix with separately recorded exact branch anchors. */
export interface DeviceObservationPrefix {
    readonly databaseId: string;
    readonly through: LocalObservationSequence;
    branchAnchors(): AsyncIterable<LocalBranchAnchor>;
    readonly readRevisionReferences: (id: string, revision: string) => Promise<readonly string[] | undefined>;
}

export interface PreparedDeviceObservations extends DeviceObservationPrefix {
    readonly isDescendant: (
        fileId: string,
        ancestorRevision: string,
        descendantRevision: string
    ) => Promise<boolean | undefined>;
}
