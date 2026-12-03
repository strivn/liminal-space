export const MAX_LOG_BYTES = 65_536;
export const MAX_LOG_BODY_EXTRA = 4_096;
export const LOG_DAYS = 30;
export const RUN_ID = /^[0-9A-Za-z-]{1,64}$/;
export const LOG_FILE_NAME = /^(\d{4}-\d{2}-\d{2})\.md$/;

export type ScoutLog = {
	id: string;
	date: string;
	log: string;
	updated: string;
};
