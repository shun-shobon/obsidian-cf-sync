import { createRemoteJWKSet, jwtVerify } from "jose";

import { ApplicationError } from "../domain/errors";
import type { Env } from "./env";

let cachedKeys: { issuer: string; resolve: ReturnType<typeof createRemoteJWKSet> } | undefined;

export async function authenticate(request: Request, env: Env): Promise<void> {
	if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) {
		throw new ApplicationError("unavailable", "Access is not configured");
	}

	const assertion = request.headers.get("Cf-Access-Jwt-Assertion");

	if (assertion == null || assertion === "") {
		throw new ApplicationError("unauthenticated", "Access assertion required");
	}

	const issuer = `https://${env.ACCESS_TEAM_DOMAIN}`;
	if (cachedKeys?.issuer !== issuer) {
		cachedKeys = { issuer, resolve: createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`)) };
	}

	try {
		const { payload } = await jwtVerify(assertion, cachedKeys.resolve, {
			issuer,
			audience: env.ACCESS_AUD,
			algorithms: ["RS256"],
			requiredClaims: ["exp", "sub"],
		});
		if (typeof payload.sub === "string") {
			return;
		}
	} catch {
		throw new ApplicationError("unauthenticated", "Invalid Access identity");
	}

	throw new ApplicationError("unauthenticated", "Invalid Access identity");
}
