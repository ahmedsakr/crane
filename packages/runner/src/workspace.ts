import { existsSync, mkdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RUNNER_LIMITS, errorMessage, type RunnerJob } from "@crane/contracts";
import { git } from "@crane/backend-runtime";
import { jobCommits, safeSegment, succeeds, type RepoCache } from "./repo-cache.js";

type Note = (message: string) => void;

/** Where a job's agent works, and what the factory already has of it. */
export interface Workspace {
  /** The job's worktree. */
  cwd: string;
  /** The cache clone it belongs to. */
  repo: string;
  /** The commit a work job's result must fast-forward: `tip ?? base`. */
  start: string;
  /** Commits the factory sent, left out of the returned bundle. */
  sent: string[];
  /** Merge jobs get a fresh worktree each time, removed afterwards. */
  disposable: boolean;
}

const IDENTITY = ["-c", "user.name=Crane", "-c", "user.email=crane@localhost"];
const MB = 1024 * 1024;

async function head(cwd: string): Promise<string> {
  return git(cwd, "rev-parse", "HEAD");
}

/** Whether `path` is a worktree of the cache clone `repo`. */
async function isWorktreeOf(path: string, repo: string): Promise<boolean> {
  if (!existsSync(join(path, ".git"))) return false;
  const common = await git(path, "rev-parse", "--path-format=absolute", "--git-common-dir").catch(() => "");
  try {
    return !!common && realpathSync(common) === realpathSync(repo);
  } catch {
    return false;
  }
}

async function checkBranch(repo: string, branch: string): Promise<void> {
  if (!(await succeeds(repo, ["check-ref-format", "--branch", branch]))) throw new Error("The factory sent an unusable branch name");
}

/**
 * Whether the task's existing worktree can carry on: a resumed run keeps the
 * work its earlier session left, as long as it still builds on what the
 * factory sent. Anything else starts again from that commit.
 */
async function reusable(path: string, job: RunnerJob, start: string): Promise<boolean> {
  const at = await head(path).catch(() => "");
  const branch = await git(path, "symbolic-ref", "-q", "--short", "HEAD").catch(() => "");
  if (job.branch ? branch !== job.branch : branch !== "") return false;
  if (at === start) return !!job.resumeSession || !(await git(path, "status", "--porcelain"));
  return !!job.resumeSession && await succeeds(path, ["merge-base", "--is-ancestor", start, at]);
}

/** The task's own worktree under `<home>/work/<taskId>`, kept between runs so a resumed session finds its work. */
async function taskWorktree(home: string, repo: string, job: RunnerJob, note: Note): Promise<string> {
  const path = join(home, "work", safeSegment(job.taskId, "task id"));
  const start = job.tip ?? job.base;
  if (job.branch) await checkBranch(repo, job.branch);
  if (await isWorktreeOf(path, repo)) {
    if (await reusable(path, job, start)) {
      note("Continuing in the container's worktree from the last run");
      return path;
    }
    note(`Starting the container's worktree again from ${start.slice(0, 7)}, the commit the factory sent`);
    await git(path, "checkout", "--force", "--quiet", ...(job.branch ? ["-B", job.branch] : ["--detach"]), start);
    await git(path, "clean", "-fdq");
    return path;
  }
  rmSync(path, { recursive: true, force: true });
  mkdirSync(join(home, "work"), { recursive: true });
  await git(repo, "worktree", "prune");
  await git(repo, "worktree", "add", "--force", "--quiet", ...(job.branch ? ["-B", job.branch] : ["--detach"]), path, start);
  return path;
}

/** The commit a merge job's worktree starts at. */
function mergeStart(job: RunnerJob): string {
  const brief = job.job;
  if (brief?.kind === "fix_checks") return brief.commit;
  if (brief?.kind === "resolve_conflicts" && brief.phase === "validate") {
    if (!brief.checkpoint) throw new Error("The factory didn't send the merge candidate to validate");
    return brief.checkpoint;
  }
  return job.base;
}

/**
 * A fresh worktree for a merge job. Resolving conflicts recreates the merge
 * the factory stopped on: the default commit checked out, the task branch
 * merging in. Validation and check fixes start from the commit they judge.
 */
