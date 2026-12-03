import { computeFileContentHash } from "@vrtmrz/livesync-commonlib/hashing";
import { DEFAULT_SETTINGS } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { DeviceSyncSummaryEvidence } from "@vrtmrz/livesync-commonlib/replication";
import type { FileReflectionProvenanceStoreFactory } from "@/serviceModules/FileReflectionProvenance";
import type { PreparedDeviceObservations } from "./index";
import type { LocalObservationSequence } from "./deviceObservationIndex";

export type HistoryPinAnchor = DeviceSyncSummaryEvidence["anchors"][number];

export interface HistoryPin {
    readonly sequence: number;
    readonly capturedAt: number;
    readonly anchors: readonly HistoryPinAnchor[];
}

export interface HistoryPinSettings {
    readonly intervalMinutes: 10 | 60;
    readonly maxPins: number;
}

export interface HistoryPinDirectoryEntry {
    readonly sequence: number;
    readonly capturedAt: number;
}

export interface HistoryPinDirectory {
    readonly pins: readonly HistoryPinDirectoryEntry[];
    load(sequence: number): Promise<HistoryPin | undefined>;
}

export interface HistoryPinStore {
    capture(
        view: PreparedDeviceObservations,
        settings: HistoryPinSettings,
        now: number,
        check: () => void
    ): Promise<void>;
    directory(now: number): Promise<HistoryPinDirectory>;
    list(now: number): Promise<readonly HistoryPin[]>;
    clear(): Promise<void>;
}

export const DEFAULT_HISTORY_PIN_SETTINGS: Readonly<HistoryPinSettings> = {
    intervalMinutes: DEFAULT_SETTINGS.gcHistoryPinIntervalMinutes,
    maxPins: DEFAULT_SETTINGS.gcHistoryPinMaxCount,
};
export const HISTORY_PIN_MAX_AGE_MS = 32 * 24 * 60 * 60 * 1000;

const STORE_KIND = "gc-history-pins-v1";
const STATE_KEY = "state";
const PIN_KEY_PREFIX = "pin:";
const PIN_KEY_WIDTH = 16;
const SIX_HOUR_MS = 6 * 60 * 60 * 1000;
const FOUR_DAY_MS = 4 * 24 * 60 * 60 * 1000;

