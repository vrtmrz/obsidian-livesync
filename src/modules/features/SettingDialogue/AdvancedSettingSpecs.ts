import { $msg } from "@/common/translation";
import { ChunkAlgorithmNames } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { SettingSpecGroup } from "./SettingSpec.ts";

export type AdvancedSettingSpecContext = {
    isCouchDB: () => boolean;
    useCoordinatedGC: () => boolean;
};

/** Build the explicitly exposed standard controls for the existing Advanced page. */
export function createAdvancedSettingSpecGroups({
    isCouchDB,
    useCoordinatedGC,
}: AdvancedSettingSpecContext): readonly SettingSpecGroup[] {
    const isOnDemandFetchingDisabled = () => isCouchDB() && useCoordinatedGC();
    return [
        {
            heading: $msg("Memory cache"),
            items: [{ key: "hashCacheMaxCount", control: { type: "number", min: 10 } }],
        },
        {
            heading: $msg("Local Database Tweak"),
            items: [
                {
                    key: "chunkSplitterVersion",
                    control: { type: "dropdown", options: () => ChunkAlgorithmNames },
                },
                { key: "customChunkSize", control: { type: "number", min: 0, allowZero: true } },
                { key: "strictContentCheckOnStartup", control: { type: "toggle" } },
            ],
        },
        {
            heading: $msg("Transfer Tweak"),
            items: [
                {
                    key: "readChunksOnline",
                    control: { type: "toggle" },
                    visible: isCouchDB,
                    disabled: isOnDemandFetchingDisabled,
                },
                { key: "useOnlyLocalChunk", control: { type: "toggle" }, visible: isCouchDB },
                {
                    key: "concurrencyOfReadChunksOnline",
                    control: { type: "number", min: 10 },
                    visible: isCouchDB,
                    disabled: isOnDemandFetchingDisabled,
                },
                {
                    key: "minimumIntervalOfReadChunksOnline",
                    control: { type: "number", min: 10 },
                    visible: isCouchDB,
                    disabled: isOnDemandFetchingDisabled,
                },
                { key: "autoAcceptCompatibleTweak", control: { type: "toggle", defaultValue: true } },
            ],
        },
        {
            heading: "Remote Database Tweak",
            items: [{ key: "enableCompression", control: { type: "toggle" } }],
        },
    ];
}
