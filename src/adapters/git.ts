// Local git operations (simple-git): worktrees, cherry-pick, bisect, push to sternway/* only.
export interface WorktreeRef {
  path: string;
  line: string;
  baseSha: string;
}

export interface CherryPickResult {
  clean: boolean;
  conflictedFiles: string[];
}
