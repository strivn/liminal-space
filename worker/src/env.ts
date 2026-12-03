export type Env = {
	DB: D1Database;
	ACCESS_TEAM_DOMAIN: string;
	SYNC_AUD: string;
	SYNC_CLIENT_ID: string;
	JWKS_COOLDOWN_SECONDS?: string;
	OWNER_AUD: string;
	OWNER_EMAIL: string;
	SITE_ORIGIN: string;
	GITHUB_DISPATCH_TOKEN: string;
	GITHUB_REPOSITORY: string;
	GITHUB_API: string;
	MCP_AUD: string;
	ANTHROPIC_API: string;
	ANTHROPIC_API_KEY?: string;
	VAPID_PUBLIC_KEY?: string;
	VAPID_PRIVATE_KEY?: string;
	PUSH_SERVICE_ORIGIN?: string;
	PUSH_TIMEOUT_MS?: string;
};

export type RequestLog = {
	method: string;
	path: string;
	status: number;
	reason?: string;
	queries: number;
	rowsRead: number;
	rowsWritten: number;
};
