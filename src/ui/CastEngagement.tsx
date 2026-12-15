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
  subscribeEngagementInvalidation,
  type CastEngagement as Counts
} from '../protocol/castEngagement';

import {
  createEngagementRefresh,
  type EngagementRefresh
} from '../protocol/engagementRefresh';

interface CountState {
  key: string;
  status: 'loading' | 'ready' | 'unavailable' | 'stale';
  counts: Counts | null;
}

export function CastEngagement({ cast }: { cast: Cast }) {
  const key = `${cast.network}:${engagementKey(cast)}`;
  const element = useRef<HTMLDivElement>(null);
  const refreshRef = useRef<EngagementRefresh | null>(null);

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
    const target = Object.freeze({
      fid: cast.fid,
      hash: '0x' + cast.hash.replace(/^0x/i, '').toLowerCase()
    });

    const refresh = createEngagementRefresh({
      async read(signal) {
        const payload = await getCastCountPayload(
          target.hash,
          signal
        );

        signal.throwIfAborted();

        return parseCastEngagement(payload, target);
      },

      onResult(counts) {
        setState({
          key,
          status: counts ? 'ready' : 'unavailable',
          counts
        });
      },

      onError() {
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
    });

    refreshRef.current = refresh;

    const unsubscribe = subscribeEngagementInvalidation(
      target,
      () => refresh.invalidate()
    );

    return () => {
      unsubscribe();
      refresh.stop();

      if (refreshRef.current === refresh) {
        refreshRef.current = null;
      }
    };
  }, [key]);

  useEffect(() => {
    const refresh = refreshRef.current;

    if (!refresh) return;

    const update = () => {
      refresh.setActive(
        visible && document.visibilityState === 'visible'
      );
    };

    update();

    document.addEventListener('visibilitychange', update);

    return () => {
      document.removeEventListener('visibilitychange', update);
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
