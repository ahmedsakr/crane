import { createWriteStream, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebStream } from "node:stream/web";
import type { RunnerJob } from "@crane/contracts";
import { git } from "@crane/backend-runtime";
import type { FactoryClient } from "./client.js";

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const ROLE = /^[a-z]{1,20}$/;
const MAX_HAVES = 64;

/** A path segment from an id the factory chose. Anything else never names a directory. */
export function safeSegment(id: string, what: string): string {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(id)) throw new Error(`The factory sent an unusable ${what}`);
  return id;
}

export async function succeeds(cwd: string, args: string[]): Promise<boolean> {
  return git(cwd, ...args).then(() => true, () => false);
}

export const hasCommit = (repo: string, sha: string) => succeeds(repo, ["cat-file", "-e", `${sha}^{commit}`]);

/** The commits a job names, by role, as the factory's bundle labels them. */
export function jobCommits(job: RunnerJob): Record<string, string> {
  const commits: Record<string, string> = { base: job.base };
  if (job.tip) commits.tip = job.tip;
  if (job.job?.kind === "resolve_conflicts" && job.job.checkpoint) commits.checkpoint = job.job.checkpoint;
  for (const sha of Object.values(commits)) if (!SHA.test(sha)) throw new Error("The factory sent a job with an unreadable commit");
  return commits;
}

/** Serializes Git work on one cache clone: fetches, worktree changes and bundles. */
class Lock {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

/**
 * One bare clone per repository under `<home>/repos/<repoId>`, filled only
 * from the bundles the factory sends. Worktrees for jobs hang off it, and the
 * commits it already has are offered as `have`s so later bundles stay small.
 */
export class RepoCache {
  private readonly locks = new Map<string, Lock>();

  constructor(private readonly home: string, private readonly client: FactoryClient) {}

  dir(repoId: string): string {
    return join(this.home, "repos", safeSegment(repoId, "repo id"));
  }

  /** Run `fn` while no other job touches this repo's clone. */
  locked<T>(repoId: string, fn: () => Promise<T>): Promise<T> {
    let lock = this.locks.get(repoId);
    if (!lock) this.locks.set(repoId, lock = new Lock());
    return lock.run(fn);
  }

  /** The clone for the job's repo, holding every commit the job names. */
  async prepare(job: RunnerJob, signal: AbortSignal): Promise<string> {
    const repo = this.dir(job.repo.id);
    const commits = jobCommits(job);
    return this.locked(job.repo.id, async () => {
      if (!existsSync(join(repo, "HEAD"))) {
        mkdirSync(repo, { recursive: true });
        await git(repo, "init", "--bare", "--quiet");
      }
      const missing = [];
      for (const sha of Object.values(commits)) if (!(await hasCommit(repo, sha))) missing.push(sha);
      if (missing.length) await this.download(repo, job, signal);
      for (const sha of Object.values(commits)) {
        if (!(await hasCommit(repo, sha))) throw new Error(`The factory's bundle didn't include ${sha.slice(0, 7)}`);
      }
      return repo;
    });
  }

  /** Commits this clone has, newest first, for the factory to leave out of the bundle. */
  private async haves(repo: string): Promise<string[]> {
    const out = await git(repo, "for-each-ref", "--sort=-committerdate", `--count=${MAX_HAVES}`, "--format=%(objectname)", "refs/").catch(() => "");
    return [...new Set(out.split("\n").filter((sha) => SHA.test(sha)))];
  }

  private async download(repo: string, job: RunnerJob, signal: AbortSignal): Promise<void> {
    const res = await this.client.request("GET", `jobs/${job.id}/bundle`, { query: { have: await this.haves(repo) }, retry: "few", signal, accept: [204] });
    if (res.status === 204 || !res.body) return;
    const refs = parseRefs(res.headers.get("x-crane-bundle-refs"));
    const file = join(this.home, "tmp", `${safeSegment(job.id, "job id")}.bundle`);
    mkdirSync(join(this.home, "tmp"), { recursive: true });
    try {
      await pipeline(Readable.fromWeb(res.body as WebStream), createWriteStream(file), { signal });
      await git(repo, "bundle", "verify", "--quiet", file);
      const specs = Object.entries(refs).map(([role, ref]) => `${ref}:refs/runner/jobs/${job.id}/${role}`);
      await git(repo, "-c", "transfer.fsckObjects=true", "-c", "fetch.fsckObjects=true", "fetch", "--quiet", "--no-tags", file, ...specs);
    } finally {
      rmSync(file, { force: true });
    }
  }

  /**
   * Forget the refs a job's bundle came with. The job's base, a default-branch
   * commit, stays named so the next bundle can leave its history out.
   */
  async forget(job: RunnerJob): Promise<void> {
    const repo = this.dir(job.repo.id);
    if (!existsSync(repo)) return;
    await this.locked(job.repo.id, async () => {
      if (job.kind !== "fix_checks" && await hasCommit(repo, job.base)) await succeeds(repo, ["update-ref", "refs/runner/base", job.base]);
      const refs = await git(repo, "for-each-ref", "--format=%(refname)", `refs/runner/jobs/${job.id}/`).catch(() => "");
      for (const ref of refs.split("\n").filter(Boolean)) await succeeds(repo, ["update-ref", "-d", ref]);
    });
  }
}

/** The bundle's refs by role. The factory names them under refs/crane/outgoing/. */
function parseRefs(header: string | null): Record<string, string> {
  let raw: unknown;
  try {
    raw = JSON.parse(header ?? "");
  } catch {
    throw new Error("The factory's bundle didn't say which refs it holds");
  }
  const refs: Record<string, string> = {};
  for (const [role, ref] of Object.entries(raw as Record<string, unknown>)) {
    if (!ROLE.test(role) || typeof ref !== "string" || !/^refs\/crane\/outgoing\/[A-Za-z0-9._/-]+$/.test(ref) || ref.includes("..")) {
      throw new Error("The factory's bundle names a ref the container can't read");
    }
    refs[role] = ref;
  }
  return refs;
}
