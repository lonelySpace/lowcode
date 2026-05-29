const fsp = require("fs/promises");
const path = require("path");
const { appWorkspace } = require("../store/jsonStore");
const { safeJoin } = require("./workspaceService");

const RUN_MANIFEST = ".appforge/run.json";

function defaultAppPort(appId) {
  let hash = 0;
  for (const char of String(appId)) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return 18000 + (hash % 1000);
}

const { composeProjectName } = require("./runProject");
const {
  RUNTIME_NETWORK,
  formatDeployTraefikLabelsYaml,
  formatTraefikLabelsYaml,
  gatewayPathFor,
  runtimeNetworkBlock,
} = require("./traefikService");

function dockerRunSpec({ port = 5173, appId } = {}) {
  const resolvedPort = port || (appId ? defaultAppPort(appId) : 5173);
  return {
    runtime: "docker",
    install: "docker compose build",
    command: "docker compose up --remove-orphans",
    stop: "docker compose down --remove-orphans",
    cwd: ".",
    port: resolvedPort,
    preview: true,
    env: appId ? { COMPOSE_PROJECT_NAME: composeProjectName(appId) } : {},
  };
}

function dockerfileTemplate() {
  return `FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY . .

EXPOSE 5173
`;
}

function viteConfigTemplate({ appId, port }) {
  const previewBase = gatewayPathFor(appId);
  return `import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  base: process.env.VITE_BASE_PATH || process.env.APPFORGE_DEPLOY_BASE || process.env.APPFORGE_PREVIEW_BASE || '${previewBase}',
  plugins: [vue()],
  server: {
    host: '0.0.0.0',
    port: Number(process.env.APPFORGE_PORT || ${port}),
    strictPort: true,
    allowedHosts: true,
  },
})
`;
}

function dockerComposeTemplate({ appId, port = 5173 } = {}) {
  const previewBase = gatewayPathFor(appId);
  const projectName = composeProjectName(appId);
  return `name: ${projectName}

services:
  app:
    build: .
    expose:
      - "${port}"
    networks:
      - ${RUNTIME_NETWORK}
    environment:
      CI: "true"
      APPFORGE_PORT: "${port}"
      APPFORGE_PREVIEW_BASE: "${previewBase}"
    labels:
${formatTraefikLabelsYaml({ appId, port, stripPrefix: false })}
    command: npm run dev

  deploy:
    profiles: ["deploy"]
    build: .
    expose:
      - "${port}"
    networks:
      - ${RUNTIME_NETWORK}
    labels:
${formatDeployTraefikLabelsYaml({ appId, port, stripPrefix: false })}
    command: sh -c "npm run build && npx --yes serve -s dist -l ${port}"

${runtimeNetworkBlock()}`;
}

function genericDockerComposeTemplate({ appId, port, environmentLines = [] }) {
  const projectName = composeProjectName(appId);
  const envBlock = environmentLines.length
    ? environmentLines.map((line) => `      - ${line}`).join("\n")
    : "      - SPRING_PROFILES_ACTIVE=default";

  return `name: ${projectName}

services:
  app:
    build: .
    expose:
      - "${port}"
    networks:
      - ${RUNTIME_NETWORK}
    environment:
${envBlock}
    labels:
${formatTraefikLabelsYaml({ appId, port, stripPrefix: true })}

  deploy:
    profiles: ["deploy"]
    build: .
    expose:
      - "${port}"
    networks:
      - ${RUNTIME_NETWORK}
    environment:
${envBlock}
    labels:
${formatDeployTraefikLabelsYaml({ appId, port, stripPrefix: true })}

${runtimeNetworkBlock()}`;
}

function dockerignoreTemplate() {
  return `node_modules
.git
.appforge/.run-trigger
dist
`;
}

