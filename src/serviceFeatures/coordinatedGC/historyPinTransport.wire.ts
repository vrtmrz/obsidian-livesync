import { isChunk } from "@vrtmrz/livesync-commonlib/compat/common/typeUtils";
import { computeFileContentHash } from "@vrtmrz/livesync-commonlib/hashing";
import type { DeviceSyncSummarySession } from "@vrtmrz/livesync-commonlib/replication";
import { compareCodeUnits, isNonEmptyString, isRecord } from "./validation";
import type {
    Anchor,
    CatalogDocument,
    CatalogPayload,
    HistoryPinOwner,
    PinManifest,
    PinPartPayload,
    Scope,
    WorkPart,
} from "./historyPinTransport.types";

export const MAX_DOCUMENT_BYTES = 1_000_000;
export const MAX_DIRECTORY_PINS = 8192;
export const MAX_WORK_PARTS = 8192;

const PROTOCOL = "livesync-history-pin-v1";

export function isNonNegativeSafeInteger(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 0;
}

export function isPositiveBytes(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) > 0;
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
    const keys = new Set(allowed);
    return Object.keys(value).every((key) => keys.has(key));
}

function isMetadataRevision(value: unknown): value is string {
    if (typeof value !== "string") {
        return false;
    }
    const separator = value.indexOf("-");
    if (separator <= 0) {
        return false;
    }
    const generation = value.slice(0, separator);
    const hash = value.slice(separator + 1);
    return /^[1-9]\d*$/.test(generation) && Number.isSafeInteger(Number(generation)) && hash.length > 0 && hash.trim() === hash;
}

export function normaliseAnchors(value: unknown): Anchor[] | undefined {
    if (!Array.isArray(value)) {
        return;
    }
    const anchors: Anchor[] = [];
    const seen = new Set<string>();
    for (const raw of value as unknown[]) {
        if (!isRecord(raw)) {
            return;
        }
        const { id, rev, chunkIds } = raw;
        if (!isNonEmptyString(id) || !isMetadataRevision(rev) || seen.has(id)) {
            return;
        }
        seen.add(id);
        if (chunkIds === undefined) {
            anchors.push({ id, rev });
            continue;
        }
        if (
            !Array.isArray(chunkIds) ||
            !chunkIds.every((chunk) => isNonEmptyString(chunk) && chunk.length > 2 && isChunk(chunk))
        ) {
            return;
        }
        anchors.push({ id, rev, chunkIds: [...new Set(chunkIds as string[])].sort(compareCodeUnits) });
    }
    return anchors.sort((left, right) => compareCodeUnits(left.id, right.id));
}

async function hashJson(value: unknown): Promise<string> {
    return await computeFileContentHash(new Blob([JSON.stringify(value)]));
}

function hashSuffix(digest: string): string {
    return digest.slice("sha256:".length);
}

function validSession(session: DeviceSyncSummarySession, ownerDeviceId: string): boolean {
    return (
        isNonEmptyString(session.remoteId) &&
        isNonEmptyString(session.deviceId) &&
        Array.isArray(session.deviceIds) &&
        session.deviceIds.length > 0 &&
        session.deviceIds.every(isNonEmptyString) &&
        new Set(session.deviceIds).size === session.deviceIds.length &&
        session.deviceIds.includes(session.deviceId) &&
        session.deviceIds.includes(ownerDeviceId)
    );
}

export async function makeScope(session: DeviceSyncSummarySession, owner: HistoryPinOwner): Promise<Scope | undefined> {
    if (!validSession(session, owner.deviceId) || !isNonEmptyString(owner.databaseId)) {
        return;
    }
    const namespace = await hashJson([PROTOCOL, "owner", [session.remoteId, owner.deviceId, owner.databaseId]]);
    const catalogId = `_local/${hashSuffix(await hashJson([PROTOCOL, "catalog", namespace]))}`;
    return { remoteId: session.remoteId, deviceId: owner.deviceId, databaseId: owner.databaseId, namespace, catalogId };
}

