import { InjectableConflictService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableConflictService";
import { InjectableDatabaseEventService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableDatabaseEventService";
import { InjectableFileProcessingService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableFileProcessingService";
import { InjectableRemoteService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableRemoteService";
import { InjectableReplicationService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableReplicationService";
import { InjectableReplicatorService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableReplicatorService";
import { InjectableTestService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableTestService";
import { InjectableTweakValueService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableTweakValueService";
import type { ObsidianServiceContext } from "@/modules/services/ObsidianServiceContext";
import { KeyValueDBService } from "@vrtmrz/livesync-commonlib/compat/services/base/KeyValueDBService";
import type { IDBKeyValueDatabase } from "@/common/KeyValueDBv2";
import {
    ControlService,
    type ControlServiceDependencies,
    type StartupScanPolicy,
} from "@vrtmrz/livesync-commonlib/compat/services/base/ControlService";
import { reactiveSource } from "octagonal-wheels/dataobject/reactive";
import type { ReplicatorServiceDependencies } from "@vrtmrz/livesync-commonlib/compat/services/base/ReplicatorService";
import {
    REMOTE_COUCHDB,
    type ObsidianLiveSyncSettings,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { ContentReadResource } from "@vrtmrz/livesync-commonlib/replication";
import type {
    IReplicationService,
    ReflectionRecoveryCapability,
} from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import type { OfflineDeletionLimitReport } from "@vrtmrz/livesync-commonlib/compat/serviceFeatures/offlineScanner";
import { askToRecordOfflineDeletionsOnce } from "./offlineDeletionReview.ts";

type ActivityOptions = {
    label?: string;
};

type ObsidianReplicatorServiceDependencies = ReplicatorServiceDependencies & {
    isMobile: () => boolean;
};

type SleepPreferenceSettings = Pick<
    ObsidianLiveSyncSettings,
    "allowSleepDuringSynchronisation" | "allowSleepDuringSynchronisationOnDesktop"
>;

export function shouldAllowSleepDuringSynchronisation(settings: SleepPreferenceSettings, isMobile: boolean): boolean {
    return settings.allowSleepDuringSynchronisation || (!isMobile && settings.allowSleepDuringSynchronisationOnDesktop);
}

function withSleepPreference(dependencies: ObsidianReplicatorServiceDependencies): ReplicatorServiceDependencies {
    const activityRunner = dependencies.activityRunner;
    if (!activityRunner) return dependencies;
    return {
        ...dependencies,
        activityRunner: {
            async run<T>(task: () => T | PromiseLike<T>, options?: ActivityOptions): Promise<T> {
                const allowSleep = shouldAllowSleepDuringSynchronisation(
                    dependencies.settingService.currentSettings(),
                    dependencies.isMobile()
                );
                return allowSleep ? await task() : await activityRunner.run(task, options);
            },
        },
    };
}

export class ObsidianDatabaseEventService extends InjectableDatabaseEventService<ObsidianServiceContext> {}

// InjectableReplicatorService
export class ObsidianReplicatorService extends InjectableReplicatorService<ObsidianServiceContext> {
    readonly boundedLocalApplicationActivityCount = reactiveSource(0);

    constructor(context: ObsidianServiceContext, dependencies: ObsidianReplicatorServiceDependencies) {
        super(context, withSleepPreference(dependencies));
    }

    async runBoundedLocalApplicationActivity<T>(task: () => T | PromiseLike<T>, options?: ActivityOptions): Promise<T> {
        this.boundedLocalApplicationActivityCount.value++;
        try {
            return this.dependencies.activityRunner
                ? await this.dependencies.activityRunner.run(task, options)
                : await task();
        } finally {
            this.boundedLocalApplicationActivityCount.value--;
        }
    }
}
// InjectableFileProcessingService
export class ObsidianFileProcessingService extends InjectableFileProcessingService<ObsidianServiceContext> {}
// InjectableReplicationService
export class ObsidianReplicationService extends InjectableReplicationService<ObsidianServiceContext> {
    private readonly _reflectionRecovery: ReflectionRecoveryCapability = {
        canRetainFailedReflection: () => this.settingService.currentSettings().maxMTimeForReflectEvents <= 0,
        canRetryResource: (resource: ContentReadResource) => {
            const settings = this.settingService.currentSettings();
            return (
                settings.maxMTimeForReflectEvents <= 0 &&
                (resource === "local-database" || (settings.remoteType === REMOTE_COUCHDB && settings.readChunksOnline))
            );
        },
    };

    /** Expose this host's recovery predicates as one capability. */
    override get reflectionRecovery(): ReflectionRecoveryCapability {
        return this._reflectionRecovery;
    }
}
// InjectableRemoteService
export class ObsidianRemoteService extends InjectableRemoteService<ObsidianServiceContext> {}
// InjectableConflictService
export class ObsidianConflictService extends InjectableConflictService<ObsidianServiceContext> {}
// InjectableTweakValueService
export class ObsidianTweakValueService extends InjectableTweakValueService<ObsidianServiceContext> {}
// InjectableTestService
export class ObsidianTestService extends InjectableTestService<ObsidianServiceContext> {}

export class ObsidianKeyValueDBService extends KeyValueDBService<ObsidianServiceContext, IDBKeyValueDatabase> {}

type ObsidianControlServiceDependencies = ControlServiceDependencies & {
    /** Replication port owned by the host composition for durable failure registration. */
    replicationService: IReplicationService;
};

export class ObsidianControlService extends ControlService<ObsidianServiceContext> {
    private readonly replication: IReplicationService;

    constructor(context: ObsidianServiceContext, dependencies: ObsidianControlServiceDependencies) {
        super(context, dependencies);
        this.replication = dependencies.replicationService;
    }

    /** Ordinary start-up honours the live content-check setting and awaits durable failure registration. */
    protected override getStartupScanPolicy(): StartupScanPolicy {
        const settings = this.services.settingService.currentSettings();
        return {
            strictContentCheck: settings.strictContentCheckOnStartup === true,
            ignoreSuspending: false,
            continueOnFileFailure: true,
            onReflectionFailed: async (target, error) => {
                await this.replication.onFileReflectionFailed(target, error);
            },
        };
    }

    /** A person decides in a dialogue whether to record the deletions which stopped the start-up scan. */
    protected override async reviewOfflineDeletionsAtStartup(report: OfflineDeletionLimitReport): Promise<boolean> {
        return await askToRecordOfflineDeletionsOnce(this.services.APIService.confirm, report);
    }
}
