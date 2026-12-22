import type { Metadata } from 'next';
import { docsBreadcrumbJsonLd, howToJsonLd, jsonLdScriptProps } from '@/lib/json-ld';
import { Code, DocsHeader, DocsNext, QA, Steps, TextLink, stepsForJsonLd, type DocStep } from '@/components/docs/docs-ui';
import { VideoSection } from '@/components/docs/doc-video';

const PATH = '/docs/wordpress';
const TITLE = 'How do I create a WordPress site?';

export const metadata: Metadata = {
  title: 'Create a WordPress site — Entrify Docs',
  description:
    'Create a WordPress website on Entrify in about five minutes with no code and no repository: pick New WordPress site, give it a name, run the WordPress install, and make it public.',
  alternates: { canonical: PATH },
};

const STEPS: DocStep[] = [
  {
    name: 'Sign in to Entrify',
    text: 'Log in and open your dashboard. If your mentor gave you a batch join link, open it to create your account first.',
  },
  {
    name: 'Choose New WordPress site',
    text: 'Click Create project, then New WordPress site. No repository or code is needed.',
  },
  {
    name: 'Name the site and click Create WordPress site',
    text: 'Use 3 to 50 characters. The name becomes the site address, such as my-blog.entrify.site.',
  },
  {
    name: 'Wait until the deployment shows Live',
    text: 'Entrify opens the Deployments tab while it starts your site. This usually takes under a minute. Click View logs to watch it.',
  },
  {
    name: 'Open the site and run the WordPress install',
    text: 'On the Overview tab, click the open icon (↗) next to your site address. Pick a language, then enter a site title, an admin username, a strong password and your email, and click Install WordPress. Write the password down: it is separate from your Entrify password.',
  },
  {
    name: 'Log in to WordPress',
    text: 'Log in with the username and password you just chose. You are now in the WordPress dashboard (wp-admin), where you write posts, add pages and change the theme.',
  },
  {
    name: 'Make the site public',
    text: 'When the site is ready to share, open the project Settings tab and turn off Private URL. Anyone with the link can then visit it.',
  },
];

export default function WordPressGuidePage(): React.ReactElement {
  return (
    <div className="space-y-10">
      <script {...jsonLdScriptProps([docsBreadcrumbJsonLd('Create a WordPress site', PATH), howToJsonLd(TITLE, stepsForJsonLd(STEPS))])} />

      <DocsHeader eyebrow="Getting Started" title={TITLE}>
        <p>
          Choose <em>New WordPress site</em> when you create a project, give it a name, and your own WordPress website
          is live at <Code>your-name.entrify.site</Code> in about five minutes. No code, no repository and no database
          to set up.
        </p>
      </DocsHeader>

      <VideoSection titles={['Create a WordPress site', 'WordPress basics']} />

      <Steps steps={STEPS} />

      <QA question="Why is my new site private?">
        <p>
          A new WordPress site starts private so nobody else can open the install page and create the admin account
          before you do. While it is private, only you, people you give access to, and your batch mentors can open it,
          and they must sign in to Entrify first. Turn off <em>Private URL</em> in Settings once you have finished the
          install.
        </p>
      </QA>

      <QA question="Can I add themes and plugins?">
        <p>
          Yes. In wp-admin, go to the <em>Appearance → Themes</em> or <em>Plugins</em> menu and install them as you
          would on any WordPress site. Your site uses a SQLite database, so a few plugins that need MySQL may not work.
        </p>
      </QA>

      <QA question="What are the limits?">
        <ul className="list-disc pl-5 space-y-1">
          <li>Each upload, such as an image or a plugin, can be at most 64 MB.</li>
          <li>WordPress core updates are handled by Entrify, so wp-admin may say a new version is available. You can ignore it.</li>
          <li>A new site uses one project from your quota.</li>
          <li>Your posts, pages and uploads are kept when the site restarts or is redeployed.</li>
        </ul>
      </QA>

      <QA question="Can I deploy WordPress from a Git repository instead?">
        <p>
          Yes, for developers who keep their themes and plugins in git. See{' '}
          <TextLink href="/docs/frameworks/wordpress">WordPress framework</TextLink> for the repository layout.
        </p>
      </QA>

      <DocsNext href="/docs/faq" label="FAQ" />
    </div>
  );
}