async function fileExists(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJsonIfExists(filePath) {
  try {
    const content = await fsp.readFile(filePath, "utf8");
    return JSON.parse(content);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function writeFileIfMissing(filePath, content) {
  if (await fileExists(filePath)) return false;
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, content, "utf8");
  return true;
}

async function shouldStripGatewayPrefix(repoPath) {
  const hasPackageJson = await fileExists(path.join(repoPath, "package.json"));
  if (hasPackageJson) return false;
  return true;
}

async function detectContainerPortFromProject(repoPath, appId) {
  for (const fileName of ["docker-compose.yml", "compose.yml"]) {
    try {
      const content = await fsp.readFile(path.join(repoPath, fileName), "utf8");
      const labelPort = content.match(/loadbalancer\.server\.port=(\d+)/);
      if (labelPort?.[1]) return Number(labelPort[1]);

      const exposeMatch = content.match(/^\s+expose:\s*\n\s+-\s*["']?(\d{1,5})["']?\s*$/m);
      if (exposeMatch?.[1]) return Number(exposeMatch[1]);

      const mappingRegex = /["']?(\d{1,5}):(\d{1,5})(?:\/(?:tcp|udp))?["']?/g;
      let match = mappingRegex.exec(content);
      while (match) {
        const containerPort = Number(match[2]);
        if (Number.isInteger(containerPort) && containerPort > 0) {
          return containerPort;
        }
        match = mappingRegex.exec(content);
      }
    } catch {
      // try next compose file
    }
  }

  const packagePort = await detectPortFromPackageJson(repoPath);
  if (packagePort) return packagePort;
  if (await fileExists(path.join(repoPath, "pom.xml"))) {
    return 8080;
  }
  return defaultAppPort(appId);
}

function composeNeedsGatewayRepair(content, appId) {
  const projectName = composeProjectName(appId);
  return content.includes(".:/app")
    || !content.includes("traefik.enable")
    || /^\s+ports:\s*\n\s+-\s*["']?\d+:\d+/m.test(content)
    || !content.includes(RUNTIME_NETWORK)
    || !content.includes(`name: ${projectName}`)
    || !content.includes('profiles: ["deploy"]');
}

async function repairDockerCompose(repoPath, appId, port) {
  const composePath = safeJoin(repoPath, "docker-compose.yml");
  if (!(await fileExists(composePath))) return false;

  const content = await fsp.readFile(composePath, "utf8");
  if (!composeNeedsGatewayRepair(content, appId)) return false;

  const hasPackageJson = await fileExists(path.join(repoPath, "package.json"));
  if (hasPackageJson) {
    await fsp.writeFile(composePath, dockerComposeTemplate({ appId, port }), "utf8");
    return true;
  }

  const envLines = [];
  for (const line of content.split("\n")) {
    const match = line.match(/^\s+-\s+([A-Z0-9_]+=.+\S)\s*$/);
    if (match?.[1]) envLines.push(match[1]);
  }

  const containerPort = await detectContainerPortFromProject(repoPath, appId);
  await fsp.writeFile(
    composePath,
    genericDockerComposeTemplate({
      appId,
      port: containerPort,
      environmentLines: envLines.length ? envLines : undefined,
    }),
    "utf8",
  );
  return true;
}

async function repairViteConfig(repoPath, appId, port) {
  const vitePath = safeJoin(repoPath, "vite.config.js");
  if (!(await fileExists(vitePath))) return false;

  const content = await fsp.readFile(vitePath, "utf8");
  const expectedBase = gatewayPathFor(appId);
  if (content.includes("APPFORGE_PREVIEW_BASE") && content.includes(expectedBase)) {
    return false;
  }

  await fsp.writeFile(vitePath, viteConfigTemplate({ appId, port }), "utf8");
  return true;
}

async function detectPortFromPackageJson(repoPath) {
  const payload = await readJsonIfExists(path.join(repoPath, "package.json"));
  if (!payload) return null;

  const scripts = payload.scripts || {};
  if (scripts.dev) return 5173;
  if (scripts.start) return 3000;
  return 5173;
}

function detectPortFromComposeContent(content) {
  if (!content) return null;

  const labelPort = content.match(/loadbalancer\.server\.port=(\d+)/);
  if (labelPort?.[1]) return Number(labelPort[1]);

  const exposeMatch = content.match(/^\s+expose:\s*\n\s+-\s*["']?(\d{1,5})["']?\s*$/m);
  if (exposeMatch?.[1]) return Number(exposeMatch[1]);

  const mappingRegex = /["']?(\d{1,5}):(\d{1,5})(?:\/(?:tcp|udp))?["']?/g;
  let match = mappingRegex.exec(content);
  while (match) {
    const hostPort = Number(match[1]);
    const containerPort = Number(match[2]);
    if (Number.isInteger(containerPort) && containerPort > 0) {
      return containerPort !== hostPort ? containerPort : hostPort;
    }
    match = mappingRegex.exec(content);
  }

  return null;
}

async function detectPortFromDockerCompose(repoPath) {
  for (const fileName of ["docker-compose.yml", "compose.yml"]) {
    try {
      const content = await fsp.readFile(path.join(repoPath, fileName), "utf8");
      const port = detectPortFromComposeContent(content);
      if (port) return port;
    } catch {
      // try next compose file
    }
  }
  return null;
}

async function detectPortFromProject(repoPath, appId) {
  return detectContainerPortFromProject(repoPath, appId);
}

async function repairComposeForGateway(appId, port) {
  const repoPath = appWorkspace(appId);
  return repairDockerCompose(repoPath, appId, port);
}

async function repairRunManifest(appId) {
  const repoPath = appWorkspace(appId);
  const manifestPath = safeJoin(repoPath, RUN_MANIFEST);
  const existing = await readJsonIfExists(manifestPath);
  const detectedPort = await detectPortFromProject(repoPath, appId);
  const port = existing?.port || detectedPort;

  if (!port) return null;

  const merged = {
    ...dockerRunSpec({ port, appId }),
    ...(existing || {}),
    port,
    preview: existing?.preview !== false,
    cwd: existing?.cwd || ".",
  };

  const needsWrite = !existing
    || existing.port !== merged.port
    || existing.preview == null
    || !existing.cwd;

  if (!needsWrite) {
    return merged;
  }

  await fsp.mkdir(path.dirname(manifestPath), { recursive: true });
  await fsp.writeFile(manifestPath, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
  return merged;
}

async function ensureDockerRunSetup(appId) {
  const repoPath = appWorkspace(appId);
  const created = [];
  const manifestPath = safeJoin(repoPath, RUN_MANIFEST);
  const existingManifest = await readJsonIfExists(manifestPath);
  const hasPackageJson = await fileExists(path.join(repoPath, "package.json"));
  const hasCompose = await fileExists(path.join(repoPath, "docker-compose.yml"))
    || await fileExists(path.join(repoPath, "compose.yml"));
  const port = existingManifest?.port
    || (await detectContainerPortFromProject(repoPath, appId));

  if (!hasPackageJson && !hasCompose) {
    return { created, ready: false, reason: "no_package_json" };
  }

  if (!hasPackageJson && hasCompose) {
    const repaired = await repairRunManifest(appId);
    await repairComposeForGateway(appId, repaired?.port || port);
    if (repaired && !existingManifest) {
      created.push(RUN_MANIFEST);
    } else if (repaired && existingManifest && existingManifest.port !== repaired.port) {
      created.push(`${RUN_MANIFEST} (repaired preview port)`);
    }
    return {
      created,
      port: repaired?.port || port,
      ready: true,
    };
  }

  if (await writeFileIfMissing(safeJoin(repoPath, "Dockerfile"), dockerfileTemplate())) {
    created.push("Dockerfile");
  }

  if (await writeFileIfMissing(safeJoin(repoPath, "docker-compose.yml"), dockerComposeTemplate({ appId, port }))) {
    created.push("docker-compose.yml");
  } else if (await repairDockerCompose(repoPath, appId, port)) {
    created.push("docker-compose.yml (repaired gateway config)");
  }

  if (await writeFileIfMissing(safeJoin(repoPath, "vite.config.js"), viteConfigTemplate({ appId, port }))) {
    created.push("vite.config.js");
  } else if (await repairViteConfig(repoPath, appId, port)) {
    created.push("vite.config.js (repaired preview base)");
  }

  if (await writeFileIfMissing(safeJoin(repoPath, ".dockerignore"), dockerignoreTemplate())) {
    created.push(".dockerignore");
  }

  if (!(await fileExists(manifestPath))) {
    await fsp.mkdir(path.dirname(manifestPath), { recursive: true });
    await fsp.writeFile(manifestPath, `${JSON.stringify(dockerRunSpec({ port, appId }), null, 2)}\n`, "utf8");
    created.push(RUN_MANIFEST);
  } else {
    const repaired = await repairRunManifest(appId);
    if (repaired && existingManifest && existingManifest.port !== repaired.port) {
      created.push(`${RUN_MANIFEST} (repaired preview port)`);
    }
  }

  return {
    created,
    port,
    ready: true,
  };
}

module.exports = {
  defaultAppPort,
  detectContainerPortFromProject,
  detectPortFromDockerCompose,
  dockerRunSpec,
  ensureDockerRunSetup,
  repairComposeForGateway,
  repairRunManifest,
  shouldStripGatewayPrefix,
};
