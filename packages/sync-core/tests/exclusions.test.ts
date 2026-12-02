import { afterEach, describe, expect, it } from "vitest";

import type { SyncStatus } from "../src/sync/domain/sync-state";
import { SyncEngine } from "../src/sync/usecase/sync-engine";
import { Store } from "./helpers/memory-store";
import { Server } from "./helpers/sync-server";
import { Vault } from "./helpers/sync-vault";

const encode = (text: string) => new TextEncoder().encode(text);
const engines: SyncEngine[] = [];

afterEach(async () => {
	for (const engine of engines.splice(0)) {
		await engine.dispose();
	}
});

function client(server: Server, vault: Vault) {
	const statuses: SyncStatus[] = [];
	const engine = new SyncEngine({
		deviceId: crypto.randomUUID(),
		deviceName: "Test device",
		vault,
		api: server.api,
		store: new Store(),
		onStatus: (status) => statuses.push(status),
		onConflict() {},
		confirmInitial: async () => true,
	});
	engines.push(engine);

	return { engine, statuses };
}

function remotePaths(server: Server) {
	return [...server.docs.values()].map(({ file }) => file.path);
}

describe("shared exclusions", () => {
	it("uploads a note created under an exclusion once the exclusion is lifted", async () => {
		const server = new Server();
		const vault = new Vault();
		server.exclusions = ["skip"];
		const { engine } = client(server, vault);
		await engine.start();
		await vault.write("skip/new.md", encode("new"));
		await engine.capture("skip/new.md");

		server.exclusions = [];
		server.revision++;
		await engine.syncNow();

		expect(remotePaths(server)).toEqual(["skip/new.md"]);
	});
});
