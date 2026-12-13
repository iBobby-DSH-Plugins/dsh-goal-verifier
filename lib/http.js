// src/http.ts
function jsonResponse(res, status, body) {
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store"
	});
	res.end(JSON.stringify(body));
}
function queryParam(req, key) {
	try {
		return new URL(req.url ?? "/", "http://goal-verifier.local").searchParams.get(key)?.trim() ?? "";
	} catch {
		return "";
	}
}
async function readJsonBody(req, limit = 65536) {
	return await new Promise((resolve) => {
		const chunks = [];
		let total = 0;
		let settled = false;
		const finish = (result) => {
			if (settled) return;
			settled = true;
			resolve(result);
		};
		req.on("data", (chunk) => {
			if (settled) return;
			const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
			total += buf.length;
			if (total > limit) {
				finish({
					ok: false,
					status: 413,
					error: "request body too large"
				});
				return;
			}
			chunks.push(buf);
		});
		req.on("end", () => {
			if (settled) return;
			const text = Buffer.concat(chunks).toString("utf8").trim();
			if (text.length === 0) {
				finish({
					ok: false,
					status: 400,
					error: "empty request body"
				});
				return;
			}
			try {
				finish({
					ok: true,
					value: JSON.parse(text)
				});
			} catch {
				finish({
					ok: false,
					status: 400,
					error: "invalid json body"
				});
			}
		});
		req.on("error", () => {
			finish({
				ok: false,
				status: 400,
				error: "failed to read request body"
			});
		});
	});
}
export { jsonResponse, queryParam, readJsonBody };

//# sourceMappingURL=http.js.map