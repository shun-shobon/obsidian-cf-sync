import { calculatePKCECodeChallenge } from "oauth4webapi";
import * as v from "valibot";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { authStateSchema, metadataSchema } from "../src/domain/auth-state";
import type { AuthState } from "../src/domain/auth-state";
import { serverOrigin } from "../src/domain/server-origin";
import { setLanguage } from "../src/i18n";
import { OAuthClient, tokenResponseSchema } from "../src/infra/auth/oauth-client";
import type { HttpRequest, HttpResponse, Transport } from "../src/infra/http/transport";

const serverOriginMessage = "サーバーはパスを含まない HTTPS URL を指定してください";

beforeEach(() => setLanguage("ja"));
afterEach(() => setLanguage("en"));

const resource = "https://sync.example.com/api";
const resourceMetadataUrl =
	"https://sync.example.com/.well-known/cloudflare-access-protected-resource/api";

const metadata = {
	issuer: "https://team.cloudflareaccess.com",
	authorization_endpoint: "https://team.cloudflareaccess.com/authorize",
	token_endpoint: "https://team.cloudflareaccess.com/token",
	registration_endpoint: "https://team.cloudflareaccess.com/register",
};

function setup(save: () => Promise<void> = async () => {}) {
	const requests: HttpRequest[] = [];
	let saves = 0;
	const state: AuthState = {};
	const transport: Transport = async (request): Promise<HttpResponse> => {
		requests.push(request);
		if (request.url === resource) {
			return {
				status: 401,
				headers: { "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"` },
				text: "",
				bytes: new ArrayBuffer(0),
			};
		}

		let result: unknown = metadata;
		if (request.url === resourceMetadataUrl) {
			result = { resource, authorization_servers: [metadata.issuer] };
		}

		if (request.url === metadata.registration_endpoint) {
			result = { client_id: "client" };
		}
		if (request.url === metadata.token_endpoint) {
			result = {
				access_token: "oauth:secret",
				refresh_token: "refresh",
				expires_in: 900,
				token_type: "Bearer",
			};
		}

		return { status: 200, headers: {}, text: JSON.stringify(result), bytes: new ArrayBuffer(0) };
	};
	return {
		state,
		requests,
		client: new OAuthClient("https://sync.example.com", state, transport, async () => {
			saves++;
			await save();
		}),
		saves: () => saves,
	};
}

describe("Managed OAuth", () => {
	it("persists public PKCE S256 login state before opening browser, exchanges once", async () => {
		const { client, state, requests, saves } = setup();
		const url = new URL(await client.begin());
		expect(url.searchParams.get("code_challenge_method")).toBe("S256");
		expect(url.searchParams.get("code_challenge")).toBe(
			await calculatePKCECodeChallenge(state.pending!.verifier),
		);
		expect(url.searchParams.get("resource")).toBe("https://sync.example.com/api");
		expect(saves()).toBe(1);
		expect(JSON.parse(requests[3]!.body as string)).toMatchObject({
			token_endpoint_auth_method: "none",
			resource,
		});
		const params = { code: "code", state: state.pending!.state };
		await client.finish(params);
		expect(await client.token()).toBe("oauth:secret");
		const exchangeRequest = requests.find((request) => request.url === metadata.token_endpoint);
		const exchangeBody = new URLSearchParams(exchangeRequest!.body as string);
		expect(exchangeBody.get("resource")).toBe(resource);
		await expect(client.finish(params)).rejects.toThrow("無効");
	});

	it("rejects a mismatching callback without consuming a valid login", async () => {
		const { client, state, requests } = setup();
		await client.begin();
		await expect(client.finish({ code: "evil", state: "bad" })).rejects.toThrow("無効");
		expect(state.pending).toBeDefined();
		expect(requests).toHaveLength(4);
	});

	it("refreshes concurrent requests once and retains rotated token on disk", async () => {
		const { client, state, requests } = setup();
		await client.begin();
		await client.finish({ code: "code", state: state.pending!.state });
		state.tokens!.expiresAt = 0;
		const tokens = await Promise.all([client.token(), client.token(), client.token()]);
		expect(tokens).toEqual(["oauth:secret", "oauth:secret", "oauth:secret"]);
		const tokenRequests = requests.filter((request) => request.url === metadata.token_endpoint);
		expect(tokenRequests).toHaveLength(2);

		for (const request of tokenRequests) {
			const body = new URLSearchParams(request.body as string);
			expect(body.get("resource")).toBe(resource);
		}
	});

	it("validates HTTPS server origins", () => {
		expect(serverOrigin("https://sync.example.com/")).toBe("https://sync.example.com");
		expect(() => serverOrigin("http://sync.example.com")).toThrow(serverOriginMessage);
		expect(() => serverOrigin("https://sync.example.com/api")).toThrow(serverOriginMessage);
		expect(() => serverOrigin("https://user:pass@sync.example.com")).toThrow(serverOriginMessage);
	});

	it("refuses expired callbacks and keeps token secrets out of authorization URLs", async () => {
		const { client, state } = setup();
		const url = await client.begin();
		state.pending!.createdAt = Date.now() - 601_000;
		await expect(client.finish({ code: "code", state: state.pending!.state })).rejects.toThrow(
			"期限",
		);
		expect(url).not.toContain("verifier");
		expect(url).not.toContain("refresh_token");
	});

	it("logout during a refresh does not revive the login", async () => {
		const state: AuthState = {
			registration: { metadata, clientId: "client", resource },
			tokens: { accessToken: "old", refreshToken: "refresh", expiresAt: 0 },
		};
		let complete!: (value: Awaited<ReturnType<Transport>>) => void;
		const client = new OAuthClient(
			"https://sync.example.com",
			state,
			() =>
				new Promise((resolve) => {
					complete = resolve;
				}),
			async () => {},
		);
		const refresh = client.token();
		await client.logout();
		complete({
			status: 200,
			headers: {},
			text: JSON.stringify({
				access_token: "new",
				refresh_token: "next",
				expires_in: 900,
				token_type: "Bearer",
			}),
			bytes: new ArrayBuffer(0),
		});
		await expect(refresh).rejects.toThrow("変更");
		expect(state.tokens).toBeUndefined();
	});

	it("ログインの準備中にログアウトしたら認可コードの待ち受けを再開しない", async () => {
		const { client, state } = setup();
		const login = client.begin();
		await client.logout();
		await expect(login).rejects.toThrow("変更");
		expect(state.pending).toBeUndefined();
	});

	it("再ログイン時に以前の認可のリフレッシュトークンを流用しない", async () => {
		const state: AuthState = {
			registration: { metadata, clientId: "new-client", resource },
			pending: { state: "login", verifier: "a".repeat(43), createdAt: Date.now() },
			tokens: { accessToken: "old", refreshToken: "old-refresh", expiresAt: 0 },
		};
		const client = new OAuthClient(
			"https://sync.example.com",
			state,
			async () => ({
				status: 200,
				headers: {},
				bytes: new ArrayBuffer(0),
				text: JSON.stringify({ access_token: "new", expires_in: 900, token_type: "Bearer" }),
			}),
			async () => {},
		);
		await expect(client.finish({ state: "login", code: "code" })).rejects.toThrow("リフレッシュ");
		expect(state.tokens?.accessToken).toBe("old");
	});

	it("再ログイン後に前の認可の更新が失敗しても新しいトークンは有効なままにする", async () => {
		const state: AuthState = {
			registration: { metadata, clientId: "client", resource },
			pending: { state: "login", verifier: "a".repeat(43), createdAt: Date.now() },
			tokens: { accessToken: "old", refreshToken: "old-refresh", expiresAt: 0 },
		};
		let finishRefresh!: (value: HttpResponse) => void;
		const client = new OAuthClient(
			"https://sync.example.com",
			state,
			async (request) => {
				if (new URLSearchParams(request.body as string).get("grant_type") === "refresh_token") {
					return await new Promise<HttpResponse>((done) => {
						finishRefresh = done;
					});
				}
				return {
					status: 200,
					headers: {},
					bytes: new ArrayBuffer(0),
					text: JSON.stringify({
						access_token: "new",
						refresh_token: "new-refresh",
						token_type: "Bearer",
						expires_in: 900,
					}),
				};
			},
			async () => {},
		);
		const refresh = client.token();
		await client.finish({ state: "login", code: "code" });
		finishRefresh({ status: 401, headers: {}, bytes: new ArrayBuffer(0), text: "" });
		await expect(refresh).rejects.toThrow("変更");
		expect(await client.token()).toBe("new");
	});

	it("再ログインを準備している間も現在の認可のクライアントでトークンを更新する", async () => {
		const { client, state, requests } = setup();
		await client.begin();
		await client.finish({ state: state.pending!.state, code: "code" });
		state.tokens!.expiresAt = 0;
		const refresh = client.token();
		const login = client.begin();
		expect(await refresh).toBe("oauth:secret");
		expect(new URL(await login).searchParams.get("client_id")).toBe("client");
		expect(
			requests.filter((request) => request.url === metadata.registration_endpoint),
		).toHaveLength(1);
	});

	it("コールバックの保存中にログアウトしたら認可コードを交換しない", async () => {
		const { client, state, requests } = setup();
		await client.begin();
		const finish = client.finish({ state: state.pending!.state, code: "code" });
		await client.logout();
		await expect(finish).rejects.toThrow("変更");
		expect(requests.some((request) => request.url === metadata.token_endpoint)).toBe(false);
		expect(state.tokens).toBeUndefined();
	});

	it("トークンの保存中にログアウトしたら古いアクセストークンを返さない", async () => {
		let onSave = async () => {};
		const { client, state } = setup(() => onSave());
		await client.begin();
		await client.finish({ state: state.pending!.state, code: "code" });
		state.tokens!.expiresAt = 0;
		onSave = async () => {
			onSave = async () => {};
			await client.logout();
		};
		await expect(client.token()).rejects.toThrow("変更");
		expect(state.tokens).toBeUndefined();
	});
});

describe("authentication validation", () => {
	it.each(["not a URL", "http://team.cloudflareaccess.com/token"])(
		"rejects invalid OAuth endpoints without throwing outside validation: %s",
		(tokenEndpoint) => {
			const result = v.safeParse(metadataSchema, {
				...metadata,
				token_endpoint: tokenEndpoint,
			});

			expect(result.success).toBe(false);
		},
	);

	it.each([Infinity, -Infinity, NaN])(
		"rejects non-finite authentication timestamps: %s",
		(value) => {
			const state = {
				pending: { state: "login", verifier: "a".repeat(43), createdAt: value },
				tokens: { accessToken: "access", refreshToken: "refresh", expiresAt: value },
			};

			expect(v.safeParse(authStateSchema, state).success).toBe(false);
			expect(
				v.safeParse(tokenResponseSchema, {
					access_token: "access",
					expires_in: value,
					token_type: "Bearer",
				}).success,
			).toBe(false);
		},
	);

	it("preserves optional refresh responses and removes unknown stored fields", () => {
		const response = v.parse(tokenResponseSchema, {
			access_token: "access",
			expires_in: 900,
			token_type: "bEaReR",
			extra: "ignored",
		});
		const state = v.parse(authStateSchema, { extra: "ignored" });

		expect(response).toEqual({ access_token: "access", expires_in: 900, token_type: "bEaReR" });
		expect(state).toEqual({});
	});
});
