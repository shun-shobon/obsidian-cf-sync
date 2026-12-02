import { digest, isExcluded } from "@cf-sync/protocol";
import type { FileRecord, Snapshot } from "@cf-sync/protocol";

import { blobKey } from "../domain/storage-keys";
import type { LocalFile } from "../domain/sync-state";
import type { VaultPort } from "../ports/vault-port";
import type { Documents } from "../service/documents";
import { adoptReceived } from "../service/snapshot-state";
import type { SyncState } from "../service/sync-state";
import type { LocalChanges } from "./local-changes";
import type { FetchedFile, ReceiveFile } from "./receive-file";

const encoder = new TextEncoder();

interface IdenticalFile {
	localId: string;
	remote: FileRecord;
}

interface InitialPlan {
	collisions: string[];
	identical: IdenticalFile[];
}

export class ReconcileVault {
	private readonly confirmedPaths = new Set<string>();

	constructor(
		private readonly state: SyncState,
		private readonly vault: VaultPort,
		private readonly documents: Documents,
		private readonly changes: LocalChanges,
		private readonly receive: ReceiveFile,
		private readonly serialize: <T>(work: () => T | Promise<T>, signal?: AbortSignal) => Promise<T>,
		private readonly confirmInitial: (paths: string[]) => Promise<boolean>,
	) {}

	/**
	 * The confirmation and downloads run outside the state queue so editors and captures keep working,
	 * which means every queued step must recheck what it planned against the current state.
	 * Returns false when the user declines to keep both versions of the colliding files.
	 */
	async initialize(snapshot: Snapshot, signal?: AbortSignal): Promise<boolean> {
		const plan = await this.serialize(() => this.planInitial(snapshot), signal);
		if (!plan) {
			return true;
		}

		if (!(await this.confirmCollisions(plan.collisions))) {
			return false;
		}

		for (const identical of plan.identical) {
			const fetched = await this.receive.fetch(identical.remote.id);
			await this.serialize(() => this.adoptIdentical(identical, fetched), signal);
		}

		return await this.serialize(async () => {
			this.state.data.initialized = true;
			await this.state.persist();

			return true;
		}, signal);
	}

	async run(snapshot: Snapshot, signal?: AbortSignal): Promise<void> {
		await this.serialize(() => this.applyExclusions(snapshot.exclusions), signal);

		const skipped = await this.receiveFiles(snapshot.files, snapshot, signal);
		await this.serialize(() => this.removeDeletedFiles(snapshot), signal);
		// A new file is skipped while a renamed or deleted file still holds its path, which is free by now.
		await this.receiveFiles(skipped, snapshot, signal);

		await this.serialize(async () => {
			this.state.data.revision = Math.max(this.state.data.revision, snapshot.revision);
			this.state.data.r2Revision = Math.max(this.state.data.r2Revision, snapshot.r2Revision);
			await this.state.persist();
		}, signal);
	}

	/** Returns the files that could not be applied. */
	private async receiveFiles(
		files: FileRecord[],
		snapshot: Snapshot,
		signal?: AbortSignal,
	): Promise<FileRecord[]> {
		const skipped: FileRecord[] = [];

		for (const remote of files) {
			const needed = await this.serialize(() => this.needsFetch(remote, snapshot), signal);
			if (!needed) {
				continue;
			}

			// Fetch attachments outside the state queue so active editors keep working.
			const fetched = await this.receive.fetch(remote.id);
			const applied = await this.serialize(async () => {
				if (this.hasPending(remote.id)) {
					return true;
				}

				return await this.receive.run(fetched);
			}, signal);
			if (!applied) {
				skipped.push(remote);
			}
		}

		return skipped;
	}

	private async applyExclusions(exclusions: string[]): Promise<void> {
		const lifted = this.state.data.exclusions.some((path) => !exclusions.includes(path));
		this.state.data.exclusions = exclusions;

		// Captured before this device knew of the exclusion. Kept queued, they would count as unsent for good.
		const unsent = this.state.data.files.filter(
			(file) => file.revision === 0 && isExcluded(file.path, exclusions),
		);
		if (unsent.length > 0) {
			await this.forgetUnsent(unsent);
		}

		// Local changes under an exclusion were ignored while it applied.
		if (lifted) {
			await this.changes.scan();
		}
	}

	private async planInitial(snapshot: Snapshot): Promise<InitialPlan | undefined> {
		await this.applyExclusions(snapshot.exclusions);
		if (this.state.data.initialized) {
			return undefined;
		}

		const remoteByPath = new Map(snapshot.files.map((file) => [file.path, file]));
		const plan: InitialPlan = { collisions: [], identical: [] };
		for (const local of this.state.data.files) {
			const remote = remoteByPath.get(local.path);
			// A file adopted by an interrupted earlier attempt already has the remote identity.
			if (!remote || remote.id === local.id) {
				continue;
			}

			if (remote.digest === local.digest) {
				plan.identical.push({ localId: local.id, remote });
			} else {
				plan.collisions.push(local.path);
			}
		}

		return plan;
	}

