import {
  useEffect,
  useRef,
  useState
} from 'react';

import {
  getCastCountPayload,
  type Cast
} from '../protocol/api';

import {
  engagementKey,
  parseCastEngagement,
  type CastEngagement as Counts
} from '../protocol/castEngagement';

interface CountState {
  key: string;
  status: 'loading' | 'ready' | 'unavailable' | 'stale';
  counts: Counts | null;
}

export function CastEngagement({ cast }: { cast: Cast }) {
  const key = `${cast.network}:${engagementKey(cast)}`;
  const element = useRef<HTMLDivElement>(null);

  const [visible, setVisible] = useState(false);

  const [state, setState] = useState<CountState>({
    key: '',
    status: 'loading',
    counts: null
  });

  useEffect(() => {
    const article = element.current?.closest('article.cast');

    if (!article) return;

    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }

    const observer = new IntersectionObserver(entries => {
      setVisible(entries.some(entry => entry.isIntersecting));
    });

    observer.observe(article);

    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;

    const controller = new AbortController();

    const target = Object.freeze({
      fid: cast.fid,
      hash: cast.hash.toLowerCase()
    });

    setState(previous => ({
      key,
      status: 'loading',
      counts: previous.key === key ? previous.counts : null
    }));

    // Avoid requests for casts passed rapidly during navigation.
    const timer = window.setTimeout(async () => {
      try {
        const payload = await getCastCountPayload(
          target.hash,
          controller.signal
        );

        const counts = parseCastEngagement(payload, target);

        controller.signal.throwIfAborted();

        setState({
          key,
          status: counts ? 'ready' : 'unavailable',
          counts
        });
      } catch {
        if (controller.signal.aborted) return;

        setState(previous => {
          const counts = previous.key === key
            ? previous.counts : null;

          return {
            key,
            status: counts ? 'stale' : 'unavailable',
            counts
          };
        });
      }
    }, 350);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [key, visible]);

  // Never display counts belonging to a previously viewed cast.
  const current = state.key === key ? state : null;
  const counts = current?.counts ?? null;

  const status = current?.status ?? 'loading';

  return (
    <div
      ref={element}
      className="cast-engagement"
      aria-label="Hypersnap engagement counts"
    >
      <div className="cast-engagement-metrics">
        <span>
          <span aria-hidden="true">↳</span>
          {' '}{counts?.replies ?? '—'} replies
        </span>

        <span>
          <span aria-hidden="true">♡</span>
          {' '}{counts?.likes ?? '—'} likes
        </span>

        <span>
          <span aria-hidden="true">↻</span>
          {' '}{counts?.recasts ?? '—'} recasts
        </span>
      </div>

      <small className="cast-engagement-source">
        Hypersnap counts
        {status === 'loading' && ' · Loading'}
        {status === 'unavailable' && ' · Unavailable'}
        {status === 'stale' && ' · Stale'}
      </small>
    </div>
  );
}
