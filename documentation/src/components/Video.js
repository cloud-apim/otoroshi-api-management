// A video of the site (documentation/static/video), its poster shown until it is played:
// <Video src="/video/teaser.mp4" poster="/video/teaser.jpg" title="…" />
import React from 'react';
import useBaseUrl from '@docusaurus/useBaseUrl';

export default function Video({ src, poster, title, autoPlay = false }) {
  const url = useBaseUrl(src);
  const posterUrl = useBaseUrl(poster || '');
  return (
    <figure className="apim-video">
      <video
        controls
        playsInline
        preload={autoPlay ? 'auto' : 'none'}
        poster={poster ? posterUrl : undefined}
        aria-label={title}
        autoPlay={autoPlay}
        muted={autoPlay}
        loop={autoPlay}
      >
        <source src={url} type="video/mp4" />
        <a href={url}>{title || 'The video'}</a>
      </video>
      {title && <figcaption>{title}</figcaption>}
    </figure>
  );
}
