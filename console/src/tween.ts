// A number counting up inside an element. It writes the element's text directly, so React never re-renders while it
// runs. It starts on the frame after the first paint and stops on the frame it reaches the final value.

const curves = { easeOut: (t: number) => 1 - (1 - t) ** 2, linear: (t: number) => t };

export function tween(node: HTMLElement, to: number, options: { duration: number; ease: keyof typeof curves }) {
  const curve = curves[options.ease];
  const write = (value: number) => {
    const text = String(Math.round(value));
    if (node.textContent !== text) node.textContent = text;
  };
  let start: number | undefined;
  let frame = 0;
  const tick = (now: number) => {
    start ??= now;
    const progress = Math.min(1, (now - start) / (options.duration * 1000));
    write(to * curve(progress));
    if (progress < 1) frame = requestAnimationFrame(tick);
  };
  // The first frame callback runs before the first paint; the count starts on the one after it.
  frame = requestAnimationFrame(() => { frame = requestAnimationFrame(tick); });
  return {
    stop: () => {
      cancelAnimationFrame(frame);
      write(to);
    },
  };
}
