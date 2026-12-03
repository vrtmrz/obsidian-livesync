import type { DeviceSyncSummaryStore } from "@vrtmrz/livesync-commonlib/replication";
import { HISTORY_PIN_MAX_AGE_MS, type HistoryPin, type HistoryPinDirectory } from "./historyPins";
import { isRecord } from "./validation";
import type {
    Anchor,
    PinHeader,
    PinManifest,
    PinPlan,
    PinSelection,
    PreparedPart,
    Scope,
    SelectedPin,
} from "./historyPinTransport.types";
import {
    MAX_DIRECTORY_PINS,
    MAX_DOCUMENT_BYTES,
    isNonNegativeSafeInteger,
    isPositiveBytes,
    makePart,
    normaliseAnchors,
    partId,
} from "./historyPinTransport.wire";

class PinTooLargeError extends Error {}

const MAX_OWNER_BYTES = 16_000_000;
const ESTIMATED_PART_TARGET_BYTES = 700_000;

export function isActive(capturedAt: number, now: number): boolean {
    return capturedAt <= now && now - capturedAt < HISTORY_PIN_MAX_AGE_MS;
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

function fitPreparedPart(
    id: string,
    payload: ReturnType<typeof makePart>,
    prepared: Awaited<ReturnType<DeviceSyncSummaryStore["prepare"]>>
): PreparedPart | undefined {
    if (!isPositiveBytes(prepared.bytes)) {
        throw new Error("The secure store returned an invalid prepared byte count.");
    }
    if (prepared.bytes > MAX_DOCUMENT_BYTES) {
        return;
    }
    return { part: 0, id, payload, bytes: prepared.bytes, prepared };
}

export type OversizedGroupDecision =
    | { status: "split"; groups: Anchor[][] }
    | { status: "drop-optional-chunk-ids"; groups: Anchor[][]; anchors: Anchor[] }
    | { status: "pin-too-large" };

export function regroupOversizedGroup(
    anchors: readonly Anchor[],
    groups: readonly Anchor[][],
    part: number,
    rows: readonly Anchor[]
): OversizedGroupDecision {
    if (rows.length > 1) {
        const middle = Math.ceil(rows.length / 2);
        const regrouped = [...groups];
        regrouped.splice(part, 1, rows.slice(0, middle), rows.slice(middle));
        return { status: "split", groups: regrouped };
    }
    const row = rows[0];
    if (!row?.chunkIds) {
        return { status: "pin-too-large" };
    }
    const withoutChunkIds = anchors.map((anchor) =>
        anchor.id === row.id ? { id: anchor.id, rev: anchor.rev } : anchor
    );
    return { status: "drop-optional-chunk-ids", anchors: withoutChunkIds, groups: makeInitialGroups(withoutChunkIds) };
}

export async function preparePin(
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
            const completePart = fitPreparedPart(id, payload, prepared);
            if (completePart) {
                return {
                    sequence: pin.sequence,
                    capturedAt: pin.capturedAt,
                    anchorCount: anchors.length,
                    payloadBytes: completePart.bytes,
                    parts: [completePart],
                };
            }
            fullTooLarge = true;
        }
        const preparedParts: PreparedPart[] = [];
        let regrouped = false;
        for (const [part, rows] of groups.entries()) {
            const id = await partId(scope, pin.sequence, part);
            const payload = makePart(scope, pin.sequence, pin.capturedAt, part, groups.length, rows);
            const prepared = await store.prepare(id, payload);
            check?.();
            if (!isPositiveBytes(prepared.bytes)) {
                throw new Error("The secure store returned an invalid prepared byte count.");
            }
            if (prepared.bytes <= MAX_DOCUMENT_BYTES) {
                preparedParts.push({ part, id, payload, bytes: prepared.bytes, prepared });
                continue;
            }
            const decision = regroupOversizedGroup(anchors, groups, part, rows);
            if (decision.status === "pin-too-large") {
                throw new PinTooLargeError();
            }
            groups = decision.groups;
            if (decision.status === "drop-optional-chunk-ids") {
                anchors = decision.anchors;
                fullTooLarge = false;
            }
            regrouped = true;
            break;
        }
        if (regrouped) {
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

export function readHeaders(directory: HistoryPinDirectory, now: number): PinHeader[] | undefined {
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

export async function choosePinsWithinBudget(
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

export function activeBytesWithinLimit(pins: readonly PinManifest[], now: number): boolean {
    let bytes = 0;
    for (const pin of pins) {
        if (!isActive(pin.capturedAt, now)) {
            continue;
        }
        bytes += pin.payloadBytes;
        if (!Number.isSafeInteger(bytes) || bytes > MAX_OWNER_BYTES) {
            return false;
        }
    }
    return true;
}
