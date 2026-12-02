import { digest } from "@cf-sync/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SyncStatus } from "../src/sync/domain/sync-state";
import type { ApiPort } from "../src/sync/ports/api-port";
import { SyncEngine } from "../src/sync/usecase/sync-engine";
import { withAttachments } from "./helpers/attachment-api";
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

async function started() {
	const server = new Server();
	const api: ApiPort = { ...server.api, ...withAttachments(server).api };
	const vault = new Vault();
	const store = new Store();
	const phases: SyncStatus["phase"][] = [];
	await vault.write("note.md", encode("base"));
	const engine = new SyncEngine({
		deviceId: crypto.randomUUID(),
		deviceName: "Test device",
		vault,
		api,
		store,
		onStatus: (status) => phases.push(status.phase),
		onConflict() {},
		confirmInitial: async () => true,
	});
	engines.push(engine);
	await engine.start();
	const remote = [...server.docs.values()][0]!;

	return { server, api, vault, store, engine, remote, phases };
}

function sentTypes(server: Server) {
	return server.operations.map((operation) => operation.type);
}

describe("a file deleted and put back before the deletion is sent", () => {
	it("keeps a note restored with the same text while paused", async () => {
		const { server, vault, store, engine, remote } = await started();

		engine.pause();
		await vault.remove("note.md");
		await engine.captureDelete("note.md");
		await vault.write("note.md", encode("base"));
		await engine.capture("note.md");
		expect(store.state!.pending).toHaveLength(0);

		await engine.resume();

		expect(vault.text("note.md")).toBe("base");
		expect([...server.docs.keys()]).toEqual([remote.file.id]);
		expect(sentTypes(server)).toEqual(["create"]);
	});

	it("keeps a note found again by the scan after a restart", async () => {
		const { server, vault, store, engine, remote } = await started();

		engine.pause();
		await vault.remove("note.md");
		await engine.captureDelete("note.md");
		engines.splice(engines.indexOf(engine), 1);
		await engine.dispose();

		await vault.write("note.md", encode("base"));
		const next = new SyncEngine({
			deviceId: crypto.randomUUID(),
			deviceName: "Test device",
			vault,
			api: server.api,
			store,
			onStatus() {},
			onConflict() {},
			confirmInitial: async () => true,
		});
		engines.push(next);
		await next.start();

		expect(vault.text("note.md")).toBe("base");
		expect([...server.docs.keys()]).toEqual([remote.file.id]);
		expect(sentTypes(server)).toEqual(["create"]);
	});

	it("keeps a note whose rename to an attachment was undone while paused", async () => {
		const { server, vault, engine, remote } = await started();

		engine.pause();
		await vault.rename("note.md", "note.png");
		await engine.captureRename("note.md", "note.png");
		await vault.rename("note.png", "note.md");
		await engine.captureRename("note.png", "note.md");
		await engine.resume();
		await engine.syncNow();

		expect([...vault.files.keys()]).toEqual(["note.md"]);
		expect(vault.text("note.md")).toBe("base");
		expect([...server.docs.keys()]).toEqual([remote.file.id]);
	});

	it("continues a note replaced with other text as the same file", async () => {
		const { server, vault, engine, remote } = await started();

		engine.pause();
		await vault.remove("note.md");
		await engine.captureDelete("note.md");
		await vault.write("note.md", encode("base rewritten"));
		await engine.capture("note.md");
		await engine.resume();

		expect(vault.text("note.md")).toBe("base rewritten");
		expect([...server.docs.keys()]).toEqual([remote.file.id]);
		expect(remote.doc.getText("content").toString()).toBe("base rewritten");
		expect(sentTypes(server)).toEqual(["create", "edit"]);
	});

	it("merges another device's edit into the restored note", async () => {
		const { server, vault, engine, remote } = await started();

		engine.pause();
		await vault.remove("note.md");
		await engine.captureDelete("note.md");
		await vault.write("note.md", encode("base"));
		await engine.capture("note.md");
		remote.doc.getText("content").insert(4, " remote");
		remote.file.digest = await digest(encode("base remote"));
		remote.file.revision = ++server.revision;
		await engine.resume();

		expect(vault.text("note.md")).toBe("base remote");
		expect([...server.docs.keys()]).toEqual([remote.file.id]);
		expect(sentTypes(server)).toEqual(["create"]);
	});

	it("still deletes a note that stays deleted", async () => {
		const { server, vault, engine } = await started();

		engine.pause();
		await vault.remove("note.md");
		await engine.captureDelete("note.md");
		await engine.resume();

		expect(await vault.exists("note.md")).toBe(false);
		expect(server.docs.size).toBe(0);
	});
});

