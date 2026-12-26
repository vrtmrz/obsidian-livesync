const INACTIVE_CLASS = "livesync-stat-inactive";

export type StatusBarPart = {
    key: string;
    text: string;
    value?: number | string;
    suffix?: string;
};

export type StatusBarRenderer = {
    render(parts: readonly StatusBarPart[]): void;
    dispose(): void;
};

/**
 * The editor displays groups in declaration order and prefers to wrap between them.
 * Each value also forms the suffix of its group's CSS class.
 */
const STATUS_LINE_GROUP = {
    /** Synchronisation mode, outgoing changes, conflicts, and network activity. */
    ACTIVITY: "activity",
    /** Replication status, progress, and transfer counts, including primary P2P. */
    REPLICATION: "replication",
    /** Pending file operations and processing queues. */
    QUEUES: "queues",
    /** Auxiliary P2P activity on a separate line. */
    PEERS: "peers",
} as const;
type StatusLineGroupName = (typeof STATUS_LINE_GROUP)[keyof typeof STATUS_LINE_GROUP];

const ACTIVITY_KEYS = new Set(["sync-mode", "outgoing", "conflicts", "network"]);

/** Route a part by key, using the P2P separator to distinguish auxiliary peers from primary replication. */
function statusLineGroupFor(key: string, inAuxiliaryPeers: boolean): StatusLineGroupName {
    if (ACTIVITY_KEYS.has(key)) return STATUS_LINE_GROUP.ACTIVITY;
    if (key.startsWith("file-") || key.startsWith("queue-")) return STATUS_LINE_GROUP.QUEUES;
    return inAuxiliaryPeers ? STATUS_LINE_GROUP.PEERS : STATUS_LINE_GROUP.REPLICATION;
}

type RenderedItem = {
    element: HTMLSpanElement;
    prefix: Text;
    value: HTMLSpanElement;
    valueText: Text;
    suffix: Text;
    widestValueLength: number;
};

function setText(node: Text, text: string) {
    if (node.data !== text) node.data = text;
}

function setHidden(element: HTMLElement, hidden: boolean) {
    if (element.hidden !== hidden) element.hidden = hidden;
}

function setInactive(element: HTMLElement, inactive: boolean) {
    if (element.classList.contains(INACTIVE_CLASS) === inactive) return;
    element.classList.toggle(INACTIVE_CLASS, inactive);
    if (inactive) element.setAttribute("aria-hidden", "true");
    else element.removeAttribute("aria-hidden");
}

function setWidth(element: HTMLElement, width: string) {
    if (element.style.getPropertyValue("--livesync-stat-width") !== width) {
        element.setCssProps({ "--livesync-stat-width": width });
    }
}

function createItem(parent: HTMLElement, key: string): RenderedItem {
    const document = parent.ownerDocument;
    const element = parent.createSpan();
    element.className = "livesync-stat-item livesync-stat-" + key;

    const prefix = document.createTextNode("");
    const value = element.createSpan();
    value.className = "livesync-stat-value";
    const valueText = document.createTextNode("");
    value.appendChild(valueText);
    value.hidden = true;
    const suffix = document.createTextNode("");

    element.appendChild(prefix);
    element.appendChild(value);
    element.appendChild(suffix);

    return { element, prefix, value, valueText, suffix, widestValueLength: 0 };
}

function updateItem(item: RenderedItem, part: StatusBarPart) {
    setText(item.prefix, part.text);

    if (part.value === undefined) {
        setText(item.valueText, "");
        setText(item.suffix, part.suffix ?? "");
        setHidden(item.value, true);
        setWidth(item.value, "");
        item.widestValueLength = 0;
        return;
    }

    const formattedValue = String(part.value);
    setText(item.valueText, formattedValue);
    setText(item.suffix, part.suffix ?? "");
    setHidden(item.value, false);

    if (formattedValue.length > item.widestValueLength) {
        item.widestValueLength = formattedValue.length;
        const width = item.widestValueLength + "ch";
        setWidth(item.value, width);
    }
}

