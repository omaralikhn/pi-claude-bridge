import { it } from "node:test";
import assert from "node:assert/strict";
import { createBashTool } from "@earendil-works/pi-coding-agent";
import { QueryContext } from "../src/query-state.js";
import { activateWithMockPi } from "./lib/mock-pi.mjs";

const { __test } = await import("../src/index.js");

const onToolCall = activateWithMockPi().get("tool_call");
const run = (provider, toolName, input) => {
	onToolCall({ type: "tool_call", toolCallId: "t", toolName, input }, { model: { provider } });
	return input;
};

it("bash runs with a 120s default timeout only under the bridge's models", () => {
	assert.deepEqual(run("claude-bridge", "bash", { command: "ls" }), { command: "ls", timeout: 120 });
	assert.deepEqual(run("claude-bridge", "bash", { command: "ls", timeout: 5 }), { command: "ls", timeout: 5 });
	assert.deepEqual(run("claude-bridge", "bash", { command: "ls", background: true }), { command: "ls", background: true });
	assert.deepEqual(run("claude-bridge", "bash", { command: "ls", background: false }), { command: "ls", background: false, timeout: 120 });
	assert.deepEqual(run("claude-bridge", "bash", { command: "ls", background: true, timeout: 5 }), { command: "ls", background: true, timeout: 5 });
	assert.deepEqual(run("claude-bridge", "read", { path: "a" }), { path: "a" });
	assert.deepEqual(run("anthropic", "bash", { command: "ls" }), { command: "ls" });
});

it("tells Claude about the default timeout in pi's bash schema", async () => {
	const { name, description, parameters } = createBashTool(process.cwd());
	const [bash] = await listServedTools([{ name, description, parameters }]);

	assert.deepEqual(bash.inputSchema.properties.timeout, {
		type: "number",
		description: "Timeout in seconds (optional, defaults to 120). The command is killed when it expires, so pass a larger value, such as 600, for a long build or test run.",
	});
	// Only the timeout text differs from what pi declares, and pi's own schema is untouched.
	const { timeout: _served, ...servedRest } = bash.inputSchema.properties;
	const { timeout: piTimeout, ...piRest } = JSON.parse(JSON.stringify(parameters.properties));
	assert.deepEqual(servedRest, piRest);
	assert.deepEqual(bash.inputSchema.required, ["command"]);
	assert.match(piTimeout.description, /no default timeout/);
});

it("serves other tools' timeout and a bash without one as declared", async () => {
	const fetchParameters = { type: "object", properties: { timeout: { type: "number", description: "Seconds to wait" } } };
	const bashParameters = { type: "object", properties: { command: { type: "string" } }, required: ["command"] };
	const served = await listServedTools([
		{ name: "fetch", description: "Fetch a URL", parameters: fetchParameters },
		{ name: "bash", description: "Run a command", parameters: bashParameters },
	]);

	assert.deepEqual(served.map((tool) => tool.inputSchema), [fetchParameters, bashParameters]);
});

/** The tools/list reply Claude Code gets from the bridge's MCP server. */
async function listServedTools(tools) {
	const [server] = Object.values(__test.buildMcpServers(tools, new QueryContext()));
	const pending = new Map();
	const transport = {
		start: async () => {},
		close: async () => {},
		send: async (message) => pending.get(message.id)?.(message),
	};
	await server.instance.connect(transport);
	const request = (id, method, params) => new Promise((resolve) => {
		pending.set(id, resolve);
		transport.onmessage({ jsonrpc: "2.0", id, method, params });
	});
	await request(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0.0" } });
	return (await request(2, "tools/list", {})).result.tools;
}
