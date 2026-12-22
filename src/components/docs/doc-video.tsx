'use client';

import { useState } from 'react';
import { ExternalLink, Play } from 'lucide-react';
import { tutorialVideo, type TutorialVideo } from '@/lib/tutorial-videos';

/** Click-to-play: the Drive player (and its requests) loads only when the reader asks for it. */
export function DocVideo({ video }: { video: TutorialVideo }): React.ReactElement {
  const [isPlaying, setIsPlaying] = useState(false);
  const viewUrl = `https://drive.google.com/file/d/${video.driveId}/view`;

  return (
    <figure className="space-y-2">
      <div className="relative aspect-video overflow-hidden rounded-xl border border-border bg-muted">
        {isPlaying ? (
          <iframe
            src={`https://drive.google.com/file/d/${video.driveId}/preview`}
            title={`Video: ${video.title}`}
            allow="autoplay; fullscreen"
            allowFullScreen
            className="absolute inset-0 h-full w-full"
          />
        ) : (
          <button
            type="button"
            onClick={() => setIsPlaying(true)}
            className="group absolute inset-0 flex flex-col items-center justify-center gap-3 bg-gradient-to-br from-blue-500/10 via-background to-emerald-500/10 text-center"
          >
            <span className="flex h-16 w-16 items-center justify-center rounded-full bg-blue-500 text-white shadow-lg transition-transform group-hover:scale-105">
              <Play className="h-7 w-7 translate-x-0.5" fill="currentColor" aria-hidden="true" />
            </span>
            <span className="px-4 text-base font-semibold">{video.title}</span>
            <span className="text-xs text-muted-foreground">Narrated walkthrough · {video.duration}</span>
          </button>
        )}
      </div>
      <figcaption className="flex justify-end text-xs text-muted-foreground">
        <a href={viewUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 hover:text-foreground">
          Open in Google Drive
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
      </figcaption>
    </figure>
  );
}

/** "Watch it" block for a docs page, by video title. */
export function VideoSection({ titles }: { titles: readonly string[] }): React.ReactElement {
  return (
    <section className="space-y-3" aria-label="Video walkthrough">
      <h2 className="text-xl font-semibold">{titles.length > 1 ? 'Watch the videos' : 'Watch the video'}</h2>
      {titles.map((title) => (
        <DocVideo key={title} video={tutorialVideo(title)} />
      ))}
    </section>
  );
}
