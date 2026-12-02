import { afterEach, expect, it, vi } from "vitest";

import type { ApiPort } from "../src/sync/ports/api-port";
import { SyncEngine } from "../src/sync/usecase/sync-engine";
import { withAttachments } from "./helpers/attachment-api";
import { Store } from "./helpers/memory-store";
import { Server } from "./helpers/sync-server";
import { Vault } from "./helpers/sync-vault";

const engines: SyncEngine[] = [];

afterEach(async () => {
	for (const engine of engines.splice(0)) {
		await engine.dispose();
	}
});

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});

	return { promise, resolve };
}

/** Holds the read of a stored attachment until released. */
class SlowStore extends Store {
	reading = deferred();
	release = deferred();

	override async get(key: string) {
		if (key.startsWith("blob:")) {
			this.reading.resolve();
			await this.release.promise;
		}

		return await super.get(key);
	}
}

it("does not start an upload after pausing while the attachment is read from the store", async () => {
	const server = new Server();
	const api: ApiPort = { ...server.api, ...withAttachments(server).api };
	const upload = vi.spyOn(api, "upload");
	const vault = new Vault();
	const store = new SlowStore();
	const engine = new SyncEngine({
		deviceId: crypto.randomUUID(),
		deviceName: "Test device",
		vault,
		api,
		store,
		onStatus() {},
		onConflict() {},
		confirmInitial: async () => true,
	});
	engines.push(engine);
	await engine.start();

	await vault.write("image.png", new Uint8Array([1, 2, 3]));
	await engine.capture("image.png");
	await store.reading.promise;
	engine.pause();
	store.release.resolve();
	await vi.waitFor(() => expect(store.state!.attempted).toHaveLength(1));
	await new Promise<void>((resolve) => {
		setTimeout(resolve, 20);
	});

	expect(upload).not.toHaveBeenCalled();
	expect(store.state!.pending).toHaveLength(1);
});
