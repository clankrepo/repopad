import type { Comment, Repo } from "./github.ts";

/** Stops one account from using up everyone's daily launches. */
export const MAX_LAUNCHES_PER_ACCOUNT_PER_DAY = 3;

export type Verdict = { ok: true } | { ok: false; reply: string | null };
const no = (reply: string | null): Verdict => ({ ok: false, reply });

/** May this comment launch a coin for this repo? `reply: null` means stay quiet, so strangers can't make the bot spam. */
export function judge(repo: Repo, comment: Comment): Verdict {
  if (repo.private || !comment.user) return no(null);
  if (comment.user.id !== repo.owner.id || comment.user.type !== "User") return no(null);
  // Anyone with write access can edit the owner's text, so edited text proves nothing. Unknown counts as edited.
  if (comment.edited !== false) {
    return no("That text was edited, so I can't be sure you wrote it. Please post a new comment.");
  }
  if (comment.performed_via_github_app) {
    return no("That was posted by an app. Please write it yourself on GitHub.");
  }
  if (repo.fork) return no("This repo is a fork. Coins can only be launched from original repos.");
  if (repo.archived || repo.disabled) return no("This repo is archived, so it can't launch a coin.");
  return { ok: true };
}
