import { useEffect, useRef, useState } from 'react';
import type Hls from 'hls.js';
import { setVideoPlaying } from './audio';

export function VideoAttachment({
  url
}: {
  url: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const token = useRef(Symbol('video'));
  const [activated, setActivated] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!activated || failed) return;

    const element = video.current;
    if (!element) return;

    const identity = token.current;
    let disposed = false;
    let hls: Hls | undefined;

    const playing = () => setVideoPlaying(identity, true);
    const stopped = () => setVideoPlaying(identity, false);

    const fail = () => {
      if (!disposed) {
        stopped();
        setFailed(true);
      }
    };

    element.addEventListener('play', playing);
    element.addEventListener('pause', stopped);
    element.addEventListener('ended', stopped);
    element.addEventListener('error', fail);

    async function initialize() {
      if (!element) return;

      try {
        const playlist = new URL(url)
          .pathname.toLowerCase().endsWith('.m3u8');

        if (
          !playlist ||
          element.canPlayType('application/vnd.apple.mpegurl')
        ) {
          element.src = url;
          return;
        }

        const { default: Hls } = await import('hls.js');

        if (disposed) return;

        if (!Hls.isSupported()) {
          fail();
          return;
        }

        hls = new Hls({
          enableWorker: true,
          maxBufferLength: 20,
          maxMaxBufferLength: 40
        });

        hls.on(Hls.Events.ERROR, (_, data) => {
          if (data.fatal) fail();
        });

        hls.attachMedia(element);
        hls.loadSource(url);
      } catch {
        fail();
      }
    }

    void initialize();

    return () => {
      disposed = true;

      element.removeEventListener('play', playing);
      element.removeEventListener('pause', stopped);
      element.removeEventListener('ended', stopped);
      element.removeEventListener('error', fail);

      element.pause();
      hls?.destroy();

      element.removeAttribute('src');
      element.load();

      stopped();
    };
  }, [url, activated, failed]);

  if (failed) {
    return (
      <a
        className="attachment-card"
        href={url}
        target="_blank"
        rel="noopener noreferrer"
      >
        <small>VIDEO UNAVAILABLE</small>
        <strong>Open original media</strong>
      </a>
    );
  }

  return (
    <div className="video-attachment">
      <small>VIDEO</small>

      {activated ? (
        <video
          ref={video}
          controls
          playsInline
          preload="metadata"
          aria-label="Attached video"
        />
      ) : (
        <button
          className="video-activate"
          onClick={() => setActivated(true)}
        >
          ▶ Load video
        </button>
      )}
    </div>
  );
}
