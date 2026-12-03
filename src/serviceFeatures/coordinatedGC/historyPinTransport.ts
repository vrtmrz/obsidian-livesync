import { isChunk } from "@vrtmrz/livesync-commonlib/compat/common/typeUtils";
import { computeFileContentHash } from "@vrtmrz/livesync-commonlib/hashing";
import type { DeviceSyncSummarySession, DeviceSyncSummaryStore } from "@vrtmrz/livesync-commonlib/replication";
import {
    HISTORY_PIN_MAX_AGE_MS,
    type HistoryPin,
    type HistoryPinAnchor,
    type HistoryPinDirectory,
} from "./historyPins";

const PROTOCOL = "livesync-history-pin-v1";
const MAX_DOCUMENT_BYTES = 1_000_000;
const MAX_OWNER_BYTES = 16_000_000;
const MAX_DIRECTORY_PINS = 8192;
const MAX_WORK_PARTS = 8192;
const ESTIMATED_PART_TARGET_BYTES = 700_000;

export type HistoryPinOwner = { deviceId: string; databaseId: string };
export type HistoryPinPublicationResult = "published" | "unchanged" | "pin-too-large" | "oversize" | "unavailable";
export type HistoryPinPruneResult = "pruned" | "unchanged" | "unavailable";

type Scope = HistoryPinOwner & { remoteId: string; namespace: string; catalogId: string };
type PartRef = { part: number; id: string; rev: string; bytes: number };
type PinManifest = {
    sequence: number;
    capturedAt: number;
    anchorCount: number;
    payloadBytes: number;
    parts: readonly PartRef[];
};
type WorkPart =
    | { state: "pending"; sequence: number; part: number; id: string; bytes: number }
    | { state: "retired"; sequence: number; part: number; id: string; rev: string; bytes: number };
type CatalogPayload = {
    kind: "catalog";
    version: 1;
    namespace: string;
    remoteId: string;
    deviceId: string;
    databaseId: string;
    pins: readonly PinManifest[];
    work: readonly WorkPart[];
};
type CatalogDocument = { payload: CatalogPayload; rev: string };
type Anchor = HistoryPinAnchor;
type PinPartPayload = {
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
type PreparedPart = {
    part: number;
    id: string;
    payload: PinPartPayload;
    bytes: number;
    prepared: Awaited<ReturnType<DeviceSyncSummaryStore["prepare"]>>;
};
type PinPlan = Omit<PinManifest, "parts"> & { parts: readonly PreparedPart[] };
type CatalogRead = { found: false; document?: undefined } | { found: true; document?: CatalogDocument };
type CatalogWrite = { status: "written"; document: CatalogDocument } | { status: "oversize" | "uncertain" };
type PinHeader = Pick<HistoryPin, "sequence" | "capturedAt">;
type SelectedPin = { manifest: PinManifest; plan?: PinPlan };
type PinSelection = { status: "selected"; pins: SelectedPin[] } | { status: "pin-too-large" | "oversize" | "unavailable" };
type StagedPins =
    | { status: "staged"; pins: PinManifest[]; previous: CatalogDocument | undefined }
    | { status: "oversize" | "unavailable" };

class PinTooLargeError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === "string" && value.length > 0;
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
    const keys = new Set(allowed);
    return Object.keys(value).every((key) => keys.has(key));
}

