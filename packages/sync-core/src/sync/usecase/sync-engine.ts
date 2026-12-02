import { isExcluded } from "@cf-sync/protocol";
import type * as Y from "yjs";

import { ConnectionError } from "../../domain/connection-error";
import { DocumentNotFoundError } from "../../domain/document-not-found-error";
import type { LocalFile } from "../domain/sync-state";
import type { Documents } from "../service/documents";
import { isTextEdit } from "../service/pending-operations";
import { Presence } from "../service/presence";
import { SyncConnection } from "../service/sync-connection";
import type { SyncNotification } from "../service/sync-connection";
import { SyncScheduler } from "../service/sync-scheduler";
import type { SyncState } from "../service/sync-state";
import type { SendPending } from "./send-pending";
import type { SyncOptions } from "./sync-options";
import { SyncSession } from "./sync-session";

type Lifecycle =
	| { phase: "preparing" | "ready" | "paused" | "disposed" }
	| { phase: "offline" | "error"; error: unknown };

export class SyncEngine {
	private readonly session: SyncSession;
	private readonly sendPending: SendPending;
	private lifecycle: Lifecycle = { phase: "preparing" };
	private readonly connection: SyncConnection;
	private readonly presence: Presence;
	private readonly scheduler = new SyncScheduler(() => this.runScheduled());
	private needsReconcile = false;
	private running: { signal: AbortSignal; task: Promise<void> } | undefined;
	private readonly incomingTasks = new Set<Promise<void>>();

	constructor(private readonly options: SyncOptions) {
		const { api } = options;
		this.connection = new SyncConnection(
			api,
			(message) => this.receive(message),
			(error) => this.failed(error),
		);
		this.presence = new Presence({
			deviceId: options.deviceId,
			name: options.deviceName,
			send: (message) => {
				try {
					this.connection.send(message);
				} catch (error) {
					this.failed(error);
				}
			},
		});
		this.session = new SyncSession(options, {
			onStatus: options.onStatus,
			onConflict: options.onConflict,
			onEdit: (file, doc) => this.editorChanged(file, doc),
			onRemap: (doc, fileId) => this.presence.remapDoc(doc, fileId),
			onQueued: () => this.queued(),
			confirmInitial: options.confirmInitial,
		});
		this.sendPending = this.session.createSender(
			(operation) => {
				if (isTextEdit(operation)) {
					return this.connection.operate(operation);
				}
				return api.operate(operation);
			},
			(operation, result) => {
				if (result.conflict || !isTextEdit(operation)) {
					this.requestReconcile();
				}
			},
		);
	}

	private get state(): SyncState {
		return this.session.state;
	}

	private get documents(): Documents {
		return this.session.documents;
	}

	private get active(): boolean {
		const { phase } = this.lifecycle;
		return phase === "preparing" || phase === "ready" || phase === "offline";
	}

	async start(): Promise<void> {
		await this.session.enqueue(async () => {
			if (this.active) {
				this.state.emit("starting");
			}
			await this.state.load();
			await this.session.recoverLocalChanges();
			if (this.lifecycle.phase === "paused") {
				this.state.emit("paused");
			}
		});
		await this.syncNow();
	}

	pause(): void {
		if (this.lifecycle.phase !== "disposed") {
			this.disconnect({ phase: "paused" });
			this.state.emit("paused");
		}
	}

	async resume(): Promise<void> {
		if (this.lifecycle.phase === "paused") {
			this.lifecycle = { phase: "preparing" };
		}
		await this.refresh();
	}

	async refresh(): Promise<void> {
		if (this.lifecycle.phase === "paused" || this.lifecycle.phase === "disposed") {
			return;
		}

		this.disconnect({ phase: "preparing" });
		const { signal } = this.connection;
		await this.session.enqueue(async () => {
			if (!signal.aborted) {
				await this.session.recoverLocalChanges();
			}
		});
		await this.syncNow();
	}

	async dispose(): Promise<void> {
		this.disconnect({ phase: "disposed" });
		this.state.emit("paused");
		await this.running?.task;
		await Promise.all(this.incomingTasks);
		await this.session.idle();
		this.presence.dispose();
		this.session.dispose();
		this.options.store.close();
	}

	getDoc(path: string): Y.Doc | undefined {
		const file = this.syncedFileByPath(path);
		if (!file) {
			return undefined;
		}

		return this.documents.get(file.id);
	}

