import { useEffect, useRef } from 'react';
import Button from './Button';
import './LoadMoreTrigger.css';

interface LoadMoreTriggerProps {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
  label?: string;
}

export default function LoadMoreTrigger({
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  label = 'Load more',
}: LoadMoreTriggerProps) {
  const sentinelRef = useRef<HTMLDivElement>(null);
  const onLoadMoreRef = useRef(onLoadMore);

  useEffect(() => {
    onLoadMoreRef.current = onLoadMore;
  }, [onLoadMore]);

  useEffect(() => {
    if (!hasNextPage || isFetchingNextPage) return;
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          onLoadMoreRef.current();
        }
      },
      { rootMargin: '200px' }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage]);

  if (!hasNextPage) return null;

  return (
    <div ref={sentinelRef} className="load-more-trigger">
      <Button
        variant="secondary"
        size="sm"
        onClick={onLoadMore}
        loading={isFetchingNextPage}
        disabled={isFetchingNextPage}
      >
        {isFetchingNextPage ? 'Loading…' : label}
      </Button>
    </div>
  );
}
