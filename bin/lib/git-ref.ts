import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProcess } from "./exec.ts";
import { TEMPLATE_DIR } from "./manifest.ts";

const SEMVER_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/i;
const REMOTE_TIMEOUT_MS = 20_000;

export function isValidPinnedRef(ref: string): boolean {
  return SEMVER_TAG_RE.test(ref) || COMMIT_SHA_RE.test(ref);
}

export function pickHighestSemverTag(tags: string[]): string | null {
  const parsed = tags
    .map((tag) => {
      const m = tag.match(SEMVER_TAG_RE);
      if (!m?.[1] || !m[2] || !m[3]) return null;
      return {
        tag,
        major: Number(m[1]),
        minor: Number(m[2]),
        patch: Number(m[3]),
        isPre: tag.includes("-"),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  if (parsed.length === 0) return null;
  parsed.sort((a, b) => {
    if (a.major !== b.major) return b.major - a.major;
    if (a.minor !== b.minor) return b.minor - a.minor;
    if (a.patch !== b.patch) return b.patch - a.patch;
    if (a.isPre !== b.isPre) return a.isPre ? 1 : -1;
    return b.tag.localeCompare(a.tag);
  });
  return parsed[0]?.tag ?? null;
}

async function resolveLatestRemoteTag(repoUrl: string): Promise<string | null> {
  const res = await runProcess(["git", "ls-remote", "--tags", "--refs", repoUrl, "v*"], {
    cwd: tmpdir(),
    timeoutMs: REMOTE_TIMEOUT_MS,
  });
  if (res.exitCode !== 0) return null;
  const tags: string[] = [];
  for (const line of res.stdout.split("\n")) {
    const match = line.match(/refs\/tags\/(v[^\s]+)$/);
    if (match?.[1]) tags.push(match[1]);
  }
  return pickHighestSemverTag(tags);
}

async function clonePinnedRef(repoUrl: string, ref: string, destDir: string): Promise<boolean> {
  if (COMMIT_SHA_RE.test(ref)) {
    const init = await runProcess(["git", "init", "--quiet", destDir], { cwd: tmpdir() });
    if (init.exitCode !== 0) return false;
    const fetch = await runProcess(["git", "-C", destDir, "fetch", "--depth", "1", repoUrl, ref], {
      cwd: destDir,
      timeoutMs: REMOTE_TIMEOUT_MS,
    });
    if (fetch.exitCode !== 0) return false;
    const checkout = await runProcess(["git", "-C", destDir, "checkout", "--quiet", "FETCH_HEAD"], {
      cwd: destDir,
    });
    return checkout.exitCode === 0;
  }
  const clone = await runProcess(
    ["git", "clone", "--depth", "1", "--branch", ref, "--quiet", repoUrl, destDir],
    { cwd: tmpdir(), timeoutMs: REMOTE_TIMEOUT_MS },
  );
  return clone.exitCode === 0;
}

export async function resolveUpdateTemplateDir(
  repoUrl: string,
  options: { forceLocal: boolean; ref?: string },
): Promise<{ templateDir: string; cleanup: () => Promise<void>; sourceLabel: string }> {
  const localFallback = (label: string) => ({
    templateDir: TEMPLATE_DIR,
    cleanup: async () => {},
    sourceLabel: label,
  });
  if (options.forceLocal) return localFallback("local bundled template");
  if (options.ref && !isValidPinnedRef(options.ref)) {
    throw new Error(
      `Ref '${options.ref}' rejected: update requires an immutable SemVer tag (vX.Y.Z) or 40-char commit SHA (never a floating branch).`,
    );
  }
  const targetRef = options.ref ?? (await resolveLatestRemoteTag(repoUrl));
  if (!targetRef) return localFallback("local bundled template (no remote SemVer tag available)");

  const tempCloneDir = await mkdtemp(join(tmpdir(), "dev-harness-update-"));
  const ok = await clonePinnedRef(repoUrl, targetRef, tempCloneDir);
  const clonedTemplateDir = join(tempCloneDir, "template");
  if (ok && (await Bun.file(join(clonedTemplateDir, "AGENTS.md")).exists())) {
    return {
      templateDir: clonedTemplateDir,
      cleanup: async () => {
        await rm(tempCloneDir, { recursive: true, force: true });
      },
      sourceLabel: `remote pinned ref ${targetRef} (${repoUrl})`,
    };
  }
  await rm(tempCloneDir, { recursive: true, force: true });
  if (options.ref) {
    throw new Error(
      `Failed to fetch explicit pinned ref '${targetRef}' from ${repoUrl} (refusing silent fallback to local template).`,
    );
  }
  return localFallback("local bundled template (remote fetch unavailable)");
}
