import "fake-indexeddb/auto";
import { SyncEngine } from "@cf-sync/sync-core/sync/usecase/sync-engine";
import type { App } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import { initialSettings } from "../src/domain/plugin-settings";
import { PluginController } from "../src/presentation/plugin-controller";

vi.mock("obsidian", () => ({ Modal: vi.fn(), TFile: vi.fn(), Notice: vi.fn() }));
afterEach(() => vi.restoreAllMocks());

it("古いエンジンの破棄を待つ間にアンロードされたら、新しいエンジンを起動しない", async () => {
	const start = vi.spyOn(SyncEngine.prototype, "start").mockResolvedValue();
	const config = { ...initialSettings("device"), server: "https://sync.example", vaultId: "vault" };
	const controller = new PluginController(
		{ workspace: { updateOptions: vi.fn() } } as unknown as App,
		config,
		async () => {},
		() => {},
	);
	let finishDispose!: () => void;
	const disposing = new Promise<void>((resolve) => {
		finishDispose = resolve;
	});
	const dispose = vi.fn(() => disposing);
	controller.engine = { dispose } as unknown as SyncEngine;

	const connecting = controller.connect();
	await vi.waitFor(() => expect(dispose).toHaveBeenCalled());
	controller.dispose();
	finishDispose();
	await connecting;

	expect(start).not.toHaveBeenCalled();
});
