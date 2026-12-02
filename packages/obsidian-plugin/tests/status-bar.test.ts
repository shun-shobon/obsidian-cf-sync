// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SyncStatusBar } from "../src/presentation/status-bar";

const setIcon = vi.fn();

beforeEach(() => {
	vi.useFakeTimers();
	setIcon.mockClear();
});
afterEach(() => vi.useRealTimers());

function setup() {
	const item = document.createElement("div");
	const bar = new SyncStatusBar(item, setIcon);
	bar.update("synced", "Saved to R2 / Pending 0");
	setIcon.mockClear();
	return { item, bar };
}

it("1文字の編集からR2保存まで同じアイコンを保ち、詳細だけを更新する", () => {
	const { item, bar } = setup();
	bar.update("syncing", "Syncing / Pending 1");
	bar.update("syncing", "Syncing / Pending 1");
	expect(item.title).toBe("CF Sync: Syncing / Pending 1");
	expect(item.getAttribute("aria-label")).toBe(item.title);
	vi.advanceTimersByTime(100);
	bar.update("r2-pending", "Saved to DO, pending R2 / Pending 0");
	bar.update("r2-pending", "Saved to DO, pending R2 / Pending 0");
	expect(item.title).toBe("CF Sync: Saved to DO, pending R2 / Pending 0");
	bar.update("synced", "Saved to R2 / Pending 0");
	vi.runAllTimers();

	expect(setIcon).not.toHaveBeenCalled();
	expect(item.textContent.trim()).toBe("CF Sync");
	expect(item.title).toBe("CF Sync: Saved to R2 / Pending 0");
});

it("未送信のまま件数が増えても最初の通知から一定時間で送信アイコンを表示する", () => {
	const { item, bar } = setup();
	bar.update("syncing", "Syncing / Pending 1");
	vi.advanceTimersByTime(400);
	bar.update("syncing", "Syncing / Pending 2");
	vi.advanceTimersByTime(100);
	expect(setIcon).toHaveBeenCalledExactlyOnceWith(item.firstElementChild, "upload");
	expect(item.title).toBe("CF Sync: Syncing / Pending 2");

	bar.update("r2-pending", "Saved to DO, pending R2 / Pending 0");
	vi.advanceTimersByTime(100);
	bar.update("syncing", "Syncing / Pending 1");
	vi.runAllTimers();
	expect(setIcon).toHaveBeenCalledTimes(1);
	bar.update("synced", "Saved to R2 / Pending 0");
	vi.runAllTimers();
	expect(setIcon).toHaveBeenLastCalledWith(item.firstElementChild, "cloud");
});

it.each([
	["offline", "Offline / Pending 2 / Connection lost", "cloud-off"],
	["paused", "Paused / Pending 2", "pause"],
	["error", "Error / Pending 2 / HTTP 503", "triangle-alert"],
] as const)("%s はすぐに表示し、予約済みのアイコン更新を取り消す", (phase, detail, icon) => {
	const { item, bar } = setup();
	bar.update("syncing", "Syncing / Pending 2");
	bar.update(phase, detail);
	expect(setIcon).toHaveBeenCalledExactlyOnceWith(item.firstElementChild, icon);
	expect(item.title).toBe(`CF Sync: ${detail}`);
	expect(item.getAttribute("aria-label")).toBe(item.title);
	vi.runAllTimers();
	expect(setIcon).toHaveBeenCalledTimes(1);
});

it("プラグイン終了後は予約済みの更新も遅れて届いた通知も表示しない", () => {
	const { bar } = setup();
	bar.update("syncing", "Syncing / Pending 1");
	bar.dispose();
	bar.update("syncing", "Syncing / Pending 2");
	expect(vi.getTimerCount()).toBe(0);
	bar.update("paused", "Paused / Pending 2");
	expect(setIcon).not.toHaveBeenCalled();
});
