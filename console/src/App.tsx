import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ConsoleData, Run } from "../../scripts/console-data.js";
import { useReduced } from "./media.js";
import { pages, publicPages, shortcut, useMenus, useNavigation } from "./navigation.js";
import { match, preload, type Route } from "./routes.js";
import { PageSkeleton, Skeleton } from "./Skeleton.js";
import s from "./frame.module.css";

// The entry holds only what the first screen of a public page needs. The console frame, the menus and the not found
// page are chunks of their own.
const ConsoleFrame = lazy(() => import("./ConsoleFrame.js").then(m => ({ default: m.ConsoleFrame })));
const NotFound = lazy(() => import("./NotFound.js").then(m => ({ default: m.NotFound })));
const Footer = lazy(() => import("./Footer.js").then(m => ({ default: m.Footer })));
type Props = { data?: ConsoleData | undefined; failed?: boolean | undefined; runs?: Run[] | undefined };

const brand = <a className={s.brand} href="#/">
  <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" fill="currentColor">
    <path d="M1 2h18v3H1zm0 6h13v3H1zm0 6h8v3H1z" />
  </svg>Sternway
</a>;

function Page({ target, data, failed, runs, path, search }: Props & { target: Route | undefined; path: string; search: string }) {
  // Console pages that paint before the data arrives still say when it failed to load.
  if (!data && (target?.data || (failed && target?.layout === "console"))) {
    return failed ? <p role="status">Console data unavailable. Reload to retry.</p> : <Skeleton />;
  }
  return <Suspense fallback={<PageSkeleton path={path} />}>
    {target ? <target.Page data={data} runs={runs ?? []} path={path} search={new URLSearchParams(search)} /> : <NotFound />}
  </Suspense>;
}


/**
 * Warms a route's chunk when its link is hovered or focused, and when a link marked data-preload (the next step a
 * reader is likely to take) comes into view. Other visible links are not warmed: a page loads no chunk it does not use.
 */
function usePreload(scope: RefObject<HTMLElement | null>, layout: string) {
  useEffect(() => {
    function warm(e: Event) {
      const link = e.target instanceof Element ? e.target.closest("a[href^='#/']") : null;
      if (link) preload(link.getAttribute("href") ?? "");
    }
    document.addEventListener("pointerover", warm);
    document.addEventListener("focusin", warm);
    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver === "function") {
      observer = new IntersectionObserver(entries => {
        for (const entry of entries.filter(item => item.isIntersecting)) {
          observer?.unobserve(entry.target);
          // When the main thread is free, so the page on screen goes first.
          const href = entry.target.getAttribute("href") ?? "";
          if (window.requestIdleCallback) window.requestIdleCallback(() => preload(href));
          else setTimeout(() => preload(href), 300);
        }
      });
      for (const link of scope.current?.querySelectorAll("a[data-preload]") ?? []) observer.observe(link);
    }
    return () => {
      document.removeEventListener("pointerover", warm);
      document.removeEventListener("focusin", warm);
      observer?.disconnect();
    };
  }, [scope, layout]);
}

export function App({ data, failed, runs = [] }: Props) {
  const reduced = useReduced();
  const [light, setLight] = useState(false);
  const { hash, open, setOpen, sheet, setSheet } = useNavigation();
  const menus = useMenus(open || sheet);
  const main = useRef<HTMLElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [path = "", search = ""] = hash.split("?");
  const target = match(path);
  const layout = target?.layout ?? "public";
  usePreload(frame, layout);
  useLayoutEffect(() => {
    // The static hero in index.html is already on screen: React takes its place without a fade.
    const hero = document.documentElement.dataset.hero;
    delete document.documentElement.dataset.hero;
    if (!main.current?.animate || reduced || hero) return;
    // The Web Animations API directly: the first chunk carries no animation library.
    const transition = main.current.animate({ opacity: [0, 1], transform: ["translateY(6px)", "translateY(0)"] },
      { duration: 180, easing: "cubic-bezier(0, 0, 0.2, 1)" });
    return () => transition?.cancel();
  }, [hash, reduced, data, layout]);
  const theme = <button className={s.theme} onClick={() => setLight(!light)}>{light ? "Dark" : "Light"} theme</button>;
  const jump = <button className={s.search} onClick={() => setOpen(true)}>Jump to… <kbd>{shortcut}</kbd></button>;
  const menu = <button className={s.menuButton} aria-haspopup="dialog" aria-expanded={sheet} onClick={() => setSheet(true)}>Menu</button>;
  const banner = data?.meta.sample && <p className={s.banner} role="note">
    <b aria-hidden="true">⬚</b> Sample data, not a real night. Built from console/fixtures with --fixtures.
  </p>;
  const content = <main ref={main} key={hash}>
    <Page target={target} data={data} failed={failed} runs={runs} path={path} search={search} />
  </main>;
  const close = () => setSheet(false);
  const commands = open && menus && <menus.Commands pages={pages} data={data} close={() => setOpen(false)} />;
  const attributes = { ref: frame, className: s.frame, "data-theme": light ? "light" : "dark", "data-layout": layout };

  if (layout === "console") {
    return <div {...attributes}>
      <Suspense fallback={<><aside className={s.sidebar}>{brand}</aside><div className={s.content}>{banner}
        <header className={s.bar} /><main><PageSkeleton path={path} /></main></div></>}>
        <ConsoleFrame {...{ data, hash, path, brand, jump, menu, theme, banner, sheet, close }} busy={open || sheet}>{content}</ConsoleFrame>
      </Suspense>
      {commands}
    </div>;
  }
  return <div {...attributes}>
    <header className={s.top}>
      {brand}
      <nav aria-label="Site">{publicPages.map(({ label, href }) => <a key={href} href={href}
        aria-current={path === href ? "page" : undefined}>{label}</a>)}</nav>
      {jump}{theme}
      <a className={s.primary} href="#/morning" data-preload>Open console</a>
      {menu}
    </header>
    {banner}
    {content}
    <Suspense fallback={null}><Footer /></Suspense>
    {sheet && menus && <menus.SiteSheet close={close}>{theme}</menus.SiteSheet>}
    {commands}
  </div>;
}
