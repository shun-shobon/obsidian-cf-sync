import type { Content, FileRecord, Operation } from "@cf-sync/protocol";

import { ApplicationError } from "../../domain/errors";
import { TEXT_CHUNK_SIZE } from "../../domain/vault-state";
import type {
	FileWrite,
	OperationOutcome,
	OperationState,
	StoredFile,
} from "../../domain/vault-state";
import type { BlobStorage } from "../../infra/blob-storage";
import type { VaultRepository } from "../../infra/vault-repository";
import { allocateConflictPath, hasPathCollision } from "../../service/path-conflicts";
import { mergeText } from "../../service/text-content";

type ContentOperation = Extract<Operation, { type: "create" | "edit" }>;

type FileBase = Omit<FileRecord, "kind" | "digest" | "size">;

interface ContentTarget {
	id: string;
	path: string;
	merge: boolean;
	conflict: boolean;
}

export async function applyContentChange(
	operation: ContentOperation,
	{ current, files, nextRevision }: OperationState,
	repository: VaultRepository,
	blobs: BlobStorage,
): Promise<OperationOutcome> {
	const previous = current ?? (await repository.deletedText(operation.fileId));
	if (operation.type === "create" && previous) {
		throw new ApplicationError("conflict", "File id already exists");
	}

	const target = resolveTarget(operation, current, files);
	let pathRevision = nextRevision;
	let conflict = target.conflict;

	if (target.merge && current) {
		pathRevision = current.file.pathRevision;
		conflict ||= current.file.conflict;
	}

	let previousText: string | undefined;
	if (operation.content.kind === "text" && previous && !("blob" in previous)) {
		previousText = await repository.textUpdate(previous);
	}

	const base = {
		id: target.id,
		path: target.path,
		revision: nextRevision,
		pathRevision,
		conflict,
	};
	const write = await prepareWrite(operation.content, previousText, blobs, base);
	const changes = { writes: [write], dirty: new Set([target.path]) };

	if (target.conflict) {
		return { file: write.stored.file, conflictReason: "content-preserved", changes };
	}

	return { file: write.stored.file, changes };
}

function resolveTarget(
	operation: ContentOperation,
	current: StoredFile | undefined,
	files: StoredFile[],
): ContentTarget {
	const path = current?.file.path ?? operation.path;
	const deleted = operation.type === "edit" && !current;
	const changedKind = current !== undefined && current.file.kind !== operation.content.kind;
	const changedBlob = hasStaleBlobEdit(operation, current);
	const occupied = !current && hasPathCollision(path, files);

	if (deleted || changedKind || changedBlob || occupied) {
		const id = crypto.randomUUID();

		return { id, path: allocateConflictPath(path, files, id), merge: false, conflict: true };
	}

	return {
		id: operation.fileId,
		path,
		merge: operation.type === "edit" && Boolean(current),
		conflict: false,
	};
}

function hasStaleBlobEdit(operation: ContentOperation, current: StoredFile | undefined): boolean {
	if (!current || operation.type !== "edit") {
		return false;
	}

	if (operation.content.kind !== "blob") {
		return false;
	}

	return operation.baseRevision !== current.file.revision;
}

async function prepareWrite(
	content: Content,
	previousText: string | undefined,
	blobs: BlobStorage,
	base: FileBase,
): Promise<FileWrite> {
	if (content.kind === "blob") {
		await blobs.validate(content.blob);
		const file = {
			...base,
			kind: "blob" as const,
			digest: content.blob.digest,
			size: content.blob.size,
		};

		return { stored: { file, blob: content.blob } };
	}

	const merged = await mergeText(content.update, previousText);
	const file = { ...base, kind: "text" as const, digest: merged.digest, size: merged.size };
	const chunks = Math.ceil(merged.update.length / TEXT_CHUNK_SIZE);

	return { stored: { file, chunks }, update: merged.update };
}
