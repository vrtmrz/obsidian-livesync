import type { ServiceModules as CommonServiceModules } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { IServiceHub } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import type { ReplicateResultProcessor } from "./serviceModules/replication/ReplicateResultProcessor";

/** Hosts which apply received changes own one processor alongside their file operations. */
export interface ServiceModules extends CommonServiceModules {
    readonly replicateResultProcessor: ReplicateResultProcessor;
}

export interface LiveSyncHost {
    services: IServiceHub;
    serviceModules: ServiceModules;
}