async function mergeWorktree(home: string, repo: string, job: RunnerJob): Promise<string> {
  const path = join(home, "merges", safeSegment(job.id, "job id"));
  rmSync(path, { recursive: true, force: true });
  mkdirSync(join(home, "merges"), { recursive: true });
  await git(repo, "worktree", "prune");
  await git(repo, "worktree", "add", "--force", "--quiet", "--detach", path, mergeStart(job));
  if (job.kind === "resolve_conflicts" && job.job?.kind === "resolve_conflicts" && job.job.phase !== "validate") {
    if (!job.tip) throw new Error("The factory didn't send the task branch to merge");
    // Conflicts make git exit non-zero; the merge in progress is what matters. Git asks for an
    // identity even for a merge it doesn't commit, and a container's user may have none set.
    let failure: unknown = null;
    await git(path, ...IDENTITY, "merge", "--no-commit", "--no-ff", "--quiet", job.tip).catch((err: unknown) => { failure = err; });
    if (!(await succeeds(path, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]))) {
      throw new Error(`Couldn't recreate the merge the factory stopped on${failure ? `: ${errorMessage(failure).split("\n")[0]}` : ""}`);
    }
  }
  return path;
}

/** Set up where the job's agent works, holding the clone's lock while Git changes it. */
export async function openWorkspace(cache: RepoCache, repo: string, job: RunnerJob, home: string, note: Note): Promise<Workspace> {
  const sent = [...new Set(Object.values(jobCommits(job)))];
  const disposable = job.kind === "resolve_conflicts" || job.kind === "fix_checks";
  const cwd = await cache.locked(job.repo.id, () => (disposable ? mergeWorktree(home, repo, job) : taskWorktree(home, repo, job, note)));
  return { cwd, repo, start: job.tip ?? job.base, sent, disposable };
}

/** A fresh, self-ignoring directory for this attempt's command logs, as the factory makes for local runs. */
export async function logDirectory(cwd: string): Promise<string> {
  const directory = await mkdtemp(join(cwd, ".crane-logs-"));
  await writeFile(join(directory, ".gitignore"), "*\n", { flag: "wx" });
  return directory;
}

/** Commit what a work job's agent left uncommitted, as the factory does for local runs. */
async function commitLeftovers(ws: Workspace, job: RunnerJob): Promise<void> {
  if (!(await git(ws.cwd, "status", "--porcelain"))) return;
  await git(ws.cwd, "add", "-A");
  await git(ws.cwd, ...IDENTITY, "commit", "--quiet", "-m", `crane: ${job.title}\n\nTask ${job.taskId}`);
}

/**
 * A merge job's result as one commit whose tree is the worktree as the agent
 * left it. The factory copies only the tree, so unresolved conflicts travel
 * as they are and Crane's own checks judge them. Null when nothing changed.
 */
async function treeCommit(ws: Workspace, job: RunnerJob): Promise<string | null> {
  await git(ws.cwd, "add", "-A");
  const tree = await git(ws.cwd, "write-tree");
  const merging = await git(ws.cwd, "rev-parse", "-q", "--verify", "MERGE_HEAD").catch(() => "");
  const parents = merging ? [await head(ws.cwd), merging] : [await head(ws.cwd)];
  if (!merging && tree === await git(ws.cwd, "rev-parse", "HEAD^{tree}")) return null;
  const message = `crane: ${job.kind === "fix_checks" ? "fix checks for" : "resolve conflicts in"} ${job.title}`;
  return git(ws.cwd, ...IDENTITY, "commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", message);
}

/** The commit to return for the job, or null when there is nothing to send back. */
export async function resultCommit(ws: Workspace, job: RunnerJob): Promise<string | null> {
  if (job.kind === "observe") return null;
  if (job.kind !== "work") return treeCommit(ws, job);
  await commitLeftovers(ws, job);
  const at = await head(ws.cwd);
  return at === ws.start ? null : at;
}

/** A bundle of `commit` with one ref, leaving out everything the factory sent. */
export async function bundleResult(ws: Workspace, job: RunnerJob, commit: string, file: string): Promise<void> {
  const ref = `refs/runner/result/${safeSegment(job.id, "job id")}`;
  await git(ws.cwd, "update-ref", ref, commit);
  try {
    await git(ws.cwd, "bundle", "create", "--quiet", file, ref, ...ws.sent.map((sha) => `^${sha}`));
  } finally {
    await succeeds(ws.cwd, ["update-ref", "-d", ref]);
  }
  const bytes = statSync(file).size;
  if (bytes > RUNNER_LIMITS.bundleBytes) {
    rmSync(file, { force: true });
    throw new Error(`The job's commits come to ${Math.ceil(bytes / MB)} MB, more than the ${RUNNER_LIMITS.bundleBytes / MB} MB Crane accepts`);
  }
}

/** Remove a merge job's worktree. The task's own worktree stays for the next run. */
export async function closeWorkspace(cache: RepoCache, ws: Workspace, job: RunnerJob): Promise<void> {
  if (!ws.disposable) return;
  await cache.locked(job.repo.id, async () => {
    if (!(await succeeds(ws.repo, ["worktree", "remove", "--force", ws.cwd]))) {
      rmSync(ws.cwd, { recursive: true, force: true });
      await succeeds(ws.repo, ["worktree", "prune"]);
    }
  });
}
