// src/host-contract.ts
/** Desktop mounts these services inside the agent's retained preset.
* Other compositions may provide them directly or on the host. */
function agentService(ctx, agent, name) {
	return ctx.get("agentPresets")?.serviceFor?.(agent, name) ?? agent.ctx.get?.(name) ?? ctx.get(name);
}
export { agentService };

//# sourceMappingURL=host-contract.js.map