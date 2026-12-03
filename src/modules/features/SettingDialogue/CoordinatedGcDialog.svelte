<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { $msg as translate } from "@/common/translation";
    import DialogHeader from "@/modules/services/LiveSyncUI/components/DialogHeader.svelte";
    import type { GuestDialogProps } from "@/modules/services/LiveSyncUI/svelteDialog";
    import {
        createCoordinatedGcDialog,
        type CoordinatedGcDialogOptions,
        type CoordinatedGcDialogState,
    } from "./coordinatedGcDialog";
    import { coordinatedGcBlockerDescription } from "./coordinatedGcDialogMessages";

    const { setResult, getInitialData }: GuestDialogProps<"close", CoordinatedGcDialogOptions> = $props();
    let dialogState = $state.raw<CoordinatedGcDialogState>({ busy: true });
    let controller = $state.raw<ReturnType<typeof createCoordinatedGcDialog>>();
    const view = $derived(dialogState.view);

    onMount(() => {
        const options = getInitialData?.();
        if (!options) {
            dialogState = {
                busy: false,
                error: translate("The current collection status could not be read. Check the connection, then refresh."),
            };
            return;
        }
        controller = createCoordinatedGcDialog(options, (next) => {
            dialogState = next;
        });
        void controller.refresh();
    });

    onDestroy(() => controller?.close());

    function close() {
        controller?.close();
        setResult("close");
    }

    function formatStarted(timestamp: number): string {
        const started = new Date(timestamp);
        return Number.isFinite(started.getTime()) ? started.toLocaleString() : translate("Not recorded");
    }
</script>

<DialogHeader title={translate("Coordinated GC")} />
<div class="coordinated-gc-dialog">
    {#if dialogState.message}
        <p role="status"><strong>{dialogState.message}</strong></p>
    {/if}
    {#if dialogState.error}
        <p class="error-message" role="alert">{dialogState.error}</p>
    {/if}
    {#if dialogState.busy && !view}
        <p role="status">{translate("Checking collection status…")}</p>
    {/if}

    {#if view?.kind === "locked"}
        <p>{translate("Collection ${STATE} since ${STARTED} (owner ${OWNER}).", {
            STATE: view.control.state,
            STARTED: formatStarted(view.control.started),
            OWNER: view.control.owner,
        })}</p>
        {#if view.canResume || view.canCancel}
            <div class="dialog-actions">
                {#if view.canResume}
                    <button type="button" disabled={dialogState.busy} onclick={() => void controller?.resume()}>
                        {translate("Resume previous collection")}
                    </button>
                {/if}
                {#if view.canCancel}
                    <button type="button" class="mod-warning" disabled={dialogState.busy} onclick={() => void controller?.cancel()}>
                        {translate("Cancel previous collection")}
                    </button>
                {/if}
            </div>
        {:else if view.control.state === "manual-recovery"}
            <p>{translate("This collection needs manual recovery on the owning device.")}</p>
        {:else}
            <p>{translate("Open Maintenance on the owning device to continue this collection.")}</p>
        {/if}
    {:else if view?.kind === "review"}
        {@const { review, summary } = view}
        {#if review.kind === "blocked"}
            <p>{translate("Collection is on hold for this review.")}</p>
        {:else if review.kind === "provisional"}
            <p>{translate("This is a provisional review. Some pending changes could not be checked.")}</p>
        {:else if review.candidateCount === 0}
            <p>{translate("No candidate Chunks were found. No remote data was changed.")}</p>
        {/if}

        {#if review.diagnostics.coverage.enumerationComplete}
            <p>{translate(
                "Chunks selected for deletion in this bounded batch: ${COUNT} of at most ${LIMIT}. Current live Chunks: ${LIVE}. Intended survivors after this batch: ${SURVIVORS}.",
                {
                    COUNT: String(summary.candidateCount),
                    LIMIT: String(summary.candidateLimit),
                    LIVE: String(summary.liveChunkCount),
                    SURVIVORS: String(summary.intendedSurvivorCount),
                }
            )}</p>
            {#if review.deferredCandidateCount > 0}
                <p>{translate("${COUNT} additional candidates are deferred to later bounded reviews.", {
                    COUNT: String(review.deferredCandidateCount),
                })}</p>
            {/if}
        {:else if review.counts.live > 0}
            <p>{translate("At least ${COUNT} live Chunks were inspected; the remote enumeration is incomplete.", {
                COUNT: String(review.counts.live),
            })}</p>
        {/if}

        {#if review.blockers.length > 0}
            <ul>
                {#each review.blockers as blocker}
                    <li>{coordinatedGcBlockerDescription(blocker)}</li>
                {/each}
            </ul>
        {/if}
        {#if view.canRelease}
            <p>{translate(
                "Recovery copies may remain until every enrolled device has acknowledged this collection. Synchronise the participating devices, then finish recovery when their acknowledgements are recorded."
            )}</p>
        {/if}
        {#if summary.canEnableRemoteGc}
            <p>{translate(
                "This remote has not enabled coordinated Garbage Collection. Enabling it declares the existing verified device roster for future collection reviews. Joined devices publish generation-zero (G0) summaries the next time they sync."
            )}</p>
        {/if}

        <div class="dialog-actions">
            {#if summary.runnable}
                <button type="button" class="mod-warning" disabled={dialogState.busy} onclick={() => void controller?.collect()}>
                    {translate("Collect unused Chunks")}
                </button>
            {/if}
            {#if summary.canEnableRemoteGc}
                <button type="button" disabled={dialogState.busy} onclick={() => void controller?.enrol()}>
                    {translate("Enable Coordinated GC for this remote")}
                </button>
            {/if}
            {#if view.canRelease}
                <button type="button" disabled={dialogState.busy} onclick={() => void controller?.release()}>
                    {translate("Finish collection recovery")}
                </button>
            {/if}
        </div>
    {/if}

    {#if view?.kind === "review" || view?.kind === "unavailable"}
        <p>{translate("Clearing this device's history Pins withdraws them on the next Pin exchange. Other devices keep their Pins.")}</p>
        <div class="dialog-actions">
            <button type="button" class="mod-warning" disabled={dialogState.busy} onclick={() => void controller?.clearPins()}>
                {translate("Clear this device's history Pins")}
            </button>
        </div>
    {/if}

    <div class="dialog-controls">
        <button type="button" disabled={dialogState.busy || !controller} onclick={() => void controller?.refresh()}>
            {translate("Refresh")}
        </button>
        <button type="button" onclick={close}>{translate("Close")}</button>
    </div>
</div>

<style>
    .dialog-actions,
    .dialog-controls {
        display: flex;
        flex-wrap: wrap;
        gap: var(--size-4-2);
    }

    .dialog-controls {
        justify-content: flex-end;
        margin-top: var(--size-4-4);
    }

    .error-message {
        color: var(--text-error);
    }
</style>
