import type { Metadata } from 'next';
import { docsBreadcrumbJsonLd, howToJsonLd, jsonLdScriptProps } from '@/lib/json-ld';
import { Code, DocsHeader, Note, QA, Steps, stepsForJsonLd, type DocStep } from '@/components/docs/docs-ui';
import { VideoSection } from '@/components/docs/doc-video';

const PATH = '/docs/custom-domains';
const TITLE = 'How do I use my own domain?';

export const metadata: Metadata = {
  title: 'Use your own domain — Entrify Docs',
  description:
    'Show your Entrify site at a domain you own, such as www.example.com: add it under Domains, copy the TXT and CNAME (or A) records to your domain provider, and Entrify sets up HTTPS on its own.',
  alternates: { canonical: PATH },
};

const STEPS: DocStep[] = [
  {
    name: 'Open Domains and click Add a domain',
    text: 'Open your project, choose Domains, click Add a domain, type the domain you own (for example www.example.com), and click Continue.',
  },
  {
    name: 'Copy the two records',
    text: 'Entrify shows two DNS records. "Prove you own it" is a TXT record. "Send visitors to us" is a CNAME record for a subdomain such as www, or an A record for a domain without www. Use the copy buttons to avoid typos.',
  },
  {
    name: 'Add them at your domain provider',
    text: 'Sign in where you bought the domain (GoDaddy, Namecheap and so on), open its DNS settings, and add both records. Put the Host Entrify shows in the provider\'s Name or Host field. If a www record already exists, edit it instead of adding a second one.',
  },
  {
    name: 'Wait for Live',
    text: 'Entrify checks every couple of minutes, or click Check now. The status goes from Ownership confirmed to Getting its certificate to Live. New records can take from a few minutes to a few hours to show up.',
  },
];

export default function CustomDomainsDocsPage(): React.ReactElement {
  return (
    <div className="space-y-10">
      <script {...jsonLdScriptProps([docsBreadcrumbJsonLd('Use your own domain', PATH), howToJsonLd(TITLE, stepsForJsonLd(STEPS))])} />

      <DocsHeader eyebrow="Getting Started" title={TITLE}>
        <p>
          Open the project&apos;s <em>Domains</em> tab, add the domain, and copy the two DNS records it shows to your
          domain provider. Entrify checks them, sets up HTTPS, and your site opens at your domain.
        </p>
      </DocsHeader>

      <VideoSection titles={['Use your own domain']} />

      <Steps steps={STEPS} />

      <QA question="www or no www?">
        <p>
          Type the domain the way you want visitors to use it. <Code>www.example.com</Code> gets a CNAME record;{' '}
          <Code>example.com</Code> gets an A record. The steps at your provider are the same.
        </p>
      </QA>

      <QA question="I typed the wrong domain">
        <p>
          Click <em>Remove</em> on it, then <em>Yes, remove</em>, and add the right one.
        </p>
      </QA>

      <Note>
        <p>
          The number of custom domains you can add depends on your account. If <em>Add a domain</em> says you have
          used them all, ask your mentor or an admin.
        </p>
      </Note>
    </div>
  );
}
