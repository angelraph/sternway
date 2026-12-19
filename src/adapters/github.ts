// GitHub REST access (Octokit) for merged PRs, draft PRs and the nightly comment (SPEC section 9).
export interface RepoRef {
  owner: string;
  repo: string;
}

export interface DraftPrRequest {
  head: string;
  base: string;
  title: string;
  body: string;
}
