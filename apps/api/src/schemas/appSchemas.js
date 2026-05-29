const { z } = require("zod");
const { GITLAB_REPO_URL_ERROR, isValidGitLabRepoUrl } = require("@appforge/shared/gitlab");

const createAppSchema = z.object({
  description: z.string().trim().max(4000).optional().default(""),
  name: z.string().trim().min(1, "Project name is required").max(80),
  repoUrl: z
    .string()
    .trim()
    .optional()
    .default("")
    .refine((value) => !value || isValidGitLabRepoUrl(value), {
      message: GITLAB_REPO_URL_ERROR,
    }),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/, "Project slug is invalid"),
  teamName: z.string().trim().max(80).optional().default(""),
  visibility: z.string().trim().optional().default("team"),
  deployMethod: z.string().trim().optional().default("docker-compose"),
});

const updateAppSchema = z.object({
  description: z.string().trim().max(4000).optional().default(""),
  name: z.string().trim().min(1, "Project name is required").max(80),
  repoUrl: z
    .string()
    .trim()
    .optional()
    .default("")
    .refine((value) => !value || isValidGitLabRepoUrl(value), {
      message: GITLAB_REPO_URL_ERROR,
    }),
  teamName: z.string().trim().max(80).optional().default(""),
  visibility: z.string().trim().optional().default("team"),
});

const cursorAgentRunSchema = z.object({
  activeFile: z.string().trim().max(500).optional().default(""),
  prompt: z.string().trim().min(1, "Prompt is required").max(12000),
});

const runTriggerSchema = z.object({
  action: z.enum(["start", "stop"]).optional().default("start"),
});

function parseBody(schema, body) {
  const result = schema.safeParse(body || {});
  if (result.success) return result.data;

  const error = new Error(result.error.issues[0]?.message || "Invalid request body");
  error.status = 400;
  throw error;
}

module.exports = {
  createAppSchema,
  cursorAgentRunSchema,
  parseBody,
  runTriggerSchema,
  updateAppSchema,
};
