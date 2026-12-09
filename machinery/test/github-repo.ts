/**
 * A local stand-in for the GitHub repo: a bare repo that the GitHub URL
 * (git@github.com:owner/repo.git) is rewritten to, and the owner's clone of
 * it. Code under test sees the real URL (for owner/repo) and real git.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const GITHUB_URL = "git@github.com:owner/repo.git";

export function makeGitHubRepo() {
  const dir = mkdtempSync(join(tmpdir(), "github-repo-"));
  const remote = join(dir, "remote.git");
  const repo = join(dir, "repo");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const configure = (cwd: string) => {
    for (const [key, value] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
      [`url.${remote}.insteadOf`, GITHUB_URL],
    ]) {
      git(cwd, "config", key, value);
    }
  };
  git(dir, "init", "-q", "--bare", "-b", "main", remote);
  git(dir, "init", "-q", "-b", "main", repo);
  configure(repo);
  git(repo, "remote", "add", "origin", GITHUB_URL);
  writeFileSync(join(repo, "README.md"), "v1\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "v1");
  git(repo, "push", "-q", "origin", "main");

  let clones = 0;
  return {
    dir,
    repo,
    git,
    /** The commit main points at on GitHub. */
    mainSha: () => git(dir, "ls-remote", remote, "refs/heads/main").split(/\s/)[0],
    /** Push a new commit to main from elsewhere, as a merge or an owner push would. Returns its SHA. */
    push(content: string) {
      const other = join(dir, `clone-${++clones}`);
      git(dir, "clone", "-q", remote, other);
      configure(other);
      writeFileSync(join(other, "README.md"), content);
      git(other, "commit", "-q", "-am", content);
      git(other, "push", "-q", "origin", "main");
      return git(other, "rev-parse", "HEAD");
    },
  };
}
