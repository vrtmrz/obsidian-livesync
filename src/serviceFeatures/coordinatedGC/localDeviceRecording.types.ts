import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import type { AgreementPointAncestryCheck } from "./agreementPoints";
import type { LocalBranchAnchor, LocalObservationSequence, openDeviceObservationIndex } from "./deviceObservationIndex";

export type LocalRecordingServices = NecessaryServices<
    "database" | "databaseEvents" | "replicator" | "replication" | "setting" | "appLifecycle" | "keyValueDB" | "path",
    never
>["services"];

/** A verified local changes prefix with separately recorded exact branch anchors. */
export interface PreparedDeviceObservations {
    readonly databaseId: string;
    readonly through: LocalObservationSequence;
    branchAnchors(): AsyncIterable<LocalBranchAnchor>;
    readonly readRevisionReferences: (id: string, revision: string) => Promise<readonly string[] | undefined>;
    readonly isDescendant: AgreementPointAncestryCheck;
}

export type BackgroundPreparation = {
    controller: AbortController;
    unobserve: () => void;
    snapshotAt?: number;
    continueAt?: number;
    pin?: { at: number; due: boolean };
};

export type ObservationData = {
    databaseId: string;
    index: ReturnType<typeof openDeviceObservationIndex>;
    through?: LocalObservationSequence;
};

export type LocalRecordingSession = {
    owner: LiveSyncLocalDB;
    database: LiveSyncLocalDB["localDatabase"];
    background?: BackgroundPreparation;
    data?: ObservationData;
    opening?: Promise<ObservationData>;
};

export type RecordingCallbacks = {
    started(active: LocalRecordingSession): void;
    retired(): void;
    changed(): void;
    pinSettingsChanged(): void;
    log(message: string): void;
};
