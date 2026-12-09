<script lang="ts">
    import { onMount } from "svelte";
    import DialogHeader from "@/modules/services/LiveSyncUI/components/DialogHeader.svelte";
    import InfoNote from "@/modules/services/LiveSyncUI/components/InfoNote.svelte";
    import type { GuestDialogProps } from "@/modules/services/LiveSyncUI/svelteDialog";
    import { primaryOperation, runDialogueOperation, type DialogueAction } from "./dialogActions.ts";
    import type { CoordinatedGCStatus } from "@/serviceFeatures/coordinatedGCMaintenance.ts";
    import UserDecisions from "@/modules/services/LiveSyncUI/components/UserDecisions.svelte";
    import Decision from "@/modules/services/LiveSyncUI/components/Decision.svelte";
    import {
        closeOnLifecycleTransition, primaryAction, remoteStatus, statusGuidance,
        type CoordinatedGCDialogOptions,
    } from "./dialogView.ts";

    const { setResult, getInitialData = () => undefined }: GuestDialogProps<"close", CoordinatedGCDialogOptions> = $props();
    let options = $state.raw<CoordinatedGCDialogOptions>();
    let status = $state.raw<CoordinatedGCStatus>();
    let checking = $state(false);
    let working = $state(false);
    let message = $state("");
    let error = $state("");
    let disposed = false;
    const busy = $derived(checking || working);
    const primary = $derived(status && primaryAction(status));
    let initialNotice = $state<string>();

    onMount(() => {
        const operations = getInitialData();
        if (!operations) {
            error = "Coordinated GC status could not be loaded.";
            return;
        }
        options = operations;
        initialNotice = operations.initialNotice;
        const detachClose = closeOnLifecycleTransition(operations.closeSignal, setResult);
        if (!operations.closeSignal.aborted) {
            void refresh(operations);
        }
        return () => {
            disposed = true;
            detachClose();
        };
    });

    function reportFailure(cause: unknown) {
        const detail = cause instanceof Error ? cause.message : String(cause);
        error = `Coordinated GC could not complete this operation. ${detail}`;
    }

    async function refresh(operations: CoordinatedGCDialogOptions) {
        checking = true;
        try {
            status = await operations.checkStatus();
            initialNotice = undefined;
        } catch (cause) {
            status = undefined;
            reportFailure(cause);
        } finally {
            checking = false;
        }
    }

    async function run(action: DialogueAction) {
        if (!options || busy) {
            return;
        }
        const operations = options;
        working = true;
        message = "";
        error = "";
        try {
            await runDialogueOperation(action, operations, {
                reportSuccess: (result) => { message = result; },
                reportFailure,
                isDisposed: () => disposed,
                refresh: () => refresh(operations),
            });
        } finally {
            working = false;
        }
    }

    function refreshStatus() {
        if (options && !busy) {
            error = "";
            void refresh(options);
        }
    }

    function runPrimary() {
        const action = primary;
        const target = status?.target;
        if (!action || !target) {
            return;
        }
        void run(primaryOperation(action, target));
    }
</script>

<DialogHeader title="Coordinated garbage collection" />

<div class="coordinated-gc-dialog">
    <p>Reclaim unreferenced CouchDB Chunks while keeping files and conflict history readable across enrolled devices.</p>
    {#if initialNotice}
        <InfoNote message={initialNotice} />
    {/if}
    {#if error}
        <div role="alert"><InfoNote error message={error} /></div>
    {/if}
    <div aria-live="polite" class="gc-status">
        {#if checking}
            <p>Checking Coordinated GC status…</p>
        {/if}
        {#if status}
            <p><strong>{remoteStatus(status)}</strong></p>
            <p>Applied generation {status.lastAppliedGC} · {status.enrolled ? "Enrolled" : "Not enrolled"}</p>
        {/if}
        {#if message}
            <p>{message}</p>
        {/if}
    </div>
    {#if status}
        {#each statusGuidance(status) as guidance (guidance)}
            <InfoNote message={guidance} />
        {/each}
    {/if}
</div>

<UserDecisions>
    {#if primary}
        <Decision title={primary.label} commit={runPrimary} disabled={busy} important />
    {/if}
    <Decision title="Refresh" commit={refreshStatus} disabled={busy || !options} />
    <Decision title="Close" commit={() => setResult("close")} />
</UserDecisions>

<style>
    .gc-status p {
        margin-block: 0.4em;
    }
</style>
