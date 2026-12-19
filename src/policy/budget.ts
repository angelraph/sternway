// Diff budget: backport churn <= maxDiffRatio x original churn, files within fix.files + allowedExtraPaths.
export interface DiffStats {
  additions: number;
  deletions: number;
  files: string[];
}

export interface BudgetVerdict {
  ok: boolean;
  ratio: number;
  extraFiles: string[];
}