	/**
	 * Retains the document only if `attach` binds an editor to it within the same queued step.
	 * Queued work skips disk writes for retained documents, so it must never see one whose editor holds other text.
	 */
	async ensureDoc(path: string, attach: (doc: Y.Doc) => boolean): Promise<Y.Doc | undefined> {
		return await this.session.enqueue(async () => {
			const file = this.syncedFileByPath(path);
			if (file?.kind !== "text") {
				return undefined;
			}

			const doc = await this.documents.retain(file);
			if (attach(doc)) {
				return doc;
			}

			this.documents.release(doc);
			this.documents.closeUnused(doc);

			return undefined;
		});
	}

	setDeviceName(name: string): void {
		this.presence.setName(name);
	}

	getAwareness(doc: Y.Doc) {
		const file = this.syncedFileByDoc(doc);
		if (!file) {
			return undefined;
		}
		return this.presence.getAwareness(file.id, doc);
	}

	setSelection(owner: object, doc: Y.Doc, anchor: number, head: number): void {
		const file = this.syncedFileByDoc(doc);
		if (!file) {
			this.presence.clearSelection(owner);
			return;
		}
		this.presence.setSelection(owner, doc, anchor, head);
	}

	clearSelection(owner: object): void {
		this.presence.clearSelection(owner);
	}

	/** Call when the editor detaches, so queued remote updates write the file instead of waiting for an editor save. */
	releaseDoc(doc: Y.Doc): void {
		this.documents.release(doc);
		void this.session
			.enqueue(() => this.documents.closeUnused(doc))
			.catch((error: unknown) => this.state.emit("error", error));
	}

	capture(path: string): Promise<void> {
		return this.captureLocal(() => this.session.changes.capture(path));
	}

	captureDelete(path: string): Promise<void> {
		return this.captureLocal(() => this.session.changes.delete(path));
	}

	captureRename(oldPath: string, path: string): Promise<void> {
		return this.captureLocal(() => this.session.changes.rename(oldPath, path));
	}

	private captureLocal(work: () => Promise<void>): Promise<void> {
		return this.session.enqueue(async () => {
			await work();
			this.schedule();
		});
	}

	syncNow(): Promise<void> {
		if (!this.active) {
			return Promise.resolve();
		}

		const { signal } = this.connection;
		if (this.running) {
			if (this.running.signal === signal) {
				return this.running.task;
			}

			return this.running.task.then(() => this.syncNow());
		}

		const task = this.connectionTask((current) => this.synchronize(current)).finally(() => {
			this.running = undefined;
		});
		this.running = { signal, task };

		return task;
	}

	private async synchronize(signal: AbortSignal): Promise<void> {
		await this.session.enqueue(() => {
			if (this.lifecycle.phase === "offline") {
				this.lifecycle = { phase: "preparing" };
			}
			this.state.emit("syncing");
			return this.session.recovery.run();
		}, signal);
		signal.throwIfAborted();
		await this.connection.connect();
		signal.throwIfAborted();
		this.presence.connect();

		this.needsReconcile = false;
		const initial = await this.options.api.snapshot();
		const confirmed = await this.session.reconcile.initialize(initial, signal);
		signal.throwIfAborted();
		if (!confirmed) {
			this.pause();
			return;
		}

		await this.session.enqueue(() => {
			this.forgetExcludedDocs();
			signal.throwIfAborted();
			this.lifecycle = { phase: "ready" };
		}, signal);
		await this.sendPending.run(signal);
		signal.throwIfAborted();

		const latest = await this.options.api.snapshot();
		await this.session.reconcile.run(latest, signal);
		signal.throwIfAborted();
		this.state.emitProgress();
		this.scheduler.succeeded();
		this.schedulePending();
		await Promise.all(this.incomingTasks);
	}

	private runScheduled(): void {
		if (this.lifecycle.phase === "ready") {
			void this.connectionTask(async (signal) => {
				await this.sendPending.run(signal);
				await this.session.enqueue(() => this.state.emitProgress(), signal);
				this.schedulePending();
			});
			if (!this.needsReconcile) {
				return;
			}
		}

		void this.syncNow();
	}

	private async connectionTask(work: (signal: AbortSignal) => void | Promise<void>): Promise<void> {
		const { signal } = this.connection;
		try {
			await work(signal);
		} catch (error) {
			if (!signal.aborted) {
				this.failed(error);
			}
		}
	}

	private forgetExcludedDocs(): void {
		for (const file of this.state.data.files) {
			const doc = this.documents.get(file.id);
			if (doc && isExcluded(file.path, this.state.data.exclusions)) {
				this.presence.forgetDoc(doc);
			}
		}
	}

