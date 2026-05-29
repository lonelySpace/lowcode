const { z } = require("zod");

const httpsUrlSchema = z
  .string()
  .trim()
  .refine((value) => !value || /^https?:\/\/.+/i.test(value), {
    message: "请输入有效的 URL",
  });

const updateSettingsSchema = z.object({
  appDeployGatewayPublicUrl: httpsUrlSchema.optional(),
  appGatewayPublicUrl: httpsUrlSchema.optional(),
  cursorApiKey: z.string().trim().max(500).optional(),
  cursorModel: z.string().trim().min(1).max(80).optional(),
  gitlabBaseUrl: httpsUrlSchema.optional(),
  gitlabInternalUrl: httpsUrlSchema.optional(),
  gitlabToken: z.string().trim().max(500).optional(),
});

function parseBody(schema, body) {
  const result = schema.safeParse(body || {});
  if (result.success) return result.data;

  const error = new Error(result.error.issues[0]?.message || "Invalid request body");
  error.status = 400;
  throw error;
}

module.exports = {
  parseBody,
  updateSettingsSchema,
};
