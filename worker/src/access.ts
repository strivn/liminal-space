import {
	createRemoteJWKSet,
	errors,
	type JWTPayload,
	type JWTVerifyGetKey,
	jwtVerify,
} from "jose";
import type { Env } from "./env.ts";

type AccessCheck =
	| { ok: true }
	| { ok: false; status: 403 | 503; reason: string };

const DEFAULT_COOLDOWN_SECONDS = 60;

const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function keySetFor(env: Env) {
	const certsUrl = new URL(`${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`);
	let cooldownSeconds = DEFAULT_COOLDOWN_SECONDS;
	if (env.JWKS_COOLDOWN_SECONDS !== undefined) {
		const configured = Number(env.JWKS_COOLDOWN_SECONDS);
		if (Number.isFinite(configured) && configured >= 0) {
			cooldownSeconds = configured;
		}
	}
	const key = `${certsUrl.href} ${cooldownSeconds}`;
	let keySet = keySets.get(key);
	if (keySet === undefined) {
		keySet = createRemoteJWKSet(certsUrl, {
			cooldownDuration: cooldownSeconds * 1000,
		});
		keySets.set(key, keySet);
	}
	return keySet;
}

function failureReason(error: unknown) {
	if (error instanceof errors.JOSEError) {
		return `${error.code}: ${error.message}`;
	}
	if (error instanceof Error) {
		return error.name;
	}
	return "unknown error";
}

type VerifiedToken =
	| { ok: true; payload: JWTPayload }
	| { ok: false; status: 403 | 503; reason: string };

async function verifyAccessToken(
	request: Request,
	env: Env,
	audience: string,
): Promise<VerifiedToken> {
	const token = request.headers.get("Cf-Access-Jwt-Assertion");
	if (!token) {
		return {
			ok: false,
			status: 403,
			reason: "no Cf-Access-Jwt-Assertion header",
		};
	}
	return verifyToken(token, env, audience);
}

async function verifyToken(
	token: string,
	env: Env,
	audience: string,
): Promise<VerifiedToken> {
	const keySet = keySetFor(env);
	let keysUnavailable = false;
	const getKey: JWTVerifyGetKey = async (header, flattened) => {
		try {
			return await keySet(header, flattened);
		} catch (error) {
			const noKeyForToken =
				error instanceof errors.JWKSNoMatchingKey ||
				error instanceof errors.JWKSMultipleMatchingKeys;
			if (!noKeyForToken) {
				keysUnavailable = true;
			}
			throw error;
		}
	};

	try {
		const verified = await jwtVerify(token, getKey, {
			algorithms: ["RS256"],
			issuer: env.ACCESS_TEAM_DOMAIN,
			audience: audience,
			requiredClaims: ["exp"],
		});
		return { ok: true, payload: verified.payload };
	} catch (error) {
		if (keysUnavailable) {
			return {
				ok: false,
				status: 503,
				reason: `Access's keys can't be fetched (${failureReason(error)})`,
			};
		}
		return { ok: false, status: 403, reason: failureReason(error) };
	}
}

export async function checkSyncToken(
	request: Request,
	env: Env,
): Promise<AccessCheck> {
	if (!env.SYNC_AUD || !env.SYNC_CLIENT_ID) {
		return {
			ok: false,
			status: 403,
			reason: "SYNC_AUD or SYNC_CLIENT_ID is not set",
		};
	}
	const verified = await verifyAccessToken(request, env, env.SYNC_AUD);
	if (!verified.ok) {
		return verified;
	}
	const payload = verified.payload;

	if (payload.email !== undefined) {
		return { ok: false, status: 403, reason: "a person's login token" };
	}
	if (payload.common_name !== env.SYNC_CLIENT_ID) {
		return {
			ok: false,
			status: 403,
			reason: "common_name is not the sync client id",
		};
	}
	return { ok: true };
}

function notOwnerReason(payload: JWTPayload, env: Env): string | null {
	if (payload.common_name !== undefined) {
		return "a service token";
	}
	if (payload.email !== env.OWNER_EMAIL) {
		return "email is not the owner's";
	}
	return null;
}

function cookieValue(request: Request, name: string): string | null {
	const header = request.headers.get("Cookie");
	if (header === null) {
		return null;
	}
	for (const part of header.split(";")) {
		const pair = part.trim();
		const equals = pair.indexOf("=");
		if (equals > 0 && pair.slice(0, equals) === name) {
			return pair.slice(equals + 1);
		}
	}
	return null;
}

function hasAudience(payload: JWTPayload, audience: string) {
	if (Array.isArray(payload.aud)) {
		return payload.aud.includes(audience);
	}
	return payload.aud === audience;
}

async function checkOwnerCookie(
	request: Request,
	env: Env,
): Promise<AccessCheck> {
	const token = cookieValue(request, "CF_Authorization");
	if (!token) {
		return { ok: false, status: 403, reason: "no CF_Authorization cookie" };
	}
	const verified = await verifyToken(token, env, env.OWNER_AUD);
	if (!verified.ok) {
		return {
			ok: false,
			status: verified.status,
			reason: `CF_Authorization cookie: ${verified.reason}`,
		};
	}
	const reason = notOwnerReason(verified.payload, env);
	if (reason !== null) {
		return {
			ok: false,
			status: 403,
			reason: `CF_Authorization cookie: ${reason}`,
		};
	}
	if (isConnectorToken(verified.payload, env)) {
		return { ok: false, status: 403, reason: CONNECTOR_ON_OWNER_ROUTE };
	}
	return { ok: true };
}

const CONNECTOR_ON_OWNER_ROUTE = "a connector token was used on an owner route";

function isConnectorToken(payload: JWTPayload, env: Env) {
	return Boolean(env.MCP_AUD) && hasAudience(payload, env.MCP_AUD);
}

export async function checkOwnerToken(
	request: Request,
	env: Env,
): Promise<AccessCheck> {
	if (!env.OWNER_AUD || !env.OWNER_EMAIL) {
		return {
			ok: false,
			status: 403,
			reason: "OWNER_AUD or OWNER_EMAIL is not set",
		};
	}
	const verified = await verifyAccessToken(request, env, env.OWNER_AUD);
	if (!verified.ok) {
		return verified;
	}
	const reason = notOwnerReason(verified.payload, env);
	if (reason !== null) {
		return { ok: false, status: 403, reason: reason };
	}
	if (isConnectorToken(verified.payload, env)) {
		return { ok: false, status: 403, reason: CONNECTOR_ON_OWNER_ROUTE };
	}

	return checkOwnerCookie(request, env);
}

export async function checkConnectorToken(
	request: Request,
	env: Env,
): Promise<AccessCheck> {
	if (!env.MCP_AUD || !env.OWNER_EMAIL) {
		return {
			ok: false,
			status: 503,
			reason: "misconfigured: MCP_AUD or OWNER_EMAIL is not set",
		};
	}
	const verified = await verifyAccessToken(request, env, env.MCP_AUD);
	if (!verified.ok) {
		return verified;
	}
	const reason = notOwnerReason(verified.payload, env);
	if (reason !== null) {
		return { ok: false, status: 403, reason: reason };
	}
	return { ok: true };
}
