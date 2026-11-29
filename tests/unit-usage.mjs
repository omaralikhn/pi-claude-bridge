/**
 * Tests for updateUsage in src/usage.ts.
 * Pins: reasoning is read only from the nested output_tokens_details.thinking_tokens
 * shape, never from a flat thinking_tokens or a reasoning_tokens field; reasoning
 * tokens stay out of totalTokens (they are a subset of output_tokens); cachePct
 * divides by zero-safe prompt tokens; and a partial usage frame only overwrites
 * the counters it actually carries.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { updateUsage } from "../src/usage.js";

// pi-ai bills per million tokens, so a rate of 1_000_000 makes one token cost exactly 1
// and keeps the expected totals below readable.
const model = {
	api: "anthropic-messages", provider: "anthropic", id: "claude-haiku-4-5",
	cost: { input: 1_000_000, output: 2_000_000, cacheRead: 0, cacheWrite: 0 },
};

const emptyOutput = () => ({
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
});

describe("updateUsage", () => {
	it("maps the counters and keeps thinking tokens out of the total and the bill", () => {
		const output = emptyOutput();
		const report = updateUsage(output, {
			input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 30, cache_creation_input_tokens: 40,
			output_tokens_details: { thinking_tokens: 40 },
		}, model);

		assert.deepEqual(
			[output.usage.input, output.usage.output, output.usage.cacheRead, output.usage.cacheWrite],
			[10, 100, 30, 40],
		);
		assert.equal(output.usage.reasoning, 40);
		assert.equal(report.reasoning, 40);
		// Thinking tokens are a subset of output_tokens, not additional tokens.
		assert.equal(output.usage.totalTokens, 180);
		// 10 input at 1 plus 100 output at 2. Folding the 40 reasoning tokens into output
		// would bill 290 instead, which is the regression a zero-rate model cannot catch.
		assert.equal(output.usage.cost.total, 210);
	});

	it("ignores flat thinking_tokens and reasoning_tokens, which no SDK version emits", () => {
		const output = emptyOutput();
		// The flat thinking_tokens is the exact shape the old code read; reading either would
		// mean the nesting contract was misunderstood again.
		updateUsage(output, { output_tokens: 100, thinking_tokens: 40, reasoning_tokens: 40 }, model);
		assert.equal(output.usage.reasoning, undefined);
	});

	it("reports the cache share of the prompt, and zero when there is no prompt", () => {
		assert.equal(updateUsage(emptyOutput(), { input_tokens: 25, cache_read_input_tokens: 75 }, model).cachePct, 75);
		assert.equal(updateUsage(emptyOutput(), { output_tokens: 10 }, model).cachePct, 0);
	});

	it("only overwrites counters the frame actually carries", () => {
		const output = emptyOutput();
		output.usage.input = 5;
		// The three call sites read different subsets of the usage shape, so a partial frame must not zero the others.
		updateUsage(output, { output_tokens: 7 }, model);
		assert.equal(output.usage.input, 5);
	});

	it("prices 1h cache writes at twice the base input rate", () => {
		const output = emptyOutput();
		const cachedModel = { ...model, cost: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 1_250_000 } };
		updateUsage(output, {
			cache_creation_input_tokens: 10,
			cache_creation: { ephemeral_1h_input_tokens: 8, ephemeral_5m_input_tokens: 2 },
		}, cachedModel);

		assert.equal(output.usage.cacheWrite1h, 8);
		// 8 tokens at 2x input (16) plus 2 tokens at the 5m cacheWrite rate (2.5).
		assert.equal(output.usage.cost.cacheWrite, 18.5);
	});

	it("keeps the earlier 1h write count for a frame without cache_creation", () => {
		const output = emptyOutput();
		updateUsage(output, { cache_creation_input_tokens: 10, cache_creation: { ephemeral_1h_input_tokens: 10 } }, model);
		updateUsage(output, { output_tokens: 5 }, model);
		assert.equal(output.usage.cacheWrite1h, 10);
	});

	it("omits reasoning for a frame that carries none, even after one that did", () => {
		const output = emptyOutput();
		updateUsage(output, { output_tokens: 100, output_tokens_details: { thinking_tokens: 40 } }, model);
		const report = updateUsage(output, { output_tokens: 120 }, model);

		// output.usage.reasoning deliberately keeps the earlier 40; the report must not,
		// or the debug line reprints a stale count on every later frame.
		assert.equal(report.reasoning, undefined);
		assert.equal(output.usage.reasoning, 40);
	});
});
