import type { Metadata } from 'next';
import { docsBreadcrumbJsonLd, howToJsonLd, jsonLdScriptProps } from '@/lib/json-ld';
import { DocsHeader, DocsNext, Note, QA, Steps, TextLink, stepsForJsonLd, type DocStep } from '@/components/docs/docs-ui';
import { VideoSection } from '@/components/docs/doc-video';

const PATH = '/docs/troubleshooting';
const TITLE = 'What do I do when my site is not working?';

export const metadata: Metadata = {
  title: 'When something goes wrong — Entrify Docs',
  description:
    'Check your deployments, read the build log, redeploy, or roll back to an earlier version that worked. Every Entrify deployment keeps its log, and the one marked Live is what visitors see.',
  alternates: { canonical: PATH },
};

const STEPS: DocStep[] = [
  {
    name: 'Open the Deployments tab',
    text: 'Sign in, open your project from the dashboard, and choose Deployments. Each row is one deployment, newest first. The row marked Live is the version visitors see.',
  },
  {
    name: 'Read the log',
    text: 'Click View logs on the deployment. The log shows each step of the build and start. When a deployment fails, the reason is near the end of its log.',
  },
  {
    name: 'Redeploy',
    text: 'Click Redeploy to put the site online again from the same source. A new deployment appears at the top and becomes Live when it is done. For a WordPress site, your posts and pages stay as they are.',
  },
  {
    name: 'Or roll back to a version that worked',
    text: 'On an earlier deployment that says Deployed, click Roll back, then confirm. That version goes Live again, and its new row says "rollback of" so you can see where it came from.',
  },
];

export default function TroubleshootingDocsPage(): React.ReactElement {
  return (
    <div className="space-y-10">
      <script {...jsonLdScriptProps([docsBreadcrumbJsonLd('When something goes wrong', PATH), howToJsonLd(TITLE, stepsForJsonLd(STEPS))])} />

      <DocsHeader eyebrow="Getting Started" title={TITLE}>
        <p>
          Open the project&apos;s <em>Deployments</em> tab and read the log of the newest deployment. Then either
          <em> Redeploy</em> to try again, or <em>Roll back</em> to an earlier version that worked.
        </p>
      </DocsHeader>

      <VideoSection titles={['When something goes wrong']} />

      <Steps steps={STEPS} />

      <QA question="What do the statuses mean?">
        <ul className="list-disc pl-5 space-y-1">
          <li><em>Deployed</em>: the build worked and the site started.</li>
          <li><em>Live</em>: the one deployment visitors see right now.</li>
          <li><em>Failed</em>: something stopped the build or start. Its log says why.</li>
        </ul>
      </QA>

      <QA question="Does rolling back undo my content?">
        <p>
          No. A rollback swaps the code only. WordPress posts, uploads and anything your app saved stay as they are.
        </p>
      </QA>

      <Note>
        <p>
          Changed an environment variable and nothing happened? The site only picks it up after a redeploy. See{' '}
          <TextLink href="/docs/environment-variables">Environment variables</TextLink>.
        </p>
      </Note>

      <DocsNext href="/docs/faq" label="Read the FAQ" />
    </div>
  );
}