function isNonNegativeSafeInteger(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isPositiveBytes(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) > 0;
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

function compareStrings(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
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

function normaliseAnchors(value: unknown): Anchor[] | undefined {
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
        anchors.push({ id, rev, chunkIds: [...new Set(chunkIds as string[])].sort(compareStrings) });
    }
    return anchors.sort((left, right) => compareStrings(left.id, right.id));
}

function isActive(capturedAt: number, now: number): boolean {
    return capturedAt <= now && now - capturedAt < HISTORY_PIN_MAX_AGE_MS;
}

async function hashJson(value: unknown): Promise<string> {
    return await computeFileContentHash(new Blob([JSON.stringify(value)]));
}

function hashSuffix(digest: string): string {
    return digest.slice("sha256:".length);
}

async function makeScope(session: DeviceSyncSummarySession, owner: HistoryPinOwner): Promise<Scope | undefined> {
    if (!validSession(session, owner.deviceId) || !isNonEmptyString(owner.databaseId)) {
        return;
    }
    const namespace = await hashJson([PROTOCOL, "owner", [session.remoteId, owner.deviceId, owner.databaseId]]);
    const catalogId = `_local/${hashSuffix(await hashJson([PROTOCOL, "catalog", namespace]))}`;
    return { remoteId: session.remoteId, deviceId: owner.deviceId, databaseId: owner.databaseId, namespace, catalogId };
}

async function partId(scope: Scope, sequence: number, part: number): Promise<string> {
    return `_local/${hashSuffix(await hashJson([PROTOCOL, "part", scope.namespace, sequence, part]))}`;
}

function validManifest(value: unknown, sequences: Set<number>): value is PinManifest {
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

async function decodeCatalog(value: unknown, rev: string, scope: Scope): Promise<CatalogDocument | undefined> {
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
    const catalog = value as unknown as CatalogPayload;
    const sequences = new Set<number>();
    const activeIds = new Set<string>();
    for (const pin of catalog.pins as readonly unknown[]) {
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
    const workIds = new Set<string>();
    for (const raw of catalog.work as readonly unknown[]) {
        const item = raw as Record<string, unknown>;
        if (!isRecord(item) || (item.state !== "pending" && item.state !== "retired")) {
            return;
        }
        const allowed = item.state === "pending"
            ? ["state", "sequence", "part", "id", "bytes"]
            : ["state", "sequence", "part", "id", "rev", "bytes"];
        if (
            !hasOnlyKeys(item, allowed) ||
            !isNonNegativeSafeInteger(item.sequence) ||
            !isNonNegativeSafeInteger(item.part) ||
            !isNonEmptyString(item.id) ||
            !isPositiveBytes(item.bytes) ||
            item.bytes > MAX_DOCUMENT_BYTES ||
            (item.state === "retired" && !isNonEmptyString(item.rev)) ||
            workIds.has(item.id) ||
            activeIds.has(item.id) ||
            sequences.has(item.sequence)
        ) {
            return;
        }
        const id = await partId(scope, item.sequence, item.part);
        if (item.id !== id) {
            return;
        }
        workIds.add(id);
    }
    return { payload: catalog, rev };
}

async function readCatalog(store: DeviceSyncSummaryStore, scope: Scope, check?: () => void): Promise<CatalogRead> {
    check?.();
    const stored = await store.read(scope.catalogId);
    check?.();
    if (!stored) {
        return { found: false };
    }
    return { found: true, document: await decodeCatalog(stored.payload, stored.rev, scope) };
}

function makeCatalog(scope: Scope, pins: readonly PinManifest[], work: readonly WorkPart[]): CatalogPayload {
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

async function writeCatalog(
    store: DeviceSyncSummaryStore,
    scope: Scope,
    payload: CatalogPayload,
    previous: CatalogDocument | undefined,
    check?: () => void
): Promise<CatalogWrite> {
    check?.();
    const prepared = await store.prepare(scope.catalogId, payload, previous?.rev);
    check?.();
    if (!isPositiveBytes(prepared.bytes)) {
        return { status: "uncertain" };
    }
    if (prepared.bytes > MAX_DOCUMENT_BYTES) {
        return { status: "oversize" };
    }
    try {
        await prepared.write();
    } catch {
        return { status: "uncertain" };
    }
    check?.();
    try {
        const stored = await store.read(scope.catalogId);
        check?.();
        if (stored && isNonEmptyString(stored.rev) && JSON.stringify(stored.payload) === JSON.stringify(payload)) {
            return { status: "written", document: { payload, rev: stored.rev } };
        }
    } catch {
        check?.();
    }
    return { status: "uncertain" };
}

function samePayload(left: unknown, right: unknown): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}

function makePart(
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

function estimateRowBytes(anchor: Anchor): number {
    return new TextEncoder().encode(JSON.stringify(anchor)).length + 1;
}

function makeInitialGroups(anchors: readonly Anchor[]): Anchor[][] {
    const groups: Anchor[][] = [];
    let current: Anchor[] = [];
    let bytes = 0;
    for (const anchor of anchors) {
        const rowBytes = estimateRowBytes(anchor);
        if (current.length > 0 && bytes + rowBytes > ESTIMATED_PART_TARGET_BYTES) {
            groups.push(current);
            current = [];
            bytes = 0;
        }
        current.push(anchor);
        bytes += rowBytes;
    }
    if (current.length > 0 || groups.length === 0) {
        groups.push(current);
    }
    return groups;
}

async function preparePin(
    store: DeviceSyncSummaryStore,
    scope: Scope,
    pin: HistoryPin,
    check?: () => void
): Promise<PinPlan> {
    let anchors = normaliseAnchors(pin.anchors);
    if (!anchors) {
        throw new Error("The local history Pin contains an invalid anchor.");
    }
    let groups = makeInitialGroups(anchors);
    let fullTooLarge = false;
    while (true) {
        check?.();
        if (!fullTooLarge) {
            const id = await partId(scope, pin.sequence, 0);
            const payload = makePart(scope, pin.sequence, pin.capturedAt, 0, 1, anchors);
            const prepared = await store.prepare(id, payload);
            check?.();
            if (!isPositiveBytes(prepared.bytes)) {
                throw new Error("The secure store returned an invalid prepared byte count.");
            }
            if (prepared.bytes <= MAX_DOCUMENT_BYTES) {
                return {
                    sequence: pin.sequence,
                    capturedAt: pin.capturedAt,
                    anchorCount: anchors.length,
                    payloadBytes: prepared.bytes,
                    parts: [{ part: 0, id, payload, bytes: prepared.bytes, prepared }],
                };
            }
            fullTooLarge = true;
        }
        const preparedParts: PreparedPart[] = [];
        let regroup = false;
        for (const [part, rows] of groups.entries()) {
            const id = await partId(scope, pin.sequence, part);
            const payload = makePart(scope, pin.sequence, pin.capturedAt, part, groups.length, rows);
            const prepared = await store.prepare(id, payload);
            check?.();
            if (!isPositiveBytes(prepared.bytes)) {
                throw new Error("The secure store returned an invalid prepared byte count.");
            }
            if (prepared.bytes > MAX_DOCUMENT_BYTES) {
                if (rows.length > 1) {
                    const middle = Math.ceil(rows.length / 2);
                    groups.splice(part, 1, rows.slice(0, middle), rows.slice(middle));
                    regroup = true;
                    break;
                }
                const row = rows[0];
                if (row?.chunkIds !== undefined) {
                    anchors = anchors.map((anchor) =>
                        anchor.id === row.id ? { id: anchor.id, rev: anchor.rev } : anchor
                    );
                    groups = makeInitialGroups(anchors);
                    fullTooLarge = false;
                    regroup = true;
                    break;
                }
                throw new PinTooLargeError();
            }
            preparedParts.push({ part, id, payload, bytes: prepared.bytes, prepared });
        }
        if (regroup) {
            continue;
        }
        const payloadBytes = preparedParts.reduce((sum, part) => sum + part.bytes, 0);
        if (!Number.isSafeInteger(payloadBytes)) {
            throw new PinTooLargeError();
        }
        return {
            sequence: pin.sequence,
            capturedAt: pin.capturedAt,
            anchorCount: anchors.length,
            payloadBytes,
            parts: preparedParts,
        };
    }
}

function readHeaders(directory: HistoryPinDirectory, now: number): PinHeader[] | undefined {
    if (!Array.isArray(directory.pins) || directory.pins.length > MAX_DIRECTORY_PINS || typeof directory.load !== "function") {
        return;
    }
    const seen = new Set<number>();
    const headers: PinHeader[] = [];
    for (const raw of directory.pins as readonly unknown[]) {
        if (
            !isRecord(raw) ||
            !isNonNegativeSafeInteger(raw.sequence) ||
            !isNonNegativeSafeInteger(raw.capturedAt) ||
            raw.capturedAt > now ||
            seen.has(raw.sequence)
        ) {
            return;
        }
        seen.add(raw.sequence);
        if (isActive(raw.capturedAt, now)) {
            headers.push({ sequence: raw.sequence, capturedAt: raw.capturedAt });
        }
    }
    return headers.sort((left, right) => right.sequence - left.sequence);
}

function prioritise(headers: readonly PinHeader[]): PinHeader[] {
    return headers.length > 1 ? [headers[0], headers[headers.length - 1], ...headers.slice(1, -1)] : [...headers];
}

async function loadPin(
    store: DeviceSyncSummaryStore,
    scope: Scope,
    directory: HistoryPinDirectory,
    header: PinHeader,
    check?: () => void
): Promise<PinPlan | undefined> {
    check?.();
    const pin = await directory.load(header.sequence);
    check?.();
    if (!pin || pin.sequence !== header.sequence || pin.capturedAt !== header.capturedAt) {
        throw new Error("The local history Pin changed while it was being published.");
    }
    try {
        const plan = await preparePin(store, scope, pin, check);
        return plan.payloadBytes <= MAX_OWNER_BYTES ? plan : undefined;
    } catch (error) {
        if (error instanceof PinTooLargeError) {
            return;
        }
        throw error;
    }
}

async function choosePinsWithinBudget(
    store: DeviceSyncSummaryStore,
    scope: Scope,
    directory: HistoryPinDirectory,
    headers: readonly PinHeader[],
    existingPins: ReadonlyMap<number, PinManifest>,
    workSequences: ReadonlySet<number>,
    check?: () => void
): Promise<PinSelection> {
    const selected: SelectedPin[] = [];
    let selectedBytes = 0;
    for (const [index, header] of prioritise(headers).entries()) {
        check?.();
        const old = existingPins.get(header.sequence);
        if ((old && old.capturedAt !== header.capturedAt) || workSequences.has(header.sequence)) {
            return { status: "unavailable" };
        }
        let manifest: PinManifest;
        let plan: PinPlan | undefined;
        if (old) {
            manifest = old;
        } else {
            plan = await loadPin(store, scope, directory, header, check);
            if (!plan) {
                if (index === 0) {
                    return { status: "pin-too-large" };
                }
                continue;
            }
            manifest = { ...plan, parts: [] };
        }
        if (selectedBytes + manifest.payloadBytes > MAX_OWNER_BYTES) {
            continue;
        }
        selectedBytes += manifest.payloadBytes;
        selected.push({ manifest, ...(plan && { plan }) });
    }
    if (headers.length > 0 && selected.length === 0) {
        return { status: "oversize" };
    }
    return { status: "selected", pins: selected };
}

async function storePinPart(
    store: DeviceSyncSummaryStore,
    part: PreparedPart,
    check?: () => void
): Promise<PartRef> {
    check?.();
    const existing = await store.read(part.id);
    check?.();
    if (existing) {
        if (!isNonEmptyString(existing.rev) || !samePayload(existing.payload, part.payload)) {
            throw new Error("A history Pin sequence already has different immutable content.");
        }
        return { part: part.part, id: part.id, rev: existing.rev, bytes: part.bytes };
    }
    try {
        await part.prepared.write();
    } catch {
        // A lost response may still mean the immutable part was stored; verify it below.
    }
    check?.();
    const stored = await store.read(part.id);
    check?.();
    if (!stored || !isNonEmptyString(stored.rev) || !samePayload(stored.payload, part.payload)) {
        throw new Error("A history Pin part could not be verified after writing.");
    }
    return { part: part.part, id: part.id, rev: stored.rev, bytes: part.bytes };
}

async function stagePinParts(
    store: DeviceSyncSummaryStore,
    scope: Scope,
    selected: readonly SelectedPin[],
    previous: CatalogDocument | undefined,
    check?: () => void
): Promise<StagedPins> {
    const planned = selected.filter(({ plan }) => plan !== undefined);
    if (planned.length === 0) {
        return { status: "staged", pins: selected.map(({ manifest }) => manifest), previous };
    }
    const pending: WorkPart[] = planned.flatMap(({ plan }) =>
        (plan?.parts ?? []).map(({ part, id, bytes, payload }) => ({
            state: "pending",
            sequence: payload.sequence,
            part,
            id,
            bytes,
        }))
    );
    const pendingWork = mergeWork(previous?.payload.work ?? [], pending);
    if (!pendingWork) {
        return { status: "oversize" };
    }
    const pendingPayload = makeCatalog(scope, previous?.payload.pins ?? [], pendingWork);
    const staged = await writeCatalog(store, scope, pendingPayload, previous, check);
    if (staged.status === "oversize") {
        return { status: "oversize" };
    }
    if (staged.status !== "written") {
        return { status: "unavailable" };
    }

    const pins: PinManifest[] = [];
    for (const { manifest, plan } of selected) {
        if (!plan) {
            pins.push(manifest);
            continue;
        }
        const parts: PartRef[] = [];
        for (const part of plan.parts) {
            parts.push(await storePinPart(store, part, check));
        }
        pins.push({ ...manifest, parts });
    }
    return { status: "staged", pins, previous: staged.document };
}

function mergeWork(...lists: readonly (readonly WorkPart[])[]): WorkPart[] | undefined {
    const byId = new Map<string, WorkPart>();
    for (const list of lists) {
        for (const part of list) {
            const previous = byId.get(part.id);
            if (previous && JSON.stringify(previous) !== JSON.stringify(part)) {
                return;
            }
            byId.set(part.id, part);
        }
    }
    if (byId.size > MAX_WORK_PARTS) {
        return;
    }
    return [...byId.values()].sort((left, right) => left.sequence - right.sequence || left.part - right.part);
}

function retiredFromPins(pins: readonly PinManifest[]): WorkPart[] {
    return pins.flatMap(({ sequence, parts }) =>
        parts.map(({ part, id, rev, bytes }) => ({ state: "retired" as const, sequence, part, id, rev, bytes }))
    );
}

async function settleWork(
    store: DeviceSyncSummaryStore,
    scope: Scope,
    current: CatalogDocument,
    check?: () => void
): Promise<CatalogDocument | undefined> {
    if (current.payload.work.length === 0) {
        return current;
    }
    const work: WorkPart[] = [];
    for (const item of current.payload.work) {
        check?.();
        if (item.state === "retired") {
            work.push(item);
            continue;
        }
        const stored = await store.read(item.id);
        if (stored) {
            const part = stored.payload;
            if (
                !isNonEmptyString(stored.rev) ||
                !isRecord(part) ||
                !hasOnlyKeys(part, [
                    "kind", "version", "namespace", "remoteId", "deviceId", "databaseId", "sequence", "capturedAt",
                    "part", "partCount", "anchors",
                ]) ||
                part.kind !== "pin" ||
                part.version !== 1 ||
                part.namespace !== scope.namespace ||
                part.remoteId !== scope.remoteId ||
                part.deviceId !== scope.deviceId ||
                part.databaseId !== scope.databaseId ||
                part.sequence !== item.sequence ||
                part.part !== item.part ||
                !isNonNegativeSafeInteger(part.capturedAt) ||
                !isNonNegativeSafeInteger(part.partCount) ||
                part.partCount <= item.part ||
                !normaliseAnchors(part.anchors)
            ) {
                return;
            }
            work.push({ state: "retired", sequence: item.sequence, part: item.part, id: item.id, rev: stored.rev, bytes: item.bytes });
        }
    }
    let catalog = current;
    if (JSON.stringify(work) !== JSON.stringify(current.payload.work)) {
        const next = makeCatalog(scope, current.payload.pins, work);
        const written = await writeCatalog(store, scope, next, current, check);
        if (written.status !== "written") {
            return;
        }
        catalog = written.document;
    }
    const remaining: WorkPart[] = [];
    let removed = false;
    for (const item of catalog.payload.work) {
        check?.();
        if (item.state !== "retired") {
            remaining.push(item);
            continue;
        }
        try {
            await store.remove(item.id, item.rev);
            removed = true;
        } catch {
            try {
                if (await store.read(item.id)) {
                    remaining.push(item);
                } else {
                    removed = true;
                }
            } catch {
                remaining.push(item);
            }
        }
    }
    if (!removed) {
        return catalog;
    }
    const next = makeCatalog(scope, catalog.payload.pins, remaining);
    const written = await writeCatalog(store, scope, next, catalog, check);
    return written.status === "written" ? written.document : catalog;
}

function activeBytesWithinLimit(pins: readonly PinManifest[], now: number): boolean {
    let bytes = 0;
    for (const pin of pins) {
        if (isActive(pin.capturedAt, now)) {
            bytes += pin.payloadBytes;
            if (!Number.isSafeInteger(bytes) || bytes > MAX_OWNER_BYTES) {
                return false;
            }
        }
    }
    return true;
}

async function readCompletePin(
    store: DeviceSyncSummaryStore,
    scope: Scope,
    pin: PinManifest,
    check?: () => void
): Promise<HistoryPin | undefined> {
    const anchors: Anchor[] = [];
    const seen = new Set<string>();
    for (const ref of pin.parts) {
        check?.();
        const stored = await store.read(ref.id);
        check?.();
        const payload = stored?.payload;
        if (!stored || stored.rev !== ref.rev || !isRecord(payload)) {
            return;
        }
        if (
            !hasOnlyKeys(payload, [
                "kind", "version", "namespace", "remoteId", "deviceId", "databaseId", "sequence", "capturedAt",
                "part", "partCount", "anchors",
            ]) ||
            payload.kind !== "pin" ||
            payload.version !== 1 ||
            payload.namespace !== scope.namespace ||
            payload.remoteId !== scope.remoteId ||
            payload.deviceId !== scope.deviceId ||
            payload.databaseId !== scope.databaseId ||
            payload.sequence !== pin.sequence ||
            payload.capturedAt !== pin.capturedAt ||
            payload.part !== ref.part ||
            payload.partCount !== pin.parts.length
        ) {
            return;
        }
        const rows = normaliseAnchors(payload.anchors);
        if (!rows) {
            return;
        }
        for (const row of rows) {
            if (seen.has(row.id)) {
                return;
            }
            seen.add(row.id);
            anchors.push(row);
        }
    }
    const result = normaliseAnchors(anchors);
    if (!result || result.length !== pin.anchorCount) {
        return;
    }
    return { sequence: pin.sequence, capturedAt: pin.capturedAt, anchors: result };
}

/** Publishes only this device's Pins through the authenticated summary store. */
export async function publishHistoryPins(
    session: DeviceSyncSummarySession,
    databaseId: string,
    directory: HistoryPinDirectory,
    now: number,
    check?: () => void
): Promise<HistoryPinPublicationResult> {
    try {
        check?.();
        if (!isNonNegativeSafeInteger(now)) {
            return "unavailable";
        }
        const scope = await makeScope(session, { deviceId: session.deviceId, databaseId });
        check?.();
        if (!scope) {
            return "unavailable";
        }
        const headers = readHeaders(directory, now);
        if (!headers) {
            return "unavailable";
        }
        const read = await readCatalog(session.store, scope, check);
        if (read.found && !read.document) {
            return "unavailable";
        }
        let previous = read.found ? read.document : undefined;
        if (previous) {
            if (
                !activeBytesWithinLimit(previous.payload.pins, now) ||
                previous.payload.pins.some(({ capturedAt }) => capturedAt > now)
            ) {
                return "unavailable";
            }
            previous = await settleWork(session.store, scope, previous, check);
            if (!previous) {
                return "unavailable";
            }
        }
        const oldPins = new Map((previous?.payload.pins ?? []).map((pin) => [pin.sequence, pin]));
        const oldWorkSequences = new Set((previous?.payload.work ?? []).map(({ sequence }) => sequence));
        const selection = await choosePinsWithinBudget(
            session.store,
            scope,
            directory,
            headers,
            oldPins,
            oldWorkSequences,
            check
        );
        if (selection.status !== "selected") {
            return selection.status;
        }
        const selectedSequences = new Set(selection.pins.map(({ manifest }) => manifest.sequence));
        const staging = await stagePinParts(session.store, scope, selection.pins, previous, check);
        if (staging.status !== "staged") {
            return staging.status;
        }
        previous = staging.previous;
        const selected = staging.pins;
        const retired = (previous?.payload.work ?? []).filter((part) => part.state === "retired");
        const oldRetired = (previous?.payload.pins ?? [])
            .filter(({ sequence }) => !selectedSequences.has(sequence))
            .flatMap((pin) => retiredFromPins([pin]));
        const work = mergeWork(retired, oldRetired);
        if (!work) {
            return "oversize";
        }
        const payload = makeCatalog(scope, selected, work);
        const baseline = previous;
        if (baseline && samePayload(baseline.payload, payload)) {
            return "unchanged";
        }
        if (!baseline && selected.length === 0) {
            return "unchanged";
        }
        const published = await writeCatalog(session.store, scope, payload, baseline, check);
        if (published.status === "oversize") {
            // The last confirmed catalogue still marks staged rows as pending, so the next call can clean them.
            return "oversize";
        }
        if (published.status !== "written") {
            return "unavailable";
        }
        await settleWork(session.store, scope, published.document, check);
        return "published";
    } catch {
        check?.();
        return "unavailable";
    }
}

/** Removes only expired Pins for one known owner; call after the collector has confirmed its lock. */
export async function pruneExpiredHistoryPins(
    session: DeviceSyncSummarySession,
    owner: HistoryPinOwner,
    now: number,
    check?: () => void
): Promise<HistoryPinPruneResult> {
    try {
        check?.();
        if (!isNonNegativeSafeInteger(now)) {
            return "unavailable";
        }
        const scope = await makeScope(session, owner);
        check?.();
        if (!scope) {
            return "unavailable";
        }
        const read = await readCatalog(session.store, scope, check);
        if (!read.found) {
            return "unchanged";
        }
        let current = read.found ? read.document : undefined;
        if (!current || current.payload.pins.some(({ capturedAt }) => capturedAt > now)) {
            return "unavailable";
        }
        current = await settleWork(session.store, scope, current, check);
        if (!current) {
            return "unavailable";
        }
        const active = current.payload.pins.filter(({ capturedAt }) => isActive(capturedAt, now));
        const expired = current.payload.pins.filter(({ capturedAt }) => !isActive(capturedAt, now));
        if (expired.length === 0) {
            return "unchanged";
        }
        if (!activeBytesWithinLimit(active, now)) {
            return "unavailable";
        }
        const work = mergeWork(current.payload.work, retiredFromPins(expired));
        if (!work) {
            return "unavailable";
        }
        const payload = makeCatalog(scope, active, work);
        const written = await writeCatalog(session.store, scope, payload, current, check);
        if (written.status !== "written") {
            return "unavailable";
        }
        await settleWork(session.store, scope, written.document, check);
        return "pruned";
    } catch {
        check?.();
        return "unavailable";
    }
}

/** Reads complete, unexpired Pins for one known participant and physical database incarnation. */
export async function readHistoryPins(
    session: DeviceSyncSummarySession,
    owner: HistoryPinOwner,
    now: number,
    check?: () => void
): Promise<readonly HistoryPin[] | undefined> {
    try {
        check?.();
        if (!isNonNegativeSafeInteger(now)) {
            return;
        }
        const scope = await makeScope(session, owner);
        check?.();
        if (!scope) {
            return;
        }
        const read = await readCatalog(session.store, scope, check);
        const catalog = read.found ? read.document : undefined;
        if (
            !catalog ||
            !activeBytesWithinLimit(catalog.payload.pins, now)
        ) {
            return;
        }
        const pins: HistoryPin[] = [];
        for (const pin of catalog.payload.pins) {
            if (!isActive(pin.capturedAt, now)) {
                continue;
            }
            check?.();
            try {
                const result = await readCompletePin(session.store, scope, pin, check);
                if (result) {
                    pins.push(result);
                }
            } catch {
                check?.();
            }
        }
        check?.();
        return pins.sort((left, right) => left.sequence - right.sequence);
    } catch {
        check?.();
        return;
    }
}
