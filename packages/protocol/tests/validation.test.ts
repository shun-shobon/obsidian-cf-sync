import * as v from "valibot";
import { describe, expect, it } from "vitest";

import {
	clientMessageSchema,
	serverMessageSchema,
	operationResultSchema,
	operationSchema,
	pathSchema,
	snapshotSchema,
} from "../src/index";

const opId = "920b5878-2867-47ad-81a8-68cbb2681303";
const fileId = "7ae76e93-bd8c-4e62-8481-3c589ffeb07a";

function deletion(baseRevision: number) {
	return { type: "delete", opId, fileId, baseRevision };
}

describe("wire validation boundaries", () => {
	it.each([NaN, Infinity, -Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
		"rejects an invalid operation revision: %s",
		(revision) => {
			expect(v.safeParse(operationSchema, deletion(revision)).success).toBe(false);
		},
	);

	it("keeps valid revisions and strips unknown wire fields", () => {
		const input = { ...deletion(Number.MAX_SAFE_INTEGER), unexpected: "discard" };
		const result = v.parse(operationSchema, input);

		expect(result).toEqual(deletion(Number.MAX_SAFE_INTEGER));
	});

	it("distinguishes nullable acknowledgement fields from an omitted conflict reason", () => {
		const result = {
			opId,
			revision: 1,
			previousRevision: null,
			previousPathRevision: null,
			file: null,
			conflict: false,
		};

		expect(v.parse(operationResultSchema, result)).toEqual(result);
		expect(v.safeParse(operationResultSchema, { ...result, conflictReason: null }).success).toBe(
			false,
		);
		expect(
			v.safeParse(operationResultSchema, { ...result, conflictReason: "unknown" }).success,
		).toBe(false);
		for (const conflictReason of ["move-rejected", "edit-preserved", "content-preserved"]) {
			expect(v.parse(operationResultSchema, { ...result, conflictReason }).conflictReason).toBe(
				conflictReason,
			);
		}
	});

	it("rejects negative revisions in snapshots, acknowledgements and notifications", () => {
		const snapshot = { revision: 1, r2Revision: 0, exclusions: [], files: [] };
		for (const field of ["revision", "r2Revision"]) {
			expect(v.is(snapshotSchema, { ...snapshot, [field]: -1 })).toBe(false);
		}

		const ack = {
			opId,
			revision: 1,
			previousRevision: 0,
			previousPathRevision: 0,
			file: null,
			conflict: false,
		};
		for (const field of ["revision", "previousRevision", "previousPathRevision"]) {
			expect(v.is(operationResultSchema, { ...ack, [field]: -1 })).toBe(false);
		}
		expect(v.is(serverMessageSchema, { type: "r2", revision: -1 })).toBe(false);
	});

	it.each([{ size: -1 }, { revision: -1 }, { pathRevision: -1 }, { digest: "broken" }])(
		"rejects malformed file metadata %j",
		(invalid) => {
			const file = {
				id: fileId,
				path: "note.md",
				kind: "text",
				revision: 1,
				pathRevision: 1,
				size: 0,
				digest: "0".repeat(64),
				conflict: false,
			};
			expect(
				v.is(snapshotSchema, {
					revision: 1,
					r2Revision: 0,
					files: [{ ...file, ...invalid }],
					exclusions: [],
				}),
			).toBe(false);
		},
	);

	it("enforces the R2 path byte budget for multibyte characters", () => {
		const allowed = "日".repeat(323) + ".md";
		const oversized = "日".repeat(324) + ".md";

		expect(v.safeParse(pathSchema, allowed).success).toBe(true);
		expect(v.safeParse(pathSchema, oversized).success).toBe(false);
	});
});

describe("realtime message validation", () => {
	const presence = {
		type: "presence",
		fileId,
		clientId: 1,
		name: "Desktop",
		cursor: { anchor: "AA==", head: "AA==" },
	};
	it("validates presence and strips claimed device identity from client input", () => {
		expect(v.parse(clientMessageSchema, { ...presence, deviceId: opId })).toEqual(presence);
		expect(v.safeParse(serverMessageSchema, { ...presence, deviceId: opId }).success).toBe(true);
		expect(
			v.safeParse(clientMessageSchema, { ...presence, fileId: null, cursor: null }).success,
		).toBe(true);
	});
	it.each([
		{ clientId: -1 },
		{ clientId: 1.5 },
		{ cursor: { anchor: "x".repeat(1025), head: "AA==" } },
	])("rejects invalid presence fields %j", (fields) => {
		expect(v.safeParse(clientMessageSchema, { ...presence, ...fields }).success).toBe(false);
	});
	it("requires an operation error to identify both the operation and retry behavior", () => {
		expect(
			v.safeParse(serverMessageSchema, {
				type: "operation-error",
				opId,
				message: "excluded",
				retryable: false,
			}).success,
		).toBe(true);
		expect(
			v.safeParse(serverMessageSchema, { type: "operation-error", opId, message: "excluded" })
				.success,
		).toBe(false);
	});
});
