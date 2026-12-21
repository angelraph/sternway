/** Markdown inline code, and nothing else: `a` becomes <code>a</code>. */
export function Inline({ text }: { text: string }) {
  return <>{text.split("`").map((part, index) => index % 2 ? <code key={index}>{part}</code> : part)}</>;
}
