import { publicPages, sections } from "./navigation.js";
import s from "./frame.module.css";

const repository = "https://github.com/angelraph/sternway";

/** The public footer: every link, the repository and the licence. Below the fold, so it loads after the first paint. */
export function Footer() {
  return <footer className={s.site}>
    <div><h2>Product</h2>{publicPages.slice(0, 3).map(({ label, href }) => <a key={href} href={href}>{label}</a>)}
      <a href="#/faq">FAQ</a></div>
    <div><h2>Console</h2>{sections.map(({ label, href }) => <a key={href} href={href}>{label}</a>)}</div>
    <div><h2>Project</h2><a href="#/docs">Docs</a><a href="#/changelog">Changelog</a>
      <a href={repository}>Repository</a><a href={`${repository}/blob/main/LICENSE`}>Licence: Apache 2.0</a></div>
    <p>Built with Tirion, runs on Omega, gated by SonarQube.</p>
  </footer>;
}
