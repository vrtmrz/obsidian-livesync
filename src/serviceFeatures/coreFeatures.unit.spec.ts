import { MemoryValueStore } from "@vrtmrz/value-store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceContext } from "@vrtmrz/livesync-commonlib/context";
import { LiveSyncBaseCore, type LiveSyncCoreFeatureViews } from "@/LiveSyncBaseCore";
import { createLiveSyncBrowserServiceHub } from "@/apps/browser/createLiveSyncBrowserServiceHub";
import { initialiseServiceModulesFSAPI } from "@/apps/webapp/serviceModules/FSAPIServiceModules";
import { AbstractModule } from "@/modules/AbstractModule";
import { useReplicationFeature } from "./replication";
import { useBasicCommandsFeature } from "./basicCommands";
import type { ReplicationSchedulingViews } from "./replicationScheduling";

vi.mock("./replication", () => ({ useReplicationFeature: vi.fn() }));
vi.mock("./basicCommands", () => ({ useBasicCommandsFeature: vi.fn() }));

type CoreFixtureOptions = {
    readonly hostFailure?: Error;
    readonly addOnFailure?: Error;
};

describe("core feature composition", () => {
    beforeEach(() => vi.resetAllMocks());

    function createFixture(options: CoreFixtureOptions = {}) {
        const order: string[] = [];
        const scheduling: ReplicationSchedulingViews["replicationScheduling"] = {
            setExternalPollingMode: vi.fn(),
            markInitialOneShotSatisfied: vi.fn(),
        };
        const schedulingViews: ReplicationSchedulingViews = {
            replicationScheduling: scheduling,
            readPendingContinuousStart: vi.fn(() => undefined),
        };
        vi.mocked(useReplicationFeature).mockImplementation(() => {
            order.push("replication handlers");
        });
        vi.mocked(useBasicCommandsFeature).mockImplementation(() => {
            order.push("basic commands");
        });

        const hub = createLiveSyncBrowserServiceHub<ServiceContext>({
            deviceValues: new MemoryValueStore(),
            getSystemVaultName: () => "core-composition-vault",
        });
        const rootHandle = { kind: "directory", name: "core-composition-vault" } as FileSystemDirectoryHandle;
        const holder: {
            serviceModules?: ReturnType<typeof initialiseServiceModulesFSAPI>;
            hookThis?: unknown;
            hostCore?: LiveSyncBaseCore<ServiceContext, never>;
            hostViews?: LiveSyncCoreFeatureViews;
        } = {};

        class RecordingModule extends AbstractModule<LiveSyncBaseCore<ServiceContext, never>> {
            override onBindFunction(): void {
                order.push("bind modules");
            }
        }

        class TestCore extends LiveSyncBaseCore<ServiceContext, never> {
            override initialiseServiceFeatures(): ReplicationSchedulingViews {
                order.push("shared features");
                holder.hookThis = this;
                return schedulingViews;
            }
        }

        const construct = () =>
            new TestCore(
                hub,
                (_core, serviceHub) => {
                    holder.serviceModules = initialiseServiceModulesFSAPI(rootHandle, _core, serviceHub);
                    order.push("construct service modules");
                    return holder.serviceModules;
                },
                (core) => [new RecordingModule(core)],
                () => {
                    order.push("add-ons");
                    if (options.addOnFailure) throw options.addOnFailure;
                    return [];
                },
                (core, views) => {
                    order.push("host features");
                    holder.hostCore = core;
                    holder.hostViews = views;
                    if (options.hostFailure) throw options.hostFailure;
                }
            );

        return { order, hub, holder, scheduling, schedulingViews, construct };
    }

    it("prepares recovery before the shared hook and registers late handlers after add-ons, before binding", () => {
        const fixture = createFixture();
        const core = fixture.construct();

        expect(fixture.order).toEqual([
            "construct service modules",
            "shared features",
            "host features",
            "add-ons",
            "replication handlers",
            "basic commands",
            "bind modules",
        ]);
        expect(fixture.holder.hookThis).toBe(core);
        expect(fixture.holder.hostCore).toBe(core);
        expect(fixture.holder.hostViews?.reflectionRecovery).toBe(
            core.serviceModules.replicateResultProcessor.recovery
        );
        expect(fixture.holder.hostViews?.replicationScheduling).toBe(fixture.scheduling);
        expect(fixture.holder.hostViews?.readPendingContinuousStart).toBe(
            fixture.schedulingViews.readPendingContinuousStart
        );
        expect(useReplicationFeature).toHaveBeenCalledOnce();
        const preparedHost = vi.mocked(useReplicationFeature).mock.calls[0][0];
        expect(preparedHost).not.toBe(core);
        expect(preparedHost.services.replication).toBe(fixture.hub.replication);
        expect(preparedHost.services).not.toHaveProperty("keyValueDB");
        expect(preparedHost.services).not.toHaveProperty("conflict");
        expect(preparedHost.serviceModules.replicateResultProcessor).toBe(
            fixture.holder.serviceModules?.replicateResultProcessor
        );
        expect(Object.keys(preparedHost.serviceModules).sort()).toEqual(["rebuilder", "replicateResultProcessor"]);
        const commands = vi.mocked(useBasicCommandsFeature).mock.calls[0][0];
        expect(commands.serviceModules).toEqual({ storageAccess: core.serviceModules.storageAccess });
    });

    it("leaves late handlers unregistered and modules unbound when host composition throws", () => {
        const failure = new Error("host composition failed");
        const fixture = createFixture({ hostFailure: failure });

        expect(() => fixture.construct()).toThrow(failure);

        expect(fixture.order).toEqual(["construct service modules", "shared features", "host features"]);
        expect(useReplicationFeature).not.toHaveBeenCalled();
        expect(useBasicCommandsFeature).not.toHaveBeenCalled();
    });

    it("leaves late handlers unregistered and modules unbound when add-on registration throws", () => {
        const failure = new Error("add-on registration failed");
        const fixture = createFixture({ addOnFailure: failure });

        expect(() => fixture.construct()).toThrow(failure);

        expect(fixture.order).toEqual(["construct service modules", "shared features", "host features", "add-ons"]);
        expect(useReplicationFeature).not.toHaveBeenCalled();
        expect(useBasicCommandsFeature).not.toHaveBeenCalled();
    });
});