describe("a file put back after its deletion was sent", () => {
	it("keeps the note under its identity when the deletion never arrived", async () => {
		const { server, vault, store, engine, remote, phases } = await started();

		server.offline = true;
		await vault.remove("note.md");
		await engine.captureDelete("note.md");
		await vi.waitFor(() => expect(phases.at(-1)).toBe("offline"));
		expect(store.state!.attempted).toHaveLength(1);

		await vault.write("note.md", encode("base"));
		await engine.capture("note.md");
		server.offline = false;
		await engine.refresh();

		expect(vault.text("note.md")).toBe("base");
		expect([...server.docs.keys()]).toEqual([remote.file.id]);
		expect(remote.doc.getText("content").toString()).toBe("base");
		expect(sentTypes(server)).not.toContain("delete");
		expect(store.state!.pending).toHaveLength(0);
		expect(store.state!.attempted).toHaveLength(0);
	});
});

describe("a file put back after its deletion was acknowledged", () => {
	it("keeps the note as a new file when the deletion is not reconciled yet", async () => {
		const { server, api, vault, store, engine } = await started();
		const readSnapshot = api.snapshot.bind(api);
		let reconcile = () => {};
		const reconciling = new Promise<void>((resolve) => {
			reconcile = resolve;
		});
		vi.spyOn(api, "snapshot").mockImplementation(async () => {
			await reconciling;

			return await readSnapshot();
		});

		await vault.remove("note.md");
		await engine.captureDelete("note.md");
		await vi.waitFor(() => {
			expect(server.docs.size).toBe(0);
			expect(store.state!.pending).toHaveLength(0);
		});
		await vault.write("note.md", encode("base"));
		await engine.capture("note.md");
		reconcile();
		await vi.waitFor(async () => {
			await engine.syncNow();
			expect(store.state!.pending).toHaveLength(0);
		});

		expect(vault.text("note.md")).toBe("base");
		const [restored] = [...server.docs.values()];
		expect(restored!.file.path).toBe("note.md");
		expect(restored!.doc.getText("content").toString()).toBe("base");
	});
});

describe("another file renamed onto the path of a deleted file", () => {
	it("is not mistaken for the deleted file coming back", async () => {
		const { server, vault, engine, remote } = await started();
		await vault.write("other.md", encode("other"));
		await engine.capture("other.md");
		await engine.syncNow();
		const other = [...server.docs.values()].find(({ file }) => file.path === "other.md")!;

		engine.pause();
		await vault.remove("note.md");
		await engine.captureDelete("note.md");
		await vault.rename("other.md", "note.md");
		await engine.captureRename("other.md", "note.md");
		await vault.write("note.md", encode("other edited"));
		await engine.capture("note.md");
		await engine.resume();
		await engine.syncNow();

		expect([...vault.files.keys()]).toEqual(["note.md"]);
		expect(vault.text("note.md")).toBe("other edited");
		expect([...server.docs.keys()]).toEqual([other.file.id]);
		expect(other.file.path).toBe("note.md");
		expect(other.doc.getText("content").toString()).toBe("other edited");
		expect(server.docs.has(remote.file.id)).toBe(false);
	});
});
