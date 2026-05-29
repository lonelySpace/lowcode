export const DEFAULT_GITLAB_BASE_URL = "https://gitlab.com";
export const GITLAB_REPO_URL_ERROR =
  "请输入有效的 GitLab 仓库地址（gitlab.com 需 HTTPS；自建实例请先在设置中配置 GitLab 地址，支持 HTTP）";

function normalizeGitLabBaseUrl(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return DEFAULT_GITLAB_BASE_URL;
  return trimmed.replace(/\/+$/, "");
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

function getGitLabHostKeys(baseUrl = DEFAULT_GITLAB_BASE_URL) {
  const keys = new Set(["gitlab.com"]);
  try {
    keys.add(hostKey(new URL(baseUrl)));
    keys.add(new URL(baseUrl).hostname.toLowerCase());
  } catch {
    // ignore invalid base URL
  }
  return [...keys];
}

export function normalizeGitLabRepoUrl(value) {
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

function isAllowedGitLabProtocol(url, baseUrl) {
  if (url.protocol === "https:") return true;
  if (url.protocol !== "http:") return false;
  if (url.hostname.toLowerCase() === "gitlab.com") return false;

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

export function isValidGitLabRepoUrl(value, { baseUrl = DEFAULT_GITLAB_BASE_URL, hosts } = {}) {
  const normalized = normalizeGitLabRepoUrl(value);
  if (!normalized) return false;

  const resolvedBaseUrl = normalizeGitLabBaseUrl(baseUrl);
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
