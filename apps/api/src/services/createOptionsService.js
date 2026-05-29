const { getSettings } = require("./settingsService");
const { getState, saveStore } = require("../store/jsonStore");
const logger = require("../utils/logger");

const seedTeams = ["默认团队", "增长团队", "采购团队", "运营团队", "客服团队", "平台团队"];
const visibilityOptions = [
  { label: "团队可见", value: "team" },
  { label: "仅我可见", value: "private" },
  { label: "组织可见", value: "organization" },
];

const deployMethods = [
  {
    available: true,
    badges: ["推荐", "已支持"],
    deployCommand: "docker compose --profile deploy up -d deploy",
    description: "使用 docker-compose.yml 管理开发预览与生产部署，适合 Web 应用与多服务栈。",
    label: "Docker Compose",
    runCommand: "docker compose up --remove-orphans",
    scaffold: ["docker-compose.yml", "Dockerfile", ".appforge/run.json"],
    value: "docker-compose",
  },
  {
    available: false,
    badges: ["即将推出"],
    deployCommand: "docker run / 镜像仓库推送",
    description: "单容器镜像部署，不依赖 Compose 编排，适合简单服务。",
    label: "Dockerfile",
    runCommand: "docker build && docker run",
    scaffold: ["Dockerfile", ".appforge/run.json"],
    value: "dockerfile",
  },
  {
    available: false,
    badges: ["即将推出"],
    deployCommand: "kubectl apply -f k8s/",
    description: "通过 Kubernetes 清单部署到集群，适合生产规模化与多副本。",
    label: "Kubernetes",
    runCommand: "本地集群 / 远程集群",
    scaffold: ["k8s/deployment.yaml", "k8s/service.yaml"],
    value: "kubernetes",
  },
];

async function ensureCreateOptions() {
  const state = getState();
  let changed = false;

  if (!Array.isArray(state.teams)) {
    state.teams = seedTeams.map((name, index) => ({ id: `team_${index + 1}`, name }));
    changed = true;
  }
  if (!Array.isArray(state.visibilityOptions)) {
    state.visibilityOptions = visibilityOptions;
    changed = true;
  }
  if (!Array.isArray(state.deployMethods)) {
    state.deployMethods = deployMethods;
    changed = true;
  }

  if (changed) await saveStore();
}

async function getCreateOptions() {
  await ensureCreateOptions();
  const state = getState();
  const settings = await getSettings();
  logger.info("create.options.loaded", {
    repositoryCount: state.apps.filter((app) => app.repoUrl).length,
    teamCount: state.teams.length,
    visibilityOptionCount: state.visibilityOptions.length,
  });

  return {
    deployMethods: state.deployMethods || deployMethods,
    gitlab: settings.gitlab,
    repositories: state.apps
      .filter((app) => app.repoUrl)
      .map((app) => ({ appId: app.id, name: app.name, repoUrl: app.repoUrl, slug: app.slug })),
    teams: state.teams,
    visibilityOptions: state.visibilityOptions,
  };
}

async function resolveDeployMethod(input) {
  await ensureCreateOptions();
  const state = getState();
  const requested = String(input.deployMethod || "docker-compose").trim();
  const matched = (state.deployMethods || deployMethods).find(
    (item) => item.value === requested && item.available,
  );
  if (!matched) {
    const error = new Error("所选部署方式暂不可用");
    error.status = 400;
    throw error;
  }
  return matched.value;
}

async function resolveCreateMetadata(input) {
  await ensureCreateOptions();
  const state = getState();
  let changed = false;

  const requestedTeamName = String(input.teamName || "").trim();
  let teamName = requestedTeamName || state.teams[0]?.name || "";

  if (teamName && !state.teams.some((team) => team.name === teamName)) {
    state.teams.push({
      id: `team_${state.teams.length + 1}`,
      name: teamName,
    });
    changed = true;
    logger.info("create.team.registered", {
      teamName,
    });
  }

  const requestedVisibility = String(input.visibility || "").trim();
  const matchedVisibility =
    state.visibilityOptions.find((option) => option.value === requestedVisibility) ||
    state.visibilityOptions.find((option) => option.label === requestedVisibility) ||
    state.visibilityOptions[0];
  const visibility = matchedVisibility?.value || "team";

  if (changed) await saveStore();

  return {
    teamName,
    visibility,
  };
}

module.exports = {
  deployMethods,
  ensureCreateOptions,
  getCreateOptions,
  resolveCreateMetadata,
  resolveDeployMethod,
};
