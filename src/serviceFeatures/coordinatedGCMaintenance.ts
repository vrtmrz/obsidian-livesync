import {
    assertCouchDBGCRemoteAccepted,
    createGCPinCodecForSettings,
    enrolGCDevice,
    GCLockConflictError,
    GCRemoteMismatchError,
    GCSettingsIncompatibleError,
    physicalDatabaseId,
    readCouchDBGCControl,
    readCouchDBGCRemoteId,
    readLocalGCPosition,
    rejoinGCDevice,
    removeGCDevice,
    throwIfAborted,
    verifyCouchDBGCAcceptance,
    type ActiveReplicatorContext,
    type CouchDBGCControl,
    type CouchDBGCSettings,
    type GCCollectionRequest,
    type GCCollectionResult,
    type GCCollectorContext,
    type GCControlExpectation,
    type GCDeviceIdentity,
} from "@vrtmrz/livesync-commonlib/replication";
import { REMOTE_COUCHDB, type RemoteDBSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { LOG_LEVEL_VERBOSE, Logger } from "@vrtmrz/livesync-commonlib/compat/common/logger";

type Settings = CouchDBGCSettings & { useCoordinatedGC: boolean } & Parameters<typeof createGCPinCodecForSettings>[0];
type Connection = Parameters<typeof verifyCouchDBGCAcceptance>[0];
type LocalDatabase = NonNullable<Parameters<typeof verifyCouchDBGCAcceptance>[2]>;
type LocalMemberIdentity = GCDeviceIdentity & Pick<ActiveReplicatorContext, "configurationIdentity">;

/** The physical device and remote revision the caller reviewed. */
export type ObservedGCTarget = LocalMemberIdentity & {
    readonly remoteId: string;
    readonly expectedControl: GCControlExpectation;
};

type CatchUpTarget = { remoteId: string; member: GCDeviceIdentity } &
    ({ expectedControlRev: string } | { completedGeneration: number });

/** The reserved host resources used by a single maintenance operation. */
export type MaintenanceTarget = {
    configurationIdentity: string;
    settings: Settings;
    local: LocalDatabase;
    deviceId: string;
    signal: AbortSignal;
    openConnection(overrides?: CouchDBGCSettings): Promise<Connection>;
    getSalt: Parameters<typeof createGCPinCodecForSettings>[1];
    pauseP2P: GCCollectorContext["pauseP2P"];
    stopLocalTransfers: GCCollectorContext["stopLocalTransfers"];
    applyCatchUp(request: CatchUpTarget): Promise<number>;
    log?: GCCollectorContext["log"];
    runCollection(request: GCCollectionRequest): Promise<GCCollectionResult>;
};

type WithMaintenanceTarget = <T>(work: (target: MaintenanceTarget) => Promise<T>) => Promise<T>;
type SelectedTarget = MaintenanceTarget & { member: GCDeviceIdentity };

const INSPECTION_SETTINGS = { useCoordinatedGC: true, readChunksOnline: false, useEden: false };
const TARGET_CHANGED = "The Coordinated GC target changed. Please refresh the status and confirm again.";
const STATUS_CHANGED = "The Coordinated GC status changed. Please refresh and try again.";
const membershipOperations = { enrol: enrolGCDevice, rejoin: rejoinGCDevice };

function sameDevice(left: GCDeviceIdentity, right: GCDeviceIdentity): boolean {
    return left.deviceId === right.deviceId && left.databaseId === right.databaseId;
}

function describeControl(control: CouchDBGCControl | undefined): GCControlExpectation {
    if (!control) {
        return { exists: false };
    }
    if (control.state === "open") {
        return { exists: true, rev: control._rev };
    }
    return { exists: true, rev: control._rev, runId: control.runId };
}

async function readCompatibility(connection: Connection, settings: Settings, remoteId: string | undefined) {
    if (remoteId === undefined) {
        return undefined;
    }
    try {
        await assertCouchDBGCRemoteAccepted(connection.db, remoteId, settings);
    } catch (error) {
        if (error instanceof GCSettingsIncompatibleError && error.reason) {
            return error;
        }
        throw error;
    }
}

async function inspect(connection: Connection, target: SelectedTarget) {
    const { member, settings, signal } = target;
    // Read the identity before its control record so a replacement cannot authorise writes.
    const remoteId = await readCouchDBGCRemoteId(connection.db);
    const control = await readCouchDBGCControl(connection.db);
    const incompatibility = await readCompatibility(connection, settings, remoteId);
    throwIfAborted(signal);
    const observed = remoteId === undefined ? undefined : {
        ...member,
        configurationIdentity: target.configurationIdentity,
        remoteId,
        expectedControl: describeControl(control),
    };
    return { observed, control, incompatibility };
}

async function readStatus(connection: Connection, target: SelectedTarget) {
    const { member, local, settings, signal } = target;
    const { observed, control, incompatibility } = await inspect(connection, target);
    const position = await readLocalGCPosition(local);
    throwIfAborted(signal);
    const registration = control?.members.find(({ deviceId }) => deviceId === member.deviceId);
    const enrolled = registration !== undefined && sameDevice(registration, member);
    return {
        remoteId: observed?.remoteId,
        hasRemoteMilestone: observed !== undefined,
        isSetUp: control !== undefined,
        remoteGeneration: control?.completedGeneration,
        lockState: control?.state,
        memberCount: control?.members.length ?? 0,
        enrolled,
        rejoinRequired: registration !== undefined && !enrolled,
        ownedUnfinishedRun: !!control && control.state !== "open" && sameDevice(control.owner, member),
        lastAppliedGC: position?.lastAppliedGC ?? 0,
        applyingGeneration: position?.applyingGeneration,
        activeRun: position?.activeRun !== undefined,
        useCoordinatedGC: settings.useCoordinatedGC,
        readChunksOnline: settings.readChunksOnline === true,
        useEden: settings.useEden === true,
        guidance: incompatibility ? [incompatibility.message] : [],
        target: observed,
    };
}

/** The reviewed membership and generation used by maintenance clients. */
export type CoordinatedGCStatus = Awaited<ReturnType<typeof readStatus>>;

function logMaintenanceFailure(error: unknown, log: MaintenanceTarget["log"]): void {
    try {
        (log ?? Logger)(error, LOG_LEVEL_VERBOSE);
    } catch {
        // Diagnostics must preserve the operation's result or error.
    }
}

async function withConnection<T>(
    target: SelectedTarget,
    work: (connection: Connection) => Promise<T>,
    overrides?: CouchDBGCSettings
): Promise<T> {
    const connection = await target.openConnection(overrides);
    try {
        throwIfAborted(target.signal);
        return await work(connection);
    } finally {
        try {
            await connection.close();
        } catch (error) {
            logMaintenanceFailure(error, target.log);
        }
    }
}

function collectionRequest(target: SelectedTarget, { remoteId, expectedControl }: ObservedGCTarget, connection: Connection) {
    const { member, local, settings, getSalt, signal, log, stopLocalTransfers, pauseP2P } = target;
    return {
        ...settings,
        remote: connection.db,
        remoteId,
        expectedControl,
        local,
        member,
        encrypted: settings.encrypt,
        log,
        pinCodec: createGCPinCodecForSettings(settings, getSalt),
        signal,
        stopLocalTransfers,
        pauseP2P,
    } satisfies GCCollectionRequest;
}

/**
 * Operate on the physical device and reviewed remote through the host's reserved target.
 * @param withTarget - The owned session which supplies a ready database and an abort signal.
 * @returns Shared Coordinated GC and member-management operations.
 */
export function createCoordinatedGCMaintenance(withTarget: WithMaintenanceTarget) {
    function select<T>(work: (target: SelectedTarget) => Promise<T>, expected?: ObservedGCTarget): Promise<T> {
        return withTarget(async (target) => {
            const member = {
                deviceId: target.deviceId,
                databaseId: await physicalDatabaseId(target.local),
            };
            throwIfAborted(target.signal);
            if (expected && (target.configurationIdentity !== expected.configurationIdentity || !sameDevice(member, expected))) {
                throw new GCRemoteMismatchError(TARGET_CHANGED);
            }
            return await work({ ...target, member });
        });
    }

    function changeMembership(operation: keyof typeof membershipOperations, expected: ObservedGCTarget): Promise<void> {
        return select((target) => withConnection(target, async (connection) => {
            const { local, settings, member, signal } = target;
            const { remoteId, expectedControl } = expected;
            await membershipOperations[operation](
                { remote: connection.db, remoteId, local, ...settings, expectedControl, signal }, member
            );
            // Bind the newly enrolled local database to the verified remote for later synchronisation.
            throwIfAborted(signal);
            const checked = await verifyCouchDBGCAcceptance(connection, settings, local, member.deviceId);
            throwIfAborted(signal);
            if (checked.gcRemoteId !== remoteId) {
                throw new GCRemoteMismatchError(TARGET_CHANGED);
            }
            await checked.bindGCPosition?.(signal);
        }), expected);
    }

    function requestCollection(expected: ObservedGCTarget, operation: "collect" | "resume") {
        const { expectedControl, remoteId } = expected;
        return select(async (target) => {
            if (!expectedControl.exists || (operation === "resume") !== (expectedControl.runId !== undefined)) {
                throw new GCLockConflictError(STATUS_CHANGED);
            }
            const result = await withConnection(target, (connection) =>
                target.runCollection(collectionRequest(target, expected, connection))
            );
            if (result.status === "skipped") {
                return result;
            }
            try {
                const applied = await target.applyCatchUp({ remoteId, member: target.member, completedGeneration: result.generation });
                return { ...result, appliedLocally: applied === result.generation };
            } catch (error) {
                logMaintenanceFailure(error, target.log);
                return { ...result, appliedLocally: false };
            }
        }, expected);
    }

    function catchUp(expected: ObservedGCTarget): Promise<number> {
        const { expectedControl, remoteId } = expected;
        return select((target) => {
            if (!expectedControl.exists || expectedControl.runId !== undefined) {
                throw new GCLockConflictError(STATUS_CHANGED);
            }
            return target.applyCatchUp({ remoteId, member: target.member, expectedControlRev: expectedControl.rev });
        }, expected);
    }

    return {
        checkStatus: () => select((target) => withConnection(target, (connection) => readStatus(connection, target), INSPECTION_SETTINGS)),
        enrol: (expected: ObservedGCTarget) => changeMembership("enrol", expected),
        rejoin: (expected: ObservedGCTarget) => changeMembership("rejoin", expected),
        collect: (expected: ObservedGCTarget) => requestCollection(expected, "collect"),
        resume: (expected: ObservedGCTarget) => requestCollection(expected, "resume"),
        catchUp,
        readMembership: () => select((target) => withConnection(target, async (connection) => {
            const { observed, control, incompatibility } = await inspect(connection, target);
            if (observed && control) {
                return { target: observed, control, settingsAllowChanges: incompatibility === undefined };
            }
        }, INSPECTION_SETTINGS)),
        removeMember: (expected: ObservedGCTarget, member: GCDeviceIdentity) => select((target) =>
            withConnection(target, (connection) => removeGCDevice({
                ...target.settings,
                remote: connection.db,
                local: target.local,
                remoteId: expected.remoteId,
                expectedControl: expected.expectedControl,
                signal: target.signal,
            }, member)), expected),
    };
}

/**
 * Allow read-only inspection regardless of the local GC opt-in and Chunk settings.
 * @param settings - The configured remote settings.
 * @returns A settings snapshot suitable for inspection.
 */
export function coordinatedGCInspectionSettings(settings: RemoteDBSettings): RemoteDBSettings {
    return settings.remoteType === REMOTE_COUCHDB ? { ...settings, ...INSPECTION_SETTINGS } : settings;
}
