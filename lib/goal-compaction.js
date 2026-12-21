import { toolPairingBalancedBefore } from "@deepseek-ai/dsh-compaction";
// src/goal-compaction.ts
const TURN_END_RATIO = .85;
/** Mirror DSH Basic's routed pressure and retention budgets for early checks. */
function goalBudgets(config, { config: route }, window, defaultMaxTokens = 0) {
	const policy = config.modelPolicies.find((p) => p.provider === route.provider && p.model === route.model);
	const available = window - (route.maxTokens ?? defaultMaxTokens);
	const threshold = Math.floor(Math.min(window * (policy?.thresholdRatio ?? config.thresholdRatio), available - (policy?.headroomTokens ?? config.headroomTokens)));
	const retain = policy?.retainTokens ?? (policy?.retainRatio !== void 0 ? Math.floor(available * policy.retainRatio) : config.retainTokens ?? Math.floor(available * config.retainRatio));
	return {
		threshold,
		early: Math.ceil(threshold * TURN_END_RATIO),
		retain
	};
}
async function compactGoalTurn(ctx, engine, agent, signal, stillStopping) {
	const session = agent.session;
	const header = session.requestHeader();
	const meter = ctx.get("tokenMeter");
	const normal = () => engine.compactIfNeeded(agent, "pressure", signal);
	if (!header || !meter || !engine.compactRegion || !engine.config.modelPolicies || !ctx.llm.resolveModelInfo) {
		await normal();
		return;
	}
	const { provider, model } = header.config;
	const info = await ctx.llm.resolveModelInfo(provider, model, signal);
	if (!stillStopping()) return;
	if (!info.context) {
		await normal();
		return;
	}
	const { threshold, early, retain } = goalBudgets(engine.config, header, info.context.contextWindow, info.defaultMaxTokens);
	let measurement = meter.measure(session, header);
	if (retain >= early || measurement.totalTokens >= threshold) {
		if (await normal() || retain >= early || !stillStopping()) return;
		measurement = meter.measure(session, header);
	} else if (measurement.totalTokens >= early) {
		const pruner = ctx.get("toolResultPruner");
		if (pruner) {
			pruner.pruneSession(session);
			measurement = meter.measure(session, header);
		}
	}
	if (measurement.totalTokens < early || measurement.totalTokens >= threshold) return;
	const { nodes } = measurement;
	if (!nodes.length) return;
	const first = session.eventAt(nodes[0].seq)?.type === "system/message" ? 1 : 0;
	let prefix = measurement.surfaceTokens - (first ? nodes[0].tokens : 0);
	const head = nodes[first] && session.eventAt(nodes[first].seq);
	if (head?.type === "user/message" && head.data.source.kind === "compact-checkpoint") prefix -= nodes[first].tokens;
	let tail = 0;
	for (let i = nodes.length - 1; i > first; --i) {
		tail += nodes[i].tokens;
		if (tail < retain || !toolPairingBalancedBefore(session, nodes[i].seq)) continue;
		if (prefix - tail < threshold - early) return;
		await engine.compactRegion(nodes[first].seq, nodes[i - 1].seq, agent, signal);
		return;
	}
}
export { compactGoalTurn, goalBudgets };

//# sourceMappingURL=goal-compaction.js.map