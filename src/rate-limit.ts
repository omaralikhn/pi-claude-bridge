// Claude Code reports plan usage as SDK rate_limit_event messages, not HTTP
// headers. Rebuilding the unified headers it can supply lets pi's
// after_provider_response consumers read the bridge like the built-in provider.

import type { ProviderResponse } from "@earendil-works/pi-ai";

const HEADER_PREFIX = "anthropic-ratelimit-unified";
const HTTP_OK = 200;

/** Claude Code's own window-name → header-abbreviation table. */
const WINDOW_ABBREVIATIONS: Readonly<Record<string, string>> = {
	five_hour: "5h",
	seven_day: "7d",
	seven_day_overage_included: "7d_oi",
};

type UsageWindow = { utilization?: number; resetsAt?: number };

export type RateLimitInfo = {
	status?: string;
	resetsAt?: number;
	rateLimitType?: string;
	overageStatus?: string;
	overageResetsAt?: number;
	unifiedWindows?: Record<string, UsageWindow | undefined>;
};

/** Highest warning step notified per rate-limit window. Module-level because one bridge
 *  process serves several pi sessions and subagents, each opening fresh queries, and
 *  each query would otherwise warn again at the same utilization. */
const notifiedWarningSteps = new Map<string, number>();

/** True once per 10% step below 90%, then once per whole percent up to 100%. Records the step. */
export function claimRateLimitWarning(rateLimitType: string, percent: number): boolean {
	const step = percent < 90 ? Math.floor(percent / 10) * 10 : percent;
	const notified = notifiedWarningSteps.get(rateLimitType);
	if (notified !== undefined && step <= notified) return false;
	notifiedWarningSteps.set(rateLimitType, step);
	return true;
}

/** A window back under its threshold, or rejected outright, warns again from its next warning. */
export function rearmRateLimitWarnings(rateLimitType: string): void {
	notifiedWarningSteps.delete(rateLimitType);
}

/** Always 200: a "rejected" status can still be served from overage, so only the status header says so. */
export function rateLimitResponse(info: RateLimitInfo): ProviderResponse {
	const headers: Record<string, string> = {};
	const set = (name: string, value: string | number | undefined) => {
		if (value !== undefined) headers[`${HEADER_PREFIX}-${name}`] = String(value);
	};

	set("status", info.status);
	set("reset", info.resetsAt);
	set("representative-claim", info.rateLimitType);
	set("overage-status", info.overageStatus);
	set("overage-reset", info.overageResetsAt);

	for (const [name, window] of Object.entries(info.unifiedWindows ?? {})) {
		const abbreviation = WINDOW_ABBREVIATIONS[name] ?? name;
		set(`${abbreviation}-utilization`, window?.utilization);
		set(`${abbreviation}-reset`, window?.resetsAt);
	}

	return { status: HTTP_OK, headers };
}
