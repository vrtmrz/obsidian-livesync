import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import type { LocalObservationSequence, openDeviceObservationIndex } from "./deviceObservationIndex";
import type { FileReflectionProvenance } from "@/serviceModules/FileReflectionProvenance";

export type LocalRecordingServices = NecessaryServices<
    "database" | "databaseEvents" | "replicator" | "replication" | "setting" | "appLifecycle" | "keyValueDB" | "path",
    never
>["services"];

export type LocalRecordingProvenance = FileReflectionProvenance;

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

export type LocalRecordingObserver = {
    continuousStarted(active: LocalRecordingSession): void;
    continuousStopped(): void;
    retired(): void;
    changed(): void;
    pinSettingsChanged(): void;
};
