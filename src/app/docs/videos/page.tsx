import type { Metadata } from 'next';
import { docsBreadcrumbJsonLd, jsonLdScriptProps } from '@/lib/json-ld';
import { TUTORIAL_VIDEO_GROUPS } from '@/lib/tutorial-videos';
import { DocsHeader, TextLink } from '@/components/docs/docs-ui';
import { DocVideo } from '@/components/docs/doc-video';

const PATH = '/docs/videos';

export const metadata: Metadata = {
  title: 'Video tutorials — Entrify Docs',
  description:
    'Short narrated walkthroughs of Entrify: join your batch, publish an HTML page, deploy from GitHub, the CLI or Claude, build a WordPress site, add a custom domain, track a batch as a mentor, and use the Project Hub.',
  alternates: { canonical: PATH },
};

export default function VideosDocsPage(): React.ReactElement {
  return (
    <div className="space-y-12">
      <script {...jsonLdScriptProps(docsBreadcrumbJsonLd('Video tutorials', PATH))} />

      <DocsHeader eyebrow="Getting Started" title="Video tutorials">
        <p>
          Each video is a 1 to 6 minute walkthrough of one task, recorded in Entrify itself. Press play to watch it
          here, or open it in Google Drive.
        </p>
      </DocsHeader>

      {TUTORIAL_VIDEO_GROUPS.map((group) => (
        <section key={group.title} className="space-y-5">
          <h2 className="text-xl font-semibold">{group.title}</h2>
          <div className="grid gap-8 md:grid-cols-2">
            {group.videos.map((video) => (
              <div key={video.driveId} className="space-y-1">
                <DocVideo video={video} />
                {video.docHref && (
                  <p className="text-sm text-muted-foreground">
                    Prefer reading? <TextLink href={video.docHref}>See the written guide</TextLink>.
                  </p>
                )}
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