export async function partId(scope: Scope, sequence: number, part: number): Promise<string> {
    return `_local/${hashSuffix(await hashJson([PROTOCOL, "part", scope.namespace, sequence, part]))}`;
}

export function validManifest(value: unknown, sequences: Set<number>): value is PinManifest {
    if (
        !isRecord(value) ||
        !hasOnlyKeys(value, ["sequence", "capturedAt", "anchorCount", "payloadBytes", "parts"]) ||
        !isNonNegativeSafeInteger(value.sequence) ||
        !isNonNegativeSafeInteger(value.capturedAt) ||
        !isNonNegativeSafeInteger(value.anchorCount) ||
        !isPositiveBytes(value.payloadBytes) ||
        !Array.isArray(value.parts) ||
        value.parts.length === 0 ||
        sequences.has(value.sequence)
    ) {
        return false;
    }
    sequences.add(value.sequence);
    let bytes = 0;
    for (const [index, part] of value.parts.entries()) {
        if (
            !isRecord(part) ||
            !hasOnlyKeys(part, ["part", "id", "rev", "bytes"]) ||
            part.part !== index ||
            !isNonEmptyString(part.id) ||
            !isNonEmptyString(part.rev) ||
            !isPositiveBytes(part.bytes) ||
            part.bytes > MAX_DOCUMENT_BYTES
        ) {
            return false;
        }
        bytes += part.bytes;
    }
    return Number.isSafeInteger(bytes) && bytes === value.payloadBytes;
}

function catalogEnvelope(value: unknown, rev: string, scope: Scope): CatalogPayload | undefined {
    if (
        !isRecord(value) ||
        !hasOnlyKeys(value, ["kind", "version", "namespace", "remoteId", "deviceId", "databaseId", "pins", "work"]) ||
        value.kind !== "catalog" ||
        value.version !== 1 ||
        value.namespace !== scope.namespace ||
        value.remoteId !== scope.remoteId ||
        value.deviceId !== scope.deviceId ||
        value.databaseId !== scope.databaseId ||
        !Array.isArray(value.pins) ||
        value.pins.length > MAX_DIRECTORY_PINS ||
        !Array.isArray(value.work) ||
        value.work.length > MAX_WORK_PARTS ||
        !isNonEmptyString(rev)
    ) {
        return;
    }
    return value as unknown as CatalogPayload;
}

async function validatePinManifests(
    pins: readonly unknown[],
    scope: Scope
): Promise<{ sequences: Set<number>; activeIds: Set<string> } | undefined> {
    const sequences = new Set<number>();
    const activeIds = new Set<string>();
    for (const pin of pins) {
        if (!validManifest(pin, sequences)) {
            return;
        }
        for (const ref of pin.parts) {
            const id = await partId(scope, pin.sequence, ref.part);
            if (ref.id !== id || activeIds.has(id)) {
                return;
            }
            activeIds.add(id);
        }
    }
    return { sequences, activeIds };
}

async function isValidWorkPart(
    value: unknown,
    scope: Scope,
    sequences: ReadonlySet<number>,
    activeIds: ReadonlySet<string>,
    workIds: ReadonlySet<string>
): Promise<boolean> {
    if (!isRecord(value) || (value.state !== "pending" && value.state !== "retired")) {
        return false;
    }
    const allowed = value.state === "pending"
        ? ["state", "sequence", "part", "id", "bytes"]
        : ["state", "sequence", "part", "id", "rev", "bytes"];
    if (
        !hasOnlyKeys(value, allowed) ||
        !isNonNegativeSafeInteger(value.sequence) ||
        !isNonNegativeSafeInteger(value.part) ||
        !isNonEmptyString(value.id) ||
        !isPositiveBytes(value.bytes) ||
        value.bytes > MAX_DOCUMENT_BYTES ||
        (value.state === "retired" && !isNonEmptyString(value.rev)) ||
        workIds.has(value.id) ||
        activeIds.has(value.id) ||
        sequences.has(value.sequence)
    ) {
        return false;
    }
    return value.id === await partId(scope, value.sequence, value.part);
}

