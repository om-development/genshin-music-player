import { useCallback, useEffect, useState } from 'react';

/** jsdom / 首次渲染拿不到容器高度时的兜底视口高度 */
const FALLBACK_VIEWPORT_PX = 600;
const OVERSCAN_ROWS = 6;

export interface VirtualRows {
  /** 回调 ref：挂到滚动容器上 */
  attach: (element: HTMLDivElement | null) => void;
  onScroll: () => void;
  /** 需要渲染的行区间 [start, end) */
  start: number;
  end: number;
  totalHeight: number;
  offsetTop: number;
}

/**
 * 固定行高的最小虚拟滚动：只渲染视口内（加上少量缓冲）的行，5,000 行时 DOM 里始终只有几十行。
 * 没有引入第三方库：行高固定，窗口计算只有几行。
 */
export function useVirtualRows(count: number, rowHeight: number): VirtualRows {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(FALLBACK_VIEWPORT_PX);

  const measure = useCallback(() => {
    if (!element) return;
    setScrollTop(element.scrollTop);
    if (element.clientHeight > 0) setViewport(element.clientHeight);
  }, [element]);

  useEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, measure]);

  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN_ROWS);
  const visible = Math.ceil(viewport / rowHeight) + OVERSCAN_ROWS * 2;
  const end = Math.min(count, first + visible);
  const start = Math.min(first, end);
  return {
    attach: setElement,
    onScroll: measure,
    start,
    end,
    totalHeight: count * rowHeight,
    offsetTop: start * rowHeight,
  };
}
