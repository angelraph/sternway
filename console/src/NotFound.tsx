export function nightLink(date: string) {
  return <a key={date} href={`#/night/${date}`}><code>{date}</code><span>View night →</span></a>;
}

export function NotFound() {
  return <>
    <h1>Not found</h1>
    <p>Nothing lives at this address. The link may be old, or the night or fix it names was never committed.</p>
    <a href="#/morning">Return to morning <span>→</span></a>
    <a href="#/nights">Every night <span>→</span></a>
    <a href="#/">Overview <span>→</span></a>
    <a href="#/faq">FAQ <span>→</span></a>
  </>;
}