async function validateCatalogWork(
    work: readonly unknown[],
    scope: Scope,
    sequences: ReadonlySet<number>,
    activeIds: ReadonlySet<string>
): Promise<boolean> {
    const workIds = new Set<string>();
    for (const item of work) {
        if (!(await isValidWorkPart(item, scope, sequences, activeIds, workIds))) {
            return false;
        }
        workIds.add((item as WorkPart).id);
    }
    return true;
}

export async function decodeCatalog(value: unknown, rev: string, scope: Scope): Promise<CatalogDocument | undefined> {
    const payload = catalogEnvelope(value, rev, scope);
    if (!payload) {
        return;
    }
    const pinIds = await validatePinManifests(payload.pins, scope);
    if (!pinIds || !(await validateCatalogWork(payload.work, scope, pinIds.sequences, pinIds.activeIds))) {
        return;
    }
    return { payload, rev };
}

export function makeCatalog(scope: Scope, pins: readonly PinManifest[], work: readonly WorkPart[]): CatalogPayload {
    return {
        kind: "catalog",
        version: 1,
        namespace: scope.namespace,
        remoteId: scope.remoteId,
        deviceId: scope.deviceId,
        databaseId: scope.databaseId,
        pins: [...pins].sort((left, right) => left.sequence - right.sequence),
        work: [...work].sort((left, right) => left.sequence - right.sequence || left.part - right.part),
    };
}

export function makePart(
    scope: Scope,
    sequence: number,
    capturedAt: number,
    part: number,
    partCount: number,
    anchors: readonly Anchor[]
): PinPartPayload {
    return {
        kind: "pin",
        version: 1,
        namespace: scope.namespace,
        remoteId: scope.remoteId,
        deviceId: scope.deviceId,
        databaseId: scope.databaseId,
        sequence,
        capturedAt,
        part,
        partCount,
        anchors,
    };
}

/** Compares the exact JSON wire representation, including its property order. */
export function samePayload(left: unknown, right: unknown): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}

function decodePinPart(value: unknown, scope: Scope): PinPartPayload | undefined {
    if (
        !isRecord(value) ||
        !hasOnlyKeys(value, [
            "kind", "version", "namespace", "remoteId", "deviceId", "databaseId", "sequence", "capturedAt",
            "part", "partCount", "anchors",
        ]) ||
        value.kind !== "pin" ||
        value.version !== 1 ||
        value.namespace !== scope.namespace ||
        value.remoteId !== scope.remoteId ||
        value.deviceId !== scope.deviceId ||
        value.databaseId !== scope.databaseId
    ) {
        return;
    }
    return value as unknown as PinPartPayload;
}

export function isPendingPinPartForRetirement(
    value: unknown,
    scope: Scope,
    item: Extract<WorkPart, { state: "pending" }>
): value is PinPartPayload {
    const part = decodePinPart(value, scope);
    if (
        !part ||
        part.sequence !== item.sequence ||
        part.part !== item.part ||
        !isNonNegativeSafeInteger(part.capturedAt) ||
        !isNonNegativeSafeInteger(part.partCount) ||
        part.partCount <= item.part
    ) {
        return false;
    }
    return normaliseAnchors(part.anchors) !== undefined;
}

export function decodePinPartAnchors(
    value: unknown,
    scope: Scope,
    expected: { sequence: number; capturedAt: number; part: number; partCount: number }
): Anchor[] | undefined {
    const part = decodePinPart(value, scope);
    if (
        !part ||
        part.sequence !== expected.sequence ||
        part.capturedAt !== expected.capturedAt ||
        part.part !== expected.part ||
        part.partCount !== expected.partCount
    ) {
        return;
    }
    return normaliseAnchors(part.anchors);
}
