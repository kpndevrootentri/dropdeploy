import type { Metadata } from 'next';
import { docsBreadcrumbJsonLd, jsonLdScriptProps } from '@/lib/json-ld';
import { DocsHeader, QA, TextLink } from '@/components/docs/docs-ui';
import { ReportForm } from './report-form';

const PATH = '/acceptable-use';
const TITLE = 'Acceptable Use Policy';
export const metadata: Metadata = {
  title: TITLE,
  description:
    'What you may not host on Entrify, what happens to sites that break the rules, and how to report abuse or appeal a decision.',
  alternates: { canonical: PATH },
};

const NOT_ALLOWED = [
  'Malware, phishing, fake login pages, or pretending to be another brand or person',
  'Illegal content',
  'Copyright infringement, including torrent or piracy distribution',
  'Crypto mining',
  'Network abuse: port scanning, DDoS attacks, spam, open proxies, and VPN or Tor exit relays',
  'Using Entrify mainly to store files or media, such as large videos',
  'Trying to break out of your site\'s isolation, or attacking Entrify or other sites',
  'Collecting other people\'s passwords or personal data without their consent',
];

export default function AcceptableUsePage(): React.ReactElement {
  return (
    <div className="space-y-10">
      <script {...jsonLdScriptProps(docsBreadcrumbJsonLd(TITLE, PATH))} />

      <DocsHeader eyebrow="Policies" title={TITLE}>
        <p>
          Host only lawful sites and apps that don&apos;t harm people, other sites or Entrify. Entrify may stop a site
          that breaks these rules without notice. To report abuse,{' '}
          <a href="#report" className="text-blue-500 hover:underline">use the form below</a>.
        </p>
      </DocsHeader>

      <QA question="What is not allowed?">
        <p>This covers everything you deploy or upload, and anything it runs:</p>
        <ul className="list-disc pl-5 space-y-1">
          {NOT_ALLOWED.map((item) => <li key={item}>{item}</li>)}
        </ul>
      </QA>

      <QA question="What happens if a site breaks these rules?">
        <p>
          Entrify may stop the site without notice, suspend the account, and keep logs as evidence. When the law requires
          it, Entrify reports the activity to the authorities.
        </p>
      </QA>

      <QA id="analytics" question="Does Entrify collect data about visitors to hosted sites?">
        <p>
          Sites hosted on Entrify get cookieless visitor statistics: pages viewed, the linking site, campaign tags,
          browser, operating system, device type and country. No cookies are set, IP addresses are not stored, and no
          ID follows a visitor from one day or site to the next. Only the site&apos;s owner sees them, and they can
          turn them off. See <TextLink href="/docs/analytics">Visitor analytics</TextLink>.
        </p>
      </QA>

      <QA id="report" question="How do I report abuse?">
        <p>
          Send the site&apos;s URL and what you saw, such as a page asking for passwords or a file that shouldn&apos;t be
          there. You don&apos;t need an Entrify account. The report goes to the Entrify admins, who act on it; you
          won&apos;t get a reply.
        </p>
        <ReportForm />
      </QA>

      <QA id="appeal" question="How do I appeal?">
        <p>
          If your site was stopped or your account suspended, use the <a href="#report" className="text-blue-500 hover:underline">form above</a> with
          the reason &ldquo;Appeal&rdquo;. Say which site or account it is and why you think the decision is wrong. An
          admin reviews it and restores the site if the decision was wrong.
        </p>
      </QA>
    </div>
  );
}
