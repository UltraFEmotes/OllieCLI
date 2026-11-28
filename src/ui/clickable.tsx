import { useEffect, useRef, type ReactNode } from 'react';
import { Box, type BoxProps, type DOMElement } from 'ink';

// Ink has no hit testing, so clickable boxes register here and a click is matched
// against each box's absolute Yoga layout. The smallest box containing the point wins.
interface Region { ref: { current: DOMElement | null }; handler: () => void }
const regions = new Set<Region>();

function rectangle(node: DOMElement): { left: number; top: number; width: number; height: number } | undefined {
  const own = node.yogaNode?.getComputedLayout();
  if (!own) return undefined;
  let left = 0;
  let top = 0;
  for (let current: DOMElement | undefined = node; current; current = current.parentNode) {
    const layout = current.yogaNode?.getComputedLayout();
    if (layout) { left += layout.left; top += layout.top; }
  }
  return { left, top, width: own.width, height: own.height };
}

export function dispatchClick(x: number, y: number): boolean {
  let best: { handler: () => void; area: number } | undefined;
  for (const region of regions) {
    const node = region.ref.current;
    const box = node && rectangle(node);
    if (!box || x < box.left || y < box.top || x >= box.left + box.width || y >= box.top + box.height) continue;
    const area = box.width * box.height;
    if (!best || area <= best.area) best = { handler: region.handler, area };
  }
  best?.handler();
  return Boolean(best);
}

export function Clickable({ onClick, children, ...props }: BoxProps & { onClick: () => void; children?: ReactNode }) {
  const ref = useRef<DOMElement | null>(null);
  const handler = useRef(onClick);
  handler.current = onClick;
  useEffect(() => {
    const region: Region = { ref, handler: () => handler.current() };
    regions.add(region);
    return () => { regions.delete(region); };
  }, []);
  return <Box ref={ref} {...props}>{children}</Box>;
}