	private async confirmCollisions(paths: string[]): Promise<boolean> {
		// A reconnect while the dialog is open restarts initialization, which must not ask again.
		const unconfirmed = paths.filter((path) => !this.confirmedPaths.has(path));
		if (unconfirmed.length === 0) {
			return true;
		}

		const confirmed = await this.confirmInitial(paths);
		if (confirmed) {
			for (const path of paths) {
				this.confirmedPaths.add(path);
			}
		}

		return confirmed;
	}

	private async adoptIdentical(identical: IdenticalFile, fetched: FetchedFile): Promise<void> {
		if (this.state.data.initialized) {
			return;
		}

		const local = this.state.data.files.find((file) => file.id === identical.localId);
		// A local file changed since planning is kept as a local change and preserved as a separate copy.
		if (!local || !(await this.isStillIdentical(local, identical.remote))) {
			return;
		}

		await this.forgetUnsent([local]);
		await this.receive.run(fetched);
	}

	/** Forgets files the server never received, together with what was queued and stored to send them. */
	private async forgetUnsent(locals: LocalFile[]): Promise<void> {
		const ids = new Set(locals.map((local) => local.id));
		const state = this.state.data;
		const queued = state.pending.filter((operation) => ids.has(operation.fileId));
		state.pending = state.pending.filter((operation) => !ids.has(operation.fileId));
		state.files = state.files.filter((file) => !ids.has(file.id));
		// Saved first: a restart must not find a queued operation whose stored attachment is gone.
		await this.state.persist();

		for (const id of ids) {
			await this.documents.discard(id);
		}

		for (const operation of queued) {
			if ("content" in operation && operation.content.kind === "blob") {
				await this.state.store.delete(blobKey(operation.content.blob.key));
			}
		}
	}

	private async isStillIdentical(local: LocalFile, remote: FileRecord): Promise<boolean> {
		if (local.path !== remote.path || local.digest !== remote.digest) {
			return false;
		}

		const deleting = this.state.data.pending.some(
			(op) => op.fileId === local.id && op.type === "delete",
		);
		if (deleting) {
			return false;
		}

		if (!this.documents.isRetained(local.id)) {
			return true;
		}

		// The editor's change may still wait in the queue behind this step.
		const text = this.documents.get(local.id)!.getText("content").toString();

		return (await digest(encoder.encode(text))) === remote.digest;
	}

	private needsFetch(remote: FileRecord, snapshot: Snapshot): boolean {
		if (isExcluded(remote.path, snapshot.exclusions) || this.hasPending(remote.id)) {
			return false;
		}

		const local = this.state.data.files.find((file) => file.id === remote.id);

		return !adoptReceived(local, remote);
	}

	private hasPending(fileId: string): boolean {
		return this.state.data.pending.some((op) => op.fileId === fileId);
	}

	private async removeDeletedFiles(snapshot: Snapshot): Promise<void> {
		const paths = new Set(await this.vault.list());
		const remoteIds = new Set(snapshot.files.map((file) => file.id));

		for (const local of this.state.data.files) {
			const existsRemotely = remoteIds.has(local.id);
			const excluded = isExcluded(local.path, snapshot.exclusions);
			// A socket update or acknowledgment may already be newer than this snapshot.
			const newerThanSnapshot = local.revision > snapshot.revision;
			if (existsRemotely || excluded || this.hasPending(local.id) || newerThanSnapshot) {
				continue;
			}

			await this.removeDeleted(local, paths);
		}
	}

	private async removeDeleted(local: LocalFile, paths: Set<string>): Promise<void> {
		const inEditor = local.kind === "text" && this.documents.isRetained(local.id);
		if (inEditor && (await this.captureEditorChange(local))) {
			return;
		}

		if (paths.has(local.path)) {
			// An editor's unsaved text is already in the document, so a lagging disk is not a local change.
			if (!inEditor && (await this.hasDiskChange(local))) {
				await this.changes.capture(local.path);

				return;
			}

			await this.vault.remove(local.path);
		}

		this.state.forgetFile(local.id);
		await this.documents.discard(local.id);
	}

	/** Text typed while this step ran, or waited for its turn, has not reached the queue yet. */
	private async captureEditorChange(local: LocalFile): Promise<boolean> {
		await this.changes.editorChanged(local, this.documents.get(local.id)!);

		return this.hasPending(local.id);
	}

	private async hasDiskChange(local: LocalFile): Promise<boolean> {
		const bytes = await this.vault.read(local.path);

		return (await digest(bytes)) !== local.digest;
	}
}
