import type { DeviceSyncSummaryStore } from "@vrtmrz/livesync-commonlib/replication";
import type { HistoryPin, HistoryPinAnchor } from "./historyPins";

export type HistoryPinOwner = { deviceId: string; databaseId: string };
export type HistoryPinPublicationResult = "published" | "unchanged" | "pin-too-large" | "oversize" | "unavailable";
export type HistoryPinPruneResult = "pruned" | "unchanged" | "unavailable";

export type Scope = HistoryPinOwner & { remoteId: string; namespace: string; catalogId: string };
export type PartRef = { part: number; id: string; rev: string; bytes: number };
export type PinManifest = {
    sequence: number;
    capturedAt: number;
    anchorCount: number;
    payloadBytes: number;
    parts: readonly PartRef[];
};
export type WorkPart =
    | { state: "pending"; sequence: number; part: number; id: string; bytes: number }
    | { state: "retired"; sequence: number; part: number; id: string; rev: string; bytes: number };
export type CatalogPayload = {
    kind: "catalog";
    version: 1;
    namespace: string;
    remoteId: string;
    deviceId: string;
    databaseId: string;
    pins: readonly PinManifest[];
    work: readonly WorkPart[];
};
export type CatalogDocument = { payload: CatalogPayload; rev: string };
export type Anchor = HistoryPinAnchor;
export type PinPartPayload = {
    kind: "pin";
    version: 1;
    namespace: string;
    remoteId: string;
    deviceId: string;
    databaseId: string;
    sequence: number;
    capturedAt: number;
    part: number;
    partCount: number;
    anchors: readonly Anchor[];
};
export type PreparedPart = {
    part: number;
    id: string;
    payload: PinPartPayload;
    bytes: number;
    prepared: Awaited<ReturnType<DeviceSyncSummaryStore["prepare"]>>;
};
export type PinPlan = Omit<PinManifest, "parts"> & { parts: readonly PreparedPart[] };
export type CatalogRead = { found: false; document?: undefined } | { found: true; document?: CatalogDocument };
export type CatalogWrite = { status: "written"; document: CatalogDocument } | { status: "oversize" | "uncertain" };
export type PinHeader = Pick<HistoryPin, "sequence" | "capturedAt">;
export type SelectedPin = { manifest: PinManifest; plan?: PinPlan };
export type PinSelection = { status: "selected"; pins: SelectedPin[] } | { status: "pin-too-large" | "oversize" | "unavailable" };
export type StagedPins =
    | { status: "staged"; pins: PinManifest[]; previous: CatalogDocument | undefined }
    | { status: "oversize" | "unavailable" };
