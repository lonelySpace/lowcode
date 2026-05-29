const { Cursor } = require("@cursor/sdk");

async function main() {
  const apiKey = (process.env.CURSOR_API_KEY || "").trim();
  if (!apiKey) {
    console.log("RESULT missing_key");
    process.exit(1);
  }

  try {
    const models = await Cursor.models.list({ apiKey });
    console.log("RESULT models_ok", models.length, models.slice(0, 3).map((m) => m.id).join(","));
  } catch (error) {
    const root = error.cause || error;
    const json = typeof root.toJSON === "function" ? root.toJSON() : {};
    console.log(
      "RESULT models_fail",
      JSON.stringify({
        name: root.name || error.name,
        code: root.code || json.code,
        status: root.status || json.status,
        message: root.message || error.message,
        operation: json.operation,
      }),
    );
    process.exit(1);
  }
}

main();
