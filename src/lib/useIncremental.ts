import { useEffect, useRef, useState } from 'react';

// Lista longa entra em lotes: abrir fonte/canal/busca não monta centenas
// de cards de uma vez. O resto aparece ao rolar perto do fim.
export function useIncremental<T>(items: T[], resetKey: string, batch = 60) {
  const [count, setCount] = useState(batch);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setCount(batch);
  }, [resetKey, batch]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || count >= items.length || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setCount((value) => Math.min(items.length, value + batch));
      }
    }, { rootMargin: '900px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [count, items.length, batch]);

  return {
    visible: items.slice(0, count),
    hasMore: count < items.length,
    sentinelRef,
    showMore: () => setCount((value) => Math.min(items.length, value + batch)),
  };
}
