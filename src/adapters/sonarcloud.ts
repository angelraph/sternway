// Read-only SonarQube Cloud client; settings-changing endpoints are never allowlisted.
export type SonarTarget = { pullRequest: string } | { branch: string };

export interface SonarIssue {
  key: string;
  rule: string;
  message: string;
  component: string;
}
