import "fake-indexeddb/auto";
import { SyncEngine } from "@cf-sync/sync-core/sync/usecase/sync-engine";
import type { App } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import { initialSettings } from "../src/domain/plugin-settings";
import { PluginController } from "../src/presentation/plugin-controller";

vi.mock("obsidian", () => ({ Modal: vi.fn(), TFile: vi.fn(), Notice: vi.fn() }));
afterEach(() => vi.restoreAllMocks());

it("エンジンの置き換え中にアンロードしたら新しいエンジンを開始しない", async () => {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	const dispose = vi.fn(() => promise);
	const start = vi.spyOn(SyncEngine.prototype, "start").mockResolvedValue();
	const updateOptions = vi.fn();
	const config = { ...initialSettings("device"), server: "https://sync.example", vaultId: "vault" };
	const app = { workspace: { updateOptions } } as unknown as App;
	const controller = new PluginController(
		app,
		config,
		async () => {},
		() => {},
	);
	controller.engine = { dispose } as unknown as SyncEngine;

	const connecting = controller.connect();
	await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
	controller.dispose();
	resolve();
	await connecting;
	expect(start).not.toHaveBeenCalled();
	expect(dispose).toHaveBeenCalledOnce();
	expect(updateOptions).not.toHaveBeenCalled();
});