function reorderIfNeeded(parent: HTMLElement, visibleItems: readonly RenderedItem[]) {
    const desiredOrder = visibleItems.map((item) => item.element);
    const visibleElements = new Set(desiredOrder);
    const currentOrder = Array.from(parent.childNodes).filter((node): node is HTMLSpanElement =>
        visibleElements.has(node as HTMLSpanElement)
    );
    if (
        currentOrder.length === desiredOrder.length &&
        currentOrder.every((node, index) => node === desiredOrder[index])
    )
        return;

    let reference: ChildNode | null = currentOrder[0] ?? null;
    for (const element of desiredOrder) {
        if (element !== reference) parent.insertBefore(element, reference);
        const childNodes = Array.from(parent.childNodes);
        const elementIndex = childNodes.indexOf(element);
        reference =
            childNodes.slice(elementIndex + 1).find((node) => visibleElements.has(node as HTMLSpanElement)) ?? null;
    }
}

/** Reuse items by key so unchanged parts retain their nodes and reserved widths. */
function renderStatusBarParts(
    parent: HTMLElement,
    items: Map<string, RenderedItem>,
    parts: readonly StatusBarPart[]
): void {
    const visibleItems: RenderedItem[] = [];
    const visibleKeys = new Set<string>();
    for (const part of parts) {
        let item = items.get(part.key);
        if (!item) {
            item = createItem(parent, part.key);
            items.set(part.key, item);
        }
        if (item.element.classList.contains(INACTIVE_CLASS)) item.widestValueLength = 0;
        updateItem(item, part);
        setInactive(item.element, false);
        visibleItems.push(item);
        visibleKeys.add(part.key);
    }

    for (const [key, item] of items) {
        if (visibleKeys.has(key)) continue;
        setInactive(item.element, true);
    }

    reorderIfNeeded(parent, visibleItems);
}

/** Create a renderer that owns only the items it adds to the parent. */
export function createStatusBarRenderer(parent: HTMLElement): StatusBarRenderer {
    const items = new Map<string, RenderedItem>();
    let disposed = false;

    return {
        render(parts) {
            if (disposed) return;

            renderStatusBarParts(parent, items, parts);
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            for (const item of items.values()) {
                if (item.element.parentNode === parent) parent.removeChild(item.element);
            }
            items.clear();
        },
    };
}

/** Split editor items at the auxiliary P2P marker without rendering the marker itself. */
function groupStatusLineParts(parts: readonly StatusBarPart[]): Record<StatusLineGroupName, StatusBarPart[]> {
    const routed: Record<StatusLineGroupName, StatusBarPart[]> = {
        [STATUS_LINE_GROUP.ACTIVITY]: [],
        [STATUS_LINE_GROUP.REPLICATION]: [],
        [STATUS_LINE_GROUP.QUEUES]: [],
        [STATUS_LINE_GROUP.PEERS]: [],
    };
    let inAuxiliaryPeers = false;
    for (const part of parts) {
        if (part.key === "p2p") {
            // The separator item itself is omitted; following parts form the auxiliary peers line.
            inAuxiliaryPeers = true;
            continue;
        }
        routed[statusLineGroupFor(part.key, inAuxiliaryPeers)].push(part);
    }
    return routed;
}

/** Keep a flat renderer for each editor group so wrapping preserves item identity and width. */
export function createStatusLineRenderer(parent: HTMLElement): StatusBarRenderer {
    const groups = Object.values(STATUS_LINE_GROUP).map((name) => {
        const element = parent.createSpan();
        element.className = `livesync-stat-group livesync-stat-group-${name}`;
        element.hidden = true;
        return { name, element, renderer: createStatusBarRenderer(element) };
    });
    let disposed = false;

    return {
        render(parts) {
            if (disposed) return;
            const routed = groupStatusLineParts(parts);
            for (const group of groups) {
                const groupParts = routed[group.name];
                group.renderer.render(groupParts);
                setHidden(group.element, groupParts.length === 0);
            }
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            for (const group of groups) {
                group.renderer.dispose();
                if (group.element.parentNode === parent) parent.removeChild(group.element);
            }
        },
    };
}
