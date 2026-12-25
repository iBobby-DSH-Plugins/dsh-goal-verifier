// src/host-contract.ts
/** Desktop mounts these services inside the agent's retained preset.
* Other compositions may provide them directly or on the host. */
function agentService(ctx, agent, name) {
	return ctx.get("agentPresets")?.serviceFor?.(agent, name) ?? agent.ctx.get?.(name) ?? ctx.get(name);
}
/** Read Plan Mode state across preset-isolated or root planMode services. */
function isPlanModeActive(ctx, agent) {
	try {
		const plan = agentService(ctx, agent, "planMode")?.get(agent);
		return (plan?.pending ?? plan?.active) === true;
	} catch {
		return true;
	}
}
/** Check whether a goal may receive automatic verification / continuation. */
function drivable(goal) {
	return goal !== void 0 && goal.phase === "active" && goal.activation === "armed";
}
/** One scope for model-visible execution rules and the TODO description. */
function goalExecutionActive(ctx, agent) {
	return agent.session.header.origin !== "subagent" && !agent.session.header.delegationDepth && ctx.agents.get(agent.id) === agent && drivable(ctx.goals.get(agent)) && !isPlanModeActive(ctx, agent);
}
export { agentService, drivable, goalExecutionActive, isPlanModeActive };

//# sourceMappingURL=host-contract.js.map