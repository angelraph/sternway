import type { ReactNode } from "react";
import type { ConsoleData } from "../../scripts/console-data.js";

/** Where a fix PR is not served, `runs/upstream-links.json` names the link to use instead. */
export type FixLinks = ConsoleData["links"];

/**
 * The one place that builds a link to a fix PR: the override for that number when there is one, with its reason as the
 * title, else the PR in the upstream (or the audited repository). Without either, there is nothing to link.
 */
export function fixTarget(links: FixLinks | undefined, repo: string | undefined, number: number) {
  const override = links?.[String(number)];
  if (override) return { href: override.url, title: override.reason };
  return repo ? { href: `https://github.com/${repo}/pull/${number}`, title: undefined } : undefined;
}

/** A link to a fix PR, labelled `#number` unless it has children. Without a target, `#number` stays plain text and children are dropped. */
export function FixLink({ links, repo, number, children }: { links: FixLinks | undefined; repo: string | undefined; number: number; children?: ReactNode }) {
  const target = fixTarget(links, repo, number);
  if (!target) return children ? null : <code>#{number}</code>;
  return <a href={target.href} title={target.title}>{children ?? <code>#{number}</code>}</a>;
}
