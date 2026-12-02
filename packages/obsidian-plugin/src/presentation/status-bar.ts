import type { SyncStatus } from "@cf-sync/sync-core/sync/domain/sync-state";

import { t } from "../i18n";

export type StatusBarPhase = SyncStatus["phase"] | "disconnected";

const ICONS = {
	disconnected: "unplug",
	starting: "hourglass",
	syncing: "upload",
	synced: "cloud",
	"r2-pending": "cloud",
	offline: "cloud-off",
	paused: "pause",
	error: "triangle-alert",
} as const satisfies Record<StatusBarPhase, string>;

const ACTIVITY_DELAY_MS = 500;

export class SyncStatusBar {
	private readonly icon: HTMLElement;
	private displayed: string = ICONS.disconnected;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private disposed = false;

	constructor(
		private readonly item: HTMLElement,
		private readonly setIcon: (element: HTMLElement, name: string) => void,
	) {
		this.icon = item.ownerDocument.createElement("span");
		item.append(this.icon, " CF Sync");
		item.setAttribute("role", "img");
		this.setIcon(this.icon, this.displayed);
		this.update(
			"disconnected",
			t(($) => $.ui.disconnected),
		);
	}

	update(phase: StatusBarPhase, detail: string): void {
		if (this.disposed) {
			return;
		}

		const label = `CF Sync: ${detail}`;
		if (this.item.title !== label) {
			this.item.title = label;
			this.item.setAttribute("aria-label", label);
		}

		const next = ICONS[phase];
		const enteringSync = this.displayed === ICONS.synced && next === ICONS.syncing;
		const finishingSync = this.displayed === ICONS.syncing && next === ICONS.synced;
		if (enteringSync || finishingSync) {
			this.timer ??= setTimeout(() => {
				this.timer = undefined;
				this.show(next);
			}, ACTIVITY_DELAY_MS);
			return;
		}

		clearTimeout(this.timer);
		this.timer = undefined;
		this.show(next);
	}

	dispose(): void {
		this.disposed = true;
		clearTimeout(this.timer);
	}

	private show(icon: string): void {
		if (this.displayed !== icon) {
			this.setIcon(this.icon, icon);
			this.displayed = icon;
		}
	}
}
