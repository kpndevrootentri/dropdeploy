import type { Metadata } from 'next';
import { docsBreadcrumbJsonLd, howToJsonLd, jsonLdScriptProps } from '@/lib/json-ld';
import { DocsHeader, Note, QA, Steps, stepsForJsonLd, type DocStep } from '@/components/docs/docs-ui';
import { VideoSection } from '@/components/docs/doc-video';

const PATH = '/docs/delete-project';
const TITLE = 'How do I delete a project?';

export const metadata: Metadata = {
  title: 'Delete a project — Entrify Docs',
  description:
    'Delete an Entrify project you no longer need: open it, go to Settings, scroll to the Danger Zone, type the project name and click Delete project. See what is removed and what to save first.',
  alternates: { canonical: PATH },
};

const STEPS: DocStep[] = [
  {
    name: 'Open the project',
    text: 'On your dashboard, find the project under Your projects and click it. Check the name and address at the top of the page.',
  },
  {
    name: 'Go to Settings and find the Danger Zone',
    text: 'Click Settings, then scroll to the bottom of the page.',
  },
  {
    name: 'Type the name and click Delete project',
    text: 'Type the project name shown above the box. The Delete project button then turns on. Click it, and you are back on the dashboard with the project gone.',
  },
];

export default function DeleteProjectDocsPage(): React.ReactElement {
  return (
    <div className="space-y-10">
      <script {...jsonLdScriptProps([docsBreadcrumbJsonLd('Delete a project', PATH), howToJsonLd(TITLE, stepsForJsonLd(STEPS))])} />

      <DocsHeader eyebrow="Getting Started" title={TITLE}>
        <p>
          Open the project, go to <em>Settings</em>, scroll down to the <em>Danger Zone</em>, type the project&apos;s
          name and click <em>Delete project</em>.
        </p>
      </DocsHeader>

      <Note>
        <p>
          Deleting cannot be undone. Save a copy of anything you may need first, above all files you uploaded and
          content you made in WordPress.
        </p>
      </Note>

      <VideoSection titles={['Delete a project']} />

      <Steps steps={STEPS} />

      <QA question="What gets deleted?">
        <ul className="list-disc pl-5 space-y-1">
          <li>The live site. Its address shows <em>Site not found</em> from then on.</li>
          <li>Every deployment, uploaded file and saved file, including a WordPress site&apos;s posts and images.</li>
          <li>The project&apos;s environment variables, custom domains, visitor statistics and Project Hub page.</li>
        </ul>
        <p>Your repository on GitHub or GitLab is not touched.</p>
      </QA>

      <QA question="Do I get the project slot back?">
        <p>Yes. A deleted project no longer counts towards your project limit, so you can create a new one.</p>
      </QA>

      <QA question="Can I hide my site instead of deleting it?">
        <p>
          Yes. In the project&apos;s <em>Settings</em>, turn on <em>Private URL</em>. Then only you, the people you give
          access to, your batch mentors and admins can open it, and you can turn it off again at any time.
        </p>
      </QA>
    </div>
  );
}
