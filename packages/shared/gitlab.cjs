const DEFAULT_GITLAB_BASE_URL = "https://gitlab.com";
const GITLAB_REPO_URL_ERROR =
  "请输入有效的 GitLab 仓库地址（gitlab.com 需 HTTPS；自建实例请先在设置中配置 GitLab 地址，支持 HTTP）";

function normalizeGitLabBaseUrl(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return DEFAULT_GITLAB_BASE_URL;
  return trimmed.replace(/\/+$/, "");
}

function getGitLabBaseUrl() {
  return normalizeGitLabBaseUrl(process.env.GITLAB_BASE_URL);
}

function shouldRewriteLocalhostForClone() {
  if (process.env.GITLAB_INTERNAL_URL) return true;
  if (process.env.GITLAB_REWRITE_LOCALHOST === "0") return false;
  if (process.env.GITLAB_REWRITE_LOCALHOST === "1") return true;
  return Boolean(process.env.APPFORGE_ENV_FILE?.startsWith("/app"));
}

function getGitLabInternalBaseUrl() {
  if (process.env.GITLAB_INTERNAL_URL) {
    return normalizeGitLabBaseUrl(process.env.GITLAB_INTERNAL_URL);
  }

  const publicBase = getGitLabBaseUrl();
  if (!shouldRewriteLocalhostForClone()) {
    return publicBase;
  }

  try {
    const url = new URL(publicBase);
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      url.hostname = process.env.GITLAB_CLONE_HOSTNAME || "host.docker.internal";
      return url.toString().replace(/\/+$/, "");
    }
  } catch {
    // ignore invalid GITLAB_BASE_URL
  }

  return publicBase;
}

function rewriteGitLabUrlForClone(value) {
  const normalized = normalizeGitLabRepoUrl(value);
  if (!normalized) return normalized;

  try {
    const url = new URL(normalized);
    const publicBase = new URL(getGitLabBaseUrl());
    const internalBase = new URL(getGitLabInternalBaseUrl());
    const matchesPublic =
      hostKey(url) === hostKey(publicBase) ||
      url.hostname.toLowerCase() === publicBase.hostname.toLowerCase();

    if (matchesPublic || (shouldRewriteLocalhostForClone() && (url.hostname === "localhost" || url.hostname === "127.0.0.1"))) {
      url.protocol = internalBase.protocol;
      url.hostname = internalBase.hostname;
      url.port = internalBase.port;
      return url.toString();
    }
  } catch {
    // ignore invalid URL
  }

  return normalized;
}

function defaultPort(url) {
  if (url.port) return url.port;
  return url.protocol === "https:" ? "443" : "80";
}

function hostKey(url) {
  const hostname = url.hostname.toLowerCase();
  const port = defaultPort(url);
  if ((url.protocol === "https:" && port === "443") || (url.protocol === "http:" && port === "80")) {
    return hostname;
  }
  return `${hostname}:${port}`;
}

function getGitLabHostKeys(baseUrl = getGitLabBaseUrl()) {
  const keys = new Set(["gitlab.com"]);
  try {
    keys.add(hostKey(new URL(baseUrl)));
    keys.add(new URL(baseUrl).hostname.toLowerCase());
  } catch {
    // ignore invalid GITLAB_BASE_URL
  }
  return [...keys];
}

function getGitLabHosts() {
  return getGitLabHostKeys();
}

function getGitLabExampleRepoUrl() {
  return `${getGitLabBaseUrl()}/acme/sales-crm`;
}

function normalizeGitLabRepoUrl(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed);
    url.hash = "";
    url.search = "";
    url.pathname = url.pathname.replace(/\/+$/, "").replace(/\.git$/i, "");
    return url.toString().replace(/\/$/, "");
  } catch {
    return trimmed.replace(/\/+$/, "").replace(/\.git$/i, "");
  }
}

function isAllowedGitLabProtocol(url, baseUrl = getGitLabBaseUrl()) {
  if (url.protocol === "https:") return true;
  if (url.protocol !== "http:") return false;

  if (url.hostname.toLowerCase() === "gitlab.com") {
    return false;
  }

  try {
    const base = new URL(baseUrl);
    return hostKey(url) === hostKey(base) || url.hostname.toLowerCase() === base.hostname.toLowerCase();
  } catch {
    return false;
  }
}

function matchesGitLabHost(url, hostKeys) {
  const keys = new Set(hostKeys.map((item) => item.toLowerCase()));
  const hostname = url.hostname.toLowerCase();
  if (keys.has(hostname)) return true;
  if (keys.has(hostKey(url))) return true;
  return false;
}

function isValidGitLabRepoUrl(value, { hosts, baseUrl } = {}) {
  const normalized = normalizeGitLabRepoUrl(value);
  if (!normalized) return false;

  const resolvedBaseUrl = normalizeGitLabBaseUrl(baseUrl || getGitLabBaseUrl());
  const resolvedHosts = hosts || getGitLabHostKeys(resolvedBaseUrl);

  try {
    const url = new URL(normalized);
    if (!isAllowedGitLabProtocol(url, resolvedBaseUrl)) return false;
    if (!matchesGitLabHost(url, resolvedHosts)) return false;

    const segments = url.pathname
      .replace(/^\/+|\/+$/g, "")
      .split("/")
      .filter(Boolean);

    if (segments.length < 2) return false;

    return segments.every((segment) => /^[\w.-]+$/.test(segment));
  } catch {
    return false;
  }
}

function toGitLabCloneUrl(value, token = process.env.GITLAB_TOKEN) {
  const normalized = rewriteGitLabUrlForClone(value);
  if (!normalized || !token) return normalized;

  try {
    const url = new URL(normalized);
    if (!matchesGitLabHost(url, getGitLabHostKeys())) {
      return normalized;
    }
    url.username = "oauth2";
    url.password = String(token).trim();
    return url.toString();
  } catch {
    return normalized;
  }
}

module.exports = {
  DEFAULT_GITLAB_BASE_URL,
  GITLAB_REPO_URL_ERROR,
  getGitLabBaseUrl,
  getGitLabExampleRepoUrl,
  getGitLabHostKeys,
  getGitLabHosts,
  getGitLabInternalBaseUrl,
  isValidGitLabRepoUrl,
  normalizeGitLabRepoUrl,
  rewriteGitLabUrlForClone,
  toGitLabCloneUrl,
};
