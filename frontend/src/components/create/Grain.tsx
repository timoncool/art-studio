import { useEffect, useRef } from "react";

const CELLS = 48;
const BANDS = ["--color-band-1", "--color-band-2", "--color-band-3", "--color-band-4", "--color-band-5"];

/** Coloured grain a picture appears from: the mark of the icon, alive while nothing of the picture is known yet. */
export default function Grain({ density = 1 }: { density?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    const style = getComputedStyle(element);
    const bands = BANDS.map((name) => style.getPropertyValue(name).trim());
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const draw = () => {
      context.clearRect(0, 0, CELLS, CELLS);
      for (let y = 0; y < CELLS; y++) {
        for (let x = 0; x < CELLS; x++) {
          const roll = Math.random();
          if (roll > 0.42 * density) continue;
          context.fillStyle = roll < 0.05 ? bands[Math.floor(Math.random() * bands.length)] : `hsl(${Math.floor(Math.random() * 360)} 82% ${48 + Math.floor(Math.random() * 18)}%)`;
          context.fillRect(x, y, 1, 1);
        }
      }
    };
    draw();
    if (still) return;
    const timer = window.setInterval(draw, 110);
    return () => window.clearInterval(timer);
  }, [density]);
  return <canvas ref={canvas} width={CELLS} height={CELLS} aria-hidden="true" className="cr-grain" />;
}