	private schedulePending(): void {
		const hasPending = this.state.hasPending();
		if (hasPending || this.needsReconcile) {
			this.schedule();
		}
	}

	private failed(error: unknown): void {
		if (error instanceof DocumentNotFoundError) {
			this.requestReconcile(100);

			return;
		}

		if (!(error instanceof ConnectionError)) {
			this.disconnect({ phase: "error", error });
			this.state.emit("error", error);

			return;
		}

		this.disconnect({ phase: "offline", error });
		this.state.emit("offline", error);
		this.scheduler.retry();
	}

	private schedule(delay?: number): void {
		if (!this.active) {
			return;
		}

		this.scheduler.schedule(delay);
	}

	private requestReconcile(delay?: number): void {
		this.needsReconcile = true;
		this.schedule(delay);
	}

	private disconnect(next: Lifecycle): void {
		this.lifecycle = next;
		this.scheduler.cancel();
		this.presence.disconnect();
		this.connection.disconnect();
	}

	private syncedFileByPath(path: string): LocalFile | undefined {
		const file = this.state.data.files.find((candidate) => candidate.path === path);

		return this.synced(file);
	}

	private syncedFileByDoc(doc: Y.Doc): LocalFile | undefined {
		const file = this.state.data.files.find(
			(candidate) => this.documents.get(candidate.id) === doc,
		);

		return this.synced(file);
	}

	private synced(file: LocalFile | undefined): LocalFile | undefined {
		if (!file || isExcluded(file.path, this.state.data.exclusions)) {
			return undefined;
		}

		return file;
	}

	private queued(): void {
		const { lifecycle } = this;
		switch (lifecycle.phase) {
			case "offline":
			case "error":
				this.state.emit(lifecycle.phase, lifecycle.error);
				break;
			case "paused":
				this.state.emit("paused");
				break;
			case "preparing":
			case "ready":
				this.state.emit("syncing");
				break;
			case "disposed":
				break;
		}
	}

	private editorChanged(file: LocalFile, doc: Y.Doc): void {
		void this.session
			.enqueue(async () => {
				if (
					this.lifecycle.phase === "disposed" ||
					isExcluded(file.path, this.state.data.exclusions)
				) {
					return;
				}
				// The document was replaced or deleted while this edit waited; the editor's save captures the text instead.
				if (this.documents.get(file.id) !== doc) {
					return;
				}

				await this.session.changes.editorChanged(file, doc);
				this.schedule();
			})
			.catch((error: unknown) => this.state.emit("error", error));
	}

	private receive(message: SyncNotification): void {
		const task = this.connectionTask((signal) => this.handleMessage(message, signal));
		this.incomingTasks.add(task);
		void task.finally(() => this.incomingTasks.delete(task));
	}

	private handleMessage(message: SyncNotification, signal: AbortSignal): void | Promise<void> {
		switch (message.type) {
			case "presence":
				this.presence.receive(message);
				break;
			case "settings":
				this.requestReconcile();
				break;
			case "changed":
			case "text":
				return this.receiveChange(message, signal);
			case "r2":
				return this.session.enqueue(async () => {
					this.state.data.r2Revision = Math.max(this.state.data.r2Revision, message.revision);
					await this.state.persist();
					signal.throwIfAborted();
					this.state.emitProgress();
				}, signal);
		}
	}

	private async receiveChange(
		message: Extract<SyncNotification, { type: "changed" | "text" }>,
		signal: AbortSignal,
	): Promise<void> {
		const fetched = await this.session.receive.fetchChange(message);
		await this.session.enqueue(async () => {
			// Before initial reconciliation the remote path may still belong to an unmatched local file.
			if (!this.state.data.initialized || this.hasConflictingOperation(message)) {
				this.requestReconcile();
				return;
			}

			if (!isExcluded(fetched.file.path, this.state.data.exclusions)) {
				const applied = await this.session.receive.run(fetched);
				if (!applied) {
					this.needsReconcile = true;
				}
			}

			this.state.data.revision = Math.max(this.state.data.revision, message.revision);
			await this.state.persist();
			signal.throwIfAborted();
			this.state.emitProgress();
			this.schedulePending();
		}, signal);
	}

	private hasConflictingOperation(
		message: Extract<SyncNotification, { type: "changed" | "text" }>,
	): boolean {
		return this.state.data.pending.some(
			(op) => op.fileId === message.fileId && (message.type !== "text" || !isTextEdit(op)),
		);
	}
}
