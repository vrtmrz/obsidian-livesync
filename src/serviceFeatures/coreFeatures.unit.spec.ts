import { MemoryValueStore } from "@vrtmrz/value-store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceContext } from "@vrtmrz/livesync-commonlib/context";
import { LiveSyncBaseCore, type LiveSyncCoreFeatureViews } from "@/LiveSyncBaseCore";
import { createLiveSyncBrowserServiceHub } from "@/apps/browser/createLiveSyncBrowserServiceHub";
import { initialiseServiceModulesFSAPI } from "@/apps/webapp/serviceModules/FSAPIServiceModules";
import { AbstractModule } from "@/modules/AbstractModule";
import { createReplicationFeature } from "./replication";
import { useBasicCommandsFeature } from "./basicCommands";
import type { ReplicationSchedulingViews } from "./replicationScheduling";
import type { ReflectionRecoveryView } from "./replication/reflectionRecoveryState";

vi.mock("./replication", () => ({ createReplicationFeature: vi.fn() }));
vi.mock("./basicCommands", () => ({ useBasicCommandsFeature: vi.fn() }));

function createRecoveryView(): ReflectionRecoveryView {
    return {
        list: () => [],
        retry: async () => {},
        reconcile: async () => {},
        onChanged: () => () => {},
    };
}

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
        const recovery = createRecoveryView();
        const register = vi.fn(() => {
            order.push("replication handlers");
        });
        vi.mocked(createReplicationFeature).mockImplementation(() => {
            order.push("prepare recovery view");
            return { recovery, register };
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

        return { order, hub, holder, register, scheduling, schedulingViews, recovery, construct };
    }

    it("prepares recovery before the shared hook and registers late handlers after add-ons, before binding", () => {
        const fixture = createFixture();
        const core = fixture.construct();

        expect(fixture.order).toEqual([
            "prepare recovery view",
            "shared features",
            "host features",
            "add-ons",
            "replication handlers",
            "basic commands",
            "bind modules",
        ]);
        expect(fixture.holder.hookThis).toBe(core);
        expect(fixture.holder.hostCore).toBe(core);
        expect(fixture.holder.hostViews?.reflectionRecovery).toBe(fixture.recovery);
        expect(fixture.holder.hostViews?.replicationScheduling).toBe(fixture.scheduling);
        expect(fixture.holder.hostViews?.readPendingContinuousStart).toBe(
            fixture.schedulingViews.readPendingContinuousStart
        );
        expect(createReplicationFeature).toHaveBeenCalledOnce();
        const preparedHost = vi.mocked(createReplicationFeature).mock.calls[0][0];
        expect(preparedHost).not.toBe(core);
        expect(preparedHost.services).toBe(fixture.hub);
        expect(preparedHost.serviceModules).toBe(fixture.holder.serviceModules);
        expect(vi.mocked(useBasicCommandsFeature).mock.calls[0][0]).toBe(preparedHost);
    });

    it("leaves late handlers unregistered and modules unbound when host composition throws", () => {
        const failure = new Error("host composition failed");
        const fixture = createFixture({ hostFailure: failure });

        expect(() => fixture.construct()).toThrow(failure);

        expect(fixture.order).toEqual(["prepare recovery view", "shared features", "host features"]);
        expect(fixture.register).not.toHaveBeenCalled();
        expect(useBasicCommandsFeature).not.toHaveBeenCalled();
    });

    it("leaves late handlers unregistered and modules unbound when add-on registration throws", () => {
        const failure = new Error("add-on registration failed");
        const fixture = createFixture({ addOnFailure: failure });

        expect(() => fixture.construct()).toThrow(failure);

        expect(fixture.order).toEqual(["prepare recovery view", "shared features", "host features", "add-ons"]);
        expect(fixture.register).not.toHaveBeenCalled();
        expect(useBasicCommandsFeature).not.toHaveBeenCalled();
    });
});
