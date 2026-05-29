const { Agent } = require("@cursor/sdk");

async function main() {
  const apiKey = process.env.CURSOR_API_KEY || "";
  const cwd = process.env.WORKSPACE_DIR || process.cwd();
  const model = process.env.CURSOR_MODEL || "composer-latest";

  if (!apiKey.trim()) {
    console.log("RESULT missing_key");
    process.exit(1);
  }

  console.log(
    "KEY_META",
    JSON.stringify({
      len: apiKey.length,
      prefix: apiKey.slice(0, 8),
      trimDiff: apiKey.length !== apiKey.trim().length,
      hasQuotes: /["']/.test(apiKey),
    }),
  );

  try {
    const agent = await Agent.create({
      apiKey: apiKey.trim(),
      local: { cwd },
      model: { id: model },
      name: "AppForge auth test",
    });
    const run = await agent.send("Reply with exactly: ok", { local: { force: true } });
    const result = await run.wait();
    agent.close();
    console.log("RESULT ok", result.status);
  } catch (error) {
    const root = error.cause || error;
    console.log(
      "RESULT fail",
      JSON.stringify({
        name: root.name || error.name,
        code: root.code,
        message: (root.message || error.message || "").slice(0, 200),
        status: root.status,
      }),
    );
    process.exit(1);
  }
}

main();
