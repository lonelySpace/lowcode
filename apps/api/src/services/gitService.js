const fsp = require("fs/promises");
const path = require("path");
const { spawn } = require("child_process");
const { toGitLabCloneUrl } = require("@appforge/shared/gitlab");

const DEFAULT_BRANCHES = ["main", "master"];

async function pathExists(target) {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

async function isGitRepository(cwd) {
  return pathExists(path.join(cwd, ".git"));
}

async function listContentEntries(cwd) {
  const entries = await fsp.readdir(cwd).catch(() => []);
  return entries.filter((entry) => entry !== ".git");
}

async function isWorkspaceEmpty(cwd) {
  return (await listContentEntries(cwd)).length === 0;
}

function runGit(cwd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd,
      env: process.env,
      shell: false,
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", (error) => reject(error));
    child.on("close", (exitCode) => {
      const result = {
        command: `git ${args.join(" ")}`,
        exitCode,
        stderr: stderr.trim(),
        stdout: stdout.trim(),
      };
      if (exitCode === 0) {
        resolve(result);
      } else {
        const message = result.stderr || result.stdout || `git ${args.join(" ")} failed (${exitCode})`;
        const error = new Error(message);
        error.result = result;
        reject(error);
      }
    });
  });
}

async function emitCommand(onCommand, result) {
  if (!onCommand) return;
  const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim() || "completed";
  await onCommand(result.command, output);
}

async function remoteBranchExists(cwd, branch) {
  try {
    await runGit(cwd, ["rev-parse", "--verify", `origin/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

async function resolveRemoteBranch(cwd) {
  for (const branch of DEFAULT_BRANCHES) {
    if (await remoteBranchExists(cwd, branch)) return branch;
  }

  try {
    const result = await runGit(cwd, ["ls-remote", "--symref", "origin", "HEAD"]);
    const match = result.stdout.match(/ref:\s+refs\/heads\/(\S+)/);
    if (match?.[1] && (await remoteBranchExists(cwd, match[1]))) {
      return match[1];
    }
  } catch {
    // ignore
  }

  try {
    const result = await runGit(cwd, ["remote", "show", "origin"]);
    const match = result.stdout.match(/HEAD branch:\s*(\S+)/);
    if (match?.[1] && match[1] !== "(unknown)" && (await remoteBranchExists(cwd, match[1]))) {
      return match[1];
    }
  } catch {
    // ignore
  }

  return null;
}

async function resolveCurrentBranch(cwd) {
  try {
    const result = await runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (result.stdout && result.stdout !== "HEAD") return result.stdout;
  } catch {
    // ignore
  }
  return resolveRemoteBranch(cwd);
}

async function checkoutRemoteBranch(cwd, onCommand) {
  const branch = await resolveRemoteBranch(cwd);
  if (!branch) return null;

  const checkout = await runGit(cwd, ["checkout", "-B", branch, `origin/${branch}`]);
  await emitCommand(onCommand, checkout);
  return branch;
}

async function pullLatest(cwd, onCommand) {
  try {
    const result = await runGit(cwd, ["pull", "--ff-only"]);
    await emitCommand(onCommand, result);
    return result;
  } catch (error) {
    await runGit(cwd, ["fetch", "origin"]);
    const branch = await resolveCurrentBranch(cwd);
    if (!branch) {
      return null;
    }
    const result = await runGit(cwd, ["pull", "--ff-only", "origin", branch]);
    await emitCommand(onCommand, result);
    return result;
  }
}

async function cloneRepository(cwd, repoUrl, onCommand) {
  const cloneUrl = toGitLabCloneUrl(repoUrl);
  const result = await runGit(cwd, ["clone", cloneUrl, "."]);
  await emitCommand(onCommand, result);
  return result;
}

async function initRepository(cwd, onCommand) {
  const result = await runGit(cwd, ["init"]);
  await emitCommand(onCommand, result);
  return result;
}

async function attachRemoteAndPull(cwd, repoUrl, onCommand) {
  await initRepository(cwd, onCommand);
  const cloneUrl = toGitLabCloneUrl(repoUrl);
  const addRemote = await runGit(cwd, ["remote", "add", "origin", cloneUrl]);
  await emitCommand(onCommand, addRemote);
  await runGit(cwd, ["fetch", "origin"]);
  const branch = await checkoutRemoteBranch(cwd, onCommand);
  return branch;
}

async function syncWorkspaceGit({ app, cwd, onCommand }) {
  await fsp.mkdir(cwd, { recursive: true });

  const repoUrl = String(app?.repoUrl || "").trim();
  let hasGit = await isGitRepository(cwd);
  const empty = await isWorkspaceEmpty(cwd);

  if (repoUrl) {
    if (hasGit) {
      const pulled = await pullLatest(cwd, onCommand);
      if (pulled === null) {
        return {
          action: "pull",
          summary: "已连接远程仓库，远程暂无提交",
        };
      }
      return {
        action: "pull",
        summary: "已拉取远程仓库最新代码",
      };
    }

    if (empty) {
      try {
        await cloneRepository(cwd, repoUrl, onCommand);
        return {
          action: "clone",
          summary: "已从远程仓库克隆最新代码",
        };
      } catch (error) {
        if (!String(error.message).includes("already exists")) throw error;
        hasGit = await isGitRepository(cwd);
        if (!hasGit) throw error;
      }
    }

    const branch = await attachRemoteAndPull(cwd, repoUrl, onCommand);
    if (!branch) {
      return {
        action: "attach_remote",
        summary: "已连接远程仓库，远程暂无提交",
      };
    }

    return {
      action: "attach_pull",
      summary: "已初始化 Git 并同步远程仓库最新代码",
    };
  }

  if (!hasGit) {
    await initRepository(cwd, onCommand);
    return {
      action: "init",
      summary: "已初始化本地 Git 仓库",
    };
  }

  return {
    action: "noop",
    summary: "Git 工作区已就绪",
  };
}

module.exports = {
  isGitRepository,
  isWorkspaceEmpty,
  runGit,
  syncWorkspaceGit,
};
