const { composeProjectName } = require("./runProject");

const RUNTIME_NETWORK = process.env.APPFORGE_RUNTIME_NETWORK || "appforge-runtime";
const GATEWAY_PUBLIC_URL = (process.env.APP_GATEWAY_PUBLIC_URL || "http://127.0.0.1:8088").replace(/\/$/, "");
const DEPLOY_GATEWAY_PUBLIC_URL = (process.env.APP_DEPLOY_GATEWAY_PUBLIC_URL || "http://127.0.0.1:8089").replace(/\/$/, "");
const TRAEFIK_ENTRYPOINT = process.env.TRAEFIK_ENTRYPOINT || "web";
const TRAEFIK_DEPLOY_ENTRYPOINT = process.env.TRAEFIK_DEPLOY_ENTRYPOINT || "deploy";

function gatewayPathFor(appId) {
  return `/app/${appId}/`;
}

function gatewayUrlFor(appId) {
  return `${GATEWAY_PUBLIC_URL}/app/${appId}/`;
}

function deployPathFor(appId) {
  return `/deploy/${appId}/`;
}

function deployUrlFor(appId) {
  return `${DEPLOY_GATEWAY_PUBLIC_URL}/deploy/${appId}/`;
}

function traefikRouterName(appId) {
  return composeProjectName(appId);
}

function deployComposeProjectName(appId) {
  return `${composeProjectName(appId)}_deploy`;
}

function deployRouterName(appId) {
  return deployComposeProjectName(appId);
}

function gatewayPathPrefix(appId) {
  return `/app/${appId}`;
}

function deployPathPrefix(appId) {
  return `/deploy/${appId}`;
}

function buildTraefikLabels({ appId, port, stripPrefix = false, mode = "preview" }) {
  const isDeploy = mode === "deploy";
  const router = isDeploy ? deployRouterName(appId) : traefikRouterName(appId);
  const pathPrefix = isDeploy ? deployPathPrefix(appId) : gatewayPathPrefix(appId);
  const entrypoint = isDeploy ? TRAEFIK_DEPLOY_ENTRYPOINT : TRAEFIK_ENTRYPOINT;
  const labels = [
    "traefik.enable=true",
    `traefik.docker.network=${RUNTIME_NETWORK}`,
    `traefik.http.routers.${router}.rule=PathPrefix(\`${pathPrefix}\`)`,
    `traefik.http.routers.${router}.entrypoints=${entrypoint}`,
    `traefik.http.services.${router}.loadbalancer.server.port=${port}`,
  ];

  if (stripPrefix) {
    labels.push(`traefik.http.middlewares.${router}-strip.stripprefix.prefixes=${pathPrefix}`);
    labels.push(`traefik.http.routers.${router}.middlewares=${router}-strip`);
  }

  return labels;
}

function formatTraefikLabelsYaml(options) {
  return buildTraefikLabels(options)
    .map((label) => `      - "${label}"`)
    .join("\n");
}

function formatDeployTraefikLabelsYaml(options) {
  return formatTraefikLabelsYaml({ ...options, mode: "deploy" });
}

function runtimeNetworkBlock() {
  return `networks:
  ${RUNTIME_NETWORK}:
    external: true
    name: ${RUNTIME_NETWORK}
`;
}

module.exports = {
  DEPLOY_GATEWAY_PUBLIC_URL,
  GATEWAY_PUBLIC_URL,
  RUNTIME_NETWORK,
  TRAEFIK_DEPLOY_ENTRYPOINT,
  TRAEFIK_ENTRYPOINT,
  buildTraefikLabels,
  deployComposeProjectName,
  deployPathFor,
  deployPathPrefix,
  deployRouterName,
  deployUrlFor,
  formatDeployTraefikLabelsYaml,
  formatTraefikLabelsYaml,
  gatewayPathFor,
  gatewayPathPrefix,
  gatewayUrlFor,
  runtimeNetworkBlock,
  traefikRouterName,
};