type PinState = {
    version: 1;
    nextSequence: number;
    pins: HistoryPinDirectoryEntry[];
    maxPins?: number;
    lastCapturedAt?: number;
    lastObservedThrough?: LocalObservationSequence;
    lastHeadFingerprint?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSequence(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isTime(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value);
}

function isCursor(value: unknown): value is LocalObservationSequence {
    return typeof value === "string"
        ? value.length > 0
        : typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseScope(scope: string): { databaseId: string; value: string } {
    let parsed: unknown;
    try {
        parsed = JSON.parse(scope);
    } catch {
        throw new Error("History Pin scope must identify a database, remote, and device");
    }
    if (
        !Array.isArray(parsed) ||
        parsed.length !== 3 ||
        !parsed.every((part) => typeof part === "string" && part.length > 0)
    ) {
        throw new Error("History Pin scope must identify a database, remote, and device");
    }
    const [databaseId, remoteId, deviceId] = parsed as [string, string, string];
    return { databaseId, value: JSON.stringify([databaseId, remoteId, deviceId]) };
}

function validateSettings(settings: HistoryPinSettings): { intervalMs: number; maxPins: number } {
    if (settings.intervalMinutes !== 10 && settings.intervalMinutes !== 60) {
        throw new Error("History Pin interval must be 10 or 60 minutes");
    }
    if (!Number.isSafeInteger(settings.maxPins)) {
        throw new Error("History Pin limit must be a safe integer");
    }
    return { intervalMs: settings.intervalMinutes * 60_000, maxPins: Math.max(0, settings.maxPins) };
}

function validateEntry(value: unknown): HistoryPinDirectoryEntry {
    if (!isRecord(value) || !isSequence(value.sequence) || !isTime(value.capturedAt)) {
        throw new Error("Invalid local History Pin catalogue entry");
    }
    return { sequence: value.sequence, capturedAt: value.capturedAt };
}

function emptyState(): PinState {
    return { version: 1, nextSequence: 1, pins: [] };
}

function readState(value: unknown): PinState {
    if (value === undefined) {
        return emptyState();
    }
    if (!isRecord(value) || value.version !== 1 || !isSequence(value.nextSequence) || !Array.isArray(value.pins)) {
        throw new Error("Invalid local History Pin state");
    }
    const pins = value.pins.map(validateEntry);
    for (let index = 0; index < pins.length; index++) {
        if (
            pins[index].sequence >= value.nextSequence ||
            (index > 0 && pins[index - 1].sequence >= pins[index].sequence)
        ) {
            throw new Error("Invalid local History Pin sequence order");
        }
    }
    if (
        value.maxPins !== undefined &&
        (typeof value.maxPins !== "number" || !Number.isSafeInteger(value.maxPins) || value.maxPins < 0)
    ) {
        throw new Error("Invalid local History Pin limit");
    }
    if (value.lastCapturedAt !== undefined && !isTime(value.lastCapturedAt)) {
        throw new Error("Invalid local History Pin capture time");
    }
    if (value.lastObservedThrough !== undefined && !isCursor(value.lastObservedThrough)) {
        throw new Error("Invalid local History Pin observation cursor");
    }
    if (
        value.lastHeadFingerprint !== undefined &&
        (typeof value.lastHeadFingerprint !== "string" || !/^sha256:[0-9a-f]{64}$/.test(value.lastHeadFingerprint))
    ) {
        throw new Error("Invalid local History Pin head fingerprint");
    }
    return value as unknown as PinState;
}

function copyAnchor(anchor: HistoryPinAnchor): HistoryPinAnchor {
    return anchor.chunkIds === undefined
        ? { id: anchor.id, rev: anchor.rev }
        : { id: anchor.id, rev: anchor.rev, chunkIds: [...anchor.chunkIds] };
}

function parsePin(value: unknown, expected: HistoryPinDirectoryEntry): HistoryPin {
    if (!isRecord(value) || !isSequence(value.sequence) || !isTime(value.capturedAt) || !Array.isArray(value.anchors)) {
        throw new Error(`Invalid local History Pin ${expected.sequence}`);
    }
    if (value.sequence !== expected.sequence || value.capturedAt !== expected.capturedAt) {
        throw new Error(`Local History Pin ${expected.sequence} does not match its catalogue entry`);
    }
    const anchors = value.anchors.map((anchor): HistoryPinAnchor => {
        if (
            !isRecord(anchor) ||
            typeof anchor.id !== "string" ||
            !anchor.id ||
            typeof anchor.rev !== "string" ||
            !anchor.rev
        ) {
            throw new Error(`Invalid local History Pin anchor in ${expected.sequence}`);
        }
        const head = { id: anchor.id, rev: anchor.rev };
        if (anchor.chunkIds === undefined) return head;
        if (
            !Array.isArray(anchor.chunkIds) ||
            !anchor.chunkIds.every((id) => typeof id === "string" && id.length > 0)
        ) {
            throw new Error(`Invalid local History Pin Chunk references in ${expected.sequence}`);
        }
        return { ...head, chunkIds: [...anchor.chunkIds] };
    });
    return { sequence: expected.sequence, capturedAt: expected.capturedAt, anchors };
}

function pinKey(sequence: number): string {
    return `${PIN_KEY_PREFIX}${String(sequence).padStart(PIN_KEY_WIDTH, "0")}`;
}

function sameCatalogue(left: readonly HistoryPinDirectoryEntry[], right: readonly HistoryPinDirectoryEntry[]): boolean {
    return (
        left.length === right.length &&
        left.every(
            (entry, index) => entry.sequence === right[index].sequence && entry.capturedAt === right[index].capturedAt
        )
    );
}

function compareText(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

async function fingerprintHeads(anchors: readonly HistoryPinAnchor[]): Promise<string> {
    const rows = anchors
        .map(({ id, rev }) => [id, rev] as const)
        .sort(
            ([leftId, leftRev], [rightId, rightRev]) => compareText(leftId, rightId) || compareText(leftRev, rightRev)
        );
    return await computeFileContentHash(new Blob([JSON.stringify(rows)]));
}

function sameHeads(left: readonly HistoryPinAnchor[], right: readonly HistoryPinAnchor[]): boolean {
    if (left.length !== right.length) {
        return false;
    }
    const byId = new Map(left.map((anchor) => [anchor.id, anchor.rev]));
    return right.every((anchor) => byId.get(anchor.id) === anchor.rev);
}

async function collectAnchors(
    view: PreparedDeviceObservations,
    previous: HistoryPin | undefined,
    check: () => void
): Promise<{ anchors: HistoryPinAnchor[]; changed: boolean }> {
    const previousById = new Map(previous?.anchors.map((anchor) => [anchor.id, anchor]) ?? []);
    const seen = new Set<string>();
    const anchors: HistoryPinAnchor[] = [];
    let changed = previous === undefined;

    for await (const observed of view.branchAnchors()) {
        check();
        if (!observed.id || !observed.rev || seen.has(observed.id)) {
            throw new Error("Invalid file provenance in History Pin observation");
        }
        seen.add(observed.id);
        const prior = previousById.get(observed.id);
        if (prior?.rev === observed.rev) {
            anchors.push(copyAnchor(prior));
            continue;
        }

        changed = true;
        check();
        const observation = await view.readDocument(observed.id);
        check();
        const exact =
            observation?.kind === "metadata" && observation.revisions.find((revision) => revision.rev === observed.rev);
        if (exact) {
            if (
                !Array.isArray(exact.chunkIds) ||
                !exact.chunkIds.every((id) => typeof id === "string" && id.length > 0)
            ) {
                throw new Error("Invalid indexed Chunk references for History Pin revision");
            }
            anchors.push({ id: observed.id, rev: observed.rev, chunkIds: [...new Set(exact.chunkIds)] });
        } else {
            anchors.push({ id: observed.id, rev: observed.rev });
        }
    }

    if (previous && seen.size !== previous.anchors.length) {
        changed = true;
    }
    return { anchors, changed };
}

function allocateQuotas(maxPins: number): [number, number, number] {
    const weights = [12, 12, 8];
    const exact = weights.map((weight) => (maxPins * weight) / 32);
    const quotas = exact.map(Math.floor);
    let remaining = maxPins - quotas.reduce((sum, quota) => sum + quota, 0);
    const order = exact
        .map((value, index) => ({ index, remainder: value - quotas[index] }))
        .sort((left, right) => right.remainder - left.remainder || left.index - right.index);
    for (const { index } of order) {
        if (remaining === 0) {
            break;
        }
        quotas[index]++;
        remaining--;
    }
    return quotas as [number, number, number];
}

function firstInRecentSlots(
    pins: readonly HistoryPinDirectoryEntry[],
    widthMs: number,
    slotCount: number,
    now: number
): HistoryPinDirectoryEntry[] {
    if (slotCount <= 0) {
        return [];
    }
    const currentSlot = Math.floor(now / widthMs);
    const firstSlot = currentSlot - slotCount + 1;
    const firstBySlot = new Map<number, HistoryPinDirectoryEntry>();
    for (const pin of pins) {
        const slot = Math.floor(pin.capturedAt / widthMs);
        if (slot < firstSlot || slot > currentSlot) {
            continue;
        }
        const previous = firstBySlot.get(slot);
        if (
            previous === undefined ||
            pin.capturedAt < previous.capturedAt ||
            (pin.capturedAt === previous.capturedAt && pin.sequence < previous.sequence)
        ) {
            firstBySlot.set(slot, pin);
        }
    }
    return [...firstBySlot.values()];
}

function selectRetainedPins(
    pins: readonly HistoryPinDirectoryEntry[],
    maxPins: number,
    now: number
): HistoryPinDirectoryEntry[] {
    if (maxPins <= 0) {
        return [];
    }
    const current = pins
        .filter((pin) => now - pin.capturedAt < HISTORY_PIN_MAX_AGE_MS)
        .sort((left, right) => right.sequence - left.sequence);
    const [recentQuota, sixHourQuota, fourDayQuota] = allocateQuotas(maxPins);
    const selected = new Map<number, HistoryPinDirectoryEntry>();
    for (const pin of current.slice(0, recentQuota)) {
        selected.set(pin.sequence, pin);
    }
    for (const pin of firstInRecentSlots(current, SIX_HOUR_MS, Math.min(sixHourQuota, 12), now)) {
        selected.set(pin.sequence, pin);
    }
    for (const pin of firstInRecentSlots(current, FOUR_DAY_MS, Math.min(fourDayQuota, 8), now)) {
        selected.set(pin.sequence, pin);
    }
    return [...selected.values()].sort((left, right) => left.sequence - right.sequence);
}

/** The caller serialises capture, directory, list, and clear for each scope. */
export function openHistoryPins(storage: FileReflectionProvenanceStoreFactory, scope: string): HistoryPinStore {
    const identity = parseScope(scope);
    const store = storage.openSimpleStore<unknown>(STORE_KIND);
    let keyPromise: Promise<{ prefix: string; state: string; pinPrefix: string }> | undefined;
    let recovered = false;
    let cleanupPending = false;

    async function keys() {
        keyPromise ??= computeFileContentHash(new Blob([identity.value])).then((digest) => {
            const prefix = `scope:${digest}:`;
            return { prefix, state: `${prefix}${STATE_KEY}`, pinPrefix: `${prefix}${PIN_KEY_PREFIX}` };
        });
        return await keyPromise;
    }

    async function loadState(key: string): Promise<PinState> {
        return readState(await store.get(key));
    }

    async function saveState(key: string, state: PinState): Promise<void> {
        await store.set(key, state);
    }

    async function removeUnlistedPins(
        prefix: string,
        pinPrefix: string,
        state: PinState,
        check: () => void = () => undefined
    ): Promise<void> {
        check();
        const known = new Set(state.pins.map((pin) => pinKey(pin.sequence)));
        const keys = await store.keys(prefix, `${prefix}\uffff`);
        check();
        for (const key of keys) {
            if (key.startsWith(pinPrefix) && !known.has(key.slice(prefix.length))) {
                check();
                await store.delete(key);
                check();
            }
        }
    }

    async function clean(prefix: string, pinPrefix: string, state: PinState, check: () => void = () => undefined) {
        cleanupPending = true;
        await removeUnlistedPins(prefix, pinPrefix, state, check);
        recovered = true;
        cleanupPending = false;
    }

    async function retain(
        stateKey: string,
        state: PinState,
        maxPins: number,
        now: number,
        check: () => void = () => undefined
    ): Promise<{ state: PinState; catalogueChanged: boolean }> {
        const pins = selectRetainedPins(state.pins, maxPins, now);
        const next: PinState = { ...state, maxPins, pins };
        const catalogueChanged = !sameCatalogue(pins, state.pins);
        if (catalogueChanged || state.maxPins !== maxPins) {
            check();
            await saveState(stateKey, next);
            check();
        }
        return { state: next, catalogueChanged };
    }

    async function readPin(pinPrefix: string, entry: HistoryPinDirectoryEntry): Promise<HistoryPin> {
        const value = await store.get(`${pinPrefix}${String(entry.sequence).padStart(PIN_KEY_WIDTH, "0")}`);
        if (value === undefined) {
            throw new Error(`History Pin ${entry.sequence} is missing from local storage`);
        }
        return parsePin(value, entry);
    }

    async function makeDirectory(now: number): Promise<HistoryPinDirectory> {
        if (!isTime(now)) {
            throw new Error("History Pin time must be a finite timestamp");
        }
        const { state: stateKey, pinPrefix } = await keys();
        const state = await loadState(stateKey);
        const eligible = state.pins.filter((pin) => now - pin.capturedAt < HISTORY_PIN_MAX_AGE_MS);
        const selected = state.maxPins === undefined ? eligible : selectRetainedPins(eligible, state.maxPins, now);
        const pins = selected.map((pin) => ({ ...pin }));
        const available = new Map(pins.map((pin) => [pin.sequence, pin]));
        return {
            pins,
            async load(sequence) {
                if (!isSequence(sequence)) {
                    return;
                }
                const entry = available.get(sequence);
                if (entry === undefined) {
                    return;
                }
                return await readPin(pinPrefix, entry);
            },
        };
    }

    return {
        async capture(view, settings, now, check) {
            check();
            if (!isTime(now)) {
                throw new Error("History Pin time must be a finite timestamp");
            }
            const { intervalMs, maxPins } = validateSettings(settings);
            if (view.databaseId !== identity.databaseId) {
                throw new Error("History Pin scope does not match the prepared local database");
            }
            if (!isCursor(view.through)) {
                throw new Error("History Pin requires a valid prepared observation cursor");
            }

            const { prefix, state: stateKey, pinPrefix } = await keys();
            check();
            let state = await loadState(stateKey);
            check();
            const retention = await retain(stateKey, state, maxPins, now, check);
            state = retention.state;
            check();
            if (!recovered || cleanupPending || retention.catalogueChanged) {
                await clean(prefix, pinPrefix, state, check);
            }
            check();
            if (maxPins <= 0) {
                return;
            }

            const latest = state.pins[state.pins.length - 1];
            const lastCapturedAt = state.lastCapturedAt ?? latest?.capturedAt;
            if (lastCapturedAt !== undefined && now - lastCapturedAt < intervalMs) {
                return;
            }
            if (state.lastHeadFingerprint !== undefined && view.through === state.lastObservedThrough) {
                return;
            }

            const previous = latest ? await readPin(pinPrefix, latest) : undefined;
            check();
            const { anchors, changed } = await collectAnchors(view, previous, check);
            check();
            const fingerprint = previous === undefined ? await fingerprintHeads(anchors) : undefined;
            check();
            if (
                (previous && !changed && sameHeads(previous.anchors, anchors)) ||
                (!previous && state.lastHeadFingerprint !== undefined && fingerprint === state.lastHeadFingerprint)
            ) {
                state = { ...state, lastObservedThrough: view.through };
                check();
                await saveState(stateKey, state);
                check();
                return;
            }

            const headFingerprint = fingerprint ?? (await fingerprintHeads(anchors));
            check();
            if (state.nextSequence >= Number.MAX_SAFE_INTEGER) {
                throw new Error("History Pin sequence limit has been reached");
            }
            const sequence = state.nextSequence;
            state = { ...state, nextSequence: sequence + 1 };
            check();
            await saveState(stateKey, state);
            check();

            const pin: HistoryPin = { sequence, capturedAt: now, anchors };
            cleanupPending = true;
            await store.set(`${pinPrefix}${String(sequence).padStart(PIN_KEY_WIDTH, "0")}`, pin);
            check();

            const retained = selectRetainedPins([...state.pins, { sequence, capturedAt: now }], maxPins, now);
            state = {
                ...state,
                maxPins,
                pins: retained,
                lastCapturedAt: now,
                lastObservedThrough: view.through,
                lastHeadFingerprint: headFingerprint,
            };
            check();
            await saveState(stateKey, state);
            check();
            await clean(prefix, pinPrefix, state, check);
        },

        directory: makeDirectory,

        async list(now) {
            const directory = await makeDirectory(now);
            const pins: HistoryPin[] = [];
            for (const entry of directory.pins) {
                const pin = await directory.load(entry.sequence);
                if (!pin) {
                    throw new Error(`History Pin ${entry.sequence} disappeared while listing`);
                }
                pins.push(pin);
            }
            return pins;
        },

        async clear() {
            const { prefix, state: stateKey, pinPrefix } = await keys();
            const state = await loadState(stateKey);
            const cleared: PinState = { ...state, pins: [] };
            await saveState(stateKey, cleared);
            await clean(prefix, pinPrefix, cleared);
        },
    };
}
