import type { Metadata } from 'next';
import { docsBreadcrumbJsonLd, howToJsonLd, jsonLdScriptProps } from '@/lib/json-ld';
import { Code, DocsHeader, DocsNext, Note, QA, Steps, stepsForJsonLd, type DocStep } from '@/components/docs/docs-ui';
import { VideoSection } from '@/components/docs/doc-video';

const PATH = '/docs/environment-variables';
const TITLE = 'How do I add environment variables?';

export const metadata: Metadata = {
  title: 'Environment variables — Entrify Docs',
  description:
    'Add settings and secrets such as API keys to your Entrify project without putting them in your code: open Environment, add a key and value, then redeploy.',
  alternates: { canonical: PATH },
};

const STEPS: DocStep[] = [
  {
    name: 'Open your project and choose Environment',
    text: 'Sign in, open the project from your dashboard, and choose Environment in the project menu.',
  },
  {
    name: 'Click Add variable',
    text: 'Type the name in Key, such as SITE_MESSAGE, and the value in Value. Leave Environment set to All to use it on every deployment.',
  },
  {
    name: 'Redeploy to apply it',
    text: 'Entrify shows "Saved. Redeploy to apply." Your site reads the new value only after the next deployment, so click Redeploy.',
  },
];

export default function EnvironmentVariablesDocsPage(): React.ReactElement {
  return (
    <div className="space-y-10">
      <script {...jsonLdScriptProps([docsBreadcrumbJsonLd('Environment variables', PATH), howToJsonLd(TITLE, stepsForJsonLd(STEPS))])} />

      <DocsHeader eyebrow="Getting Started" title={TITLE}>
        <p>
          An environment variable is a setting your site reads when it runs, kept on Entrify instead of in your code.
          Open the project&apos;s <em>Environment</em> tab, click <em>Add variable</em>, then redeploy.
        </p>
      </DocsHeader>

      <VideoSection titles={['Environment variables']} />

      <Steps steps={STEPS} />

      <QA question="How does my code read it?">
        <p>
          The same way as on your own computer. In Node.js it is <Code>process.env.SITE_MESSAGE</Code>, in Python{' '}
          <Code>os.environ[&quot;SITE_MESSAGE&quot;]</Code>.
        </p>
      </QA>

      <QA question="Are the values safe?">
        <p>
          Values are stored encrypted and shown as dots in the dashboard. Batch mentors who can see your project
          cannot see its environment variables.
        </p>
      </QA>

      <Note>
        <p>
          Keep API keys and passwords here, not in your code. Anyone can read the code of a public GitHub repository.
        </p>
      </Note>

      <DocsNext href="/docs/troubleshooting" label="When something goes wrong" />
    </div>
  );
}
