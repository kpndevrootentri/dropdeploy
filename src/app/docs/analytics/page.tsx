import type { Metadata } from 'next';
import { docsBreadcrumbJsonLd, jsonLdScriptProps } from '@/lib/json-ld';
import { DocsHeader, Pre, QA } from '@/components/docs/docs-ui';

const PATH = '/docs/analytics';
const TITLE = 'What visitor analytics does Entrify collect for my site?';

export const metadata: Metadata = {
  title: 'Visitor analytics — Entrify Docs',
  description:
    'Entrify counts page views, visitors, sessions and where they came from for every site it hosts, without cookies, stored IP addresses or lasting visitor IDs. Includes text for your own privacy notice.',
  alternates: { canonical: PATH },
};

const NOTICE = `This site is hosted on Entrify, which keeps cookieless visitor statistics for it: the pages viewed, \
the site that linked to them, campaign tags in the link, the browser, operating system, device type and \
country. Entrify does not set cookies for this, does not store IP addresses, and does not keep any ID that \
follows a visitor from one day to the next or from one site to another. Visits on the same day are told \
apart with a one-way code built from the IP address and browser with a salt that changes every day and is \
then deleted. The statistics are kept for a limited time and are only shown to the site's owner.`;

export default function AnalyticsDocsPage(): React.ReactElement {
  return (
    <div className="space-y-10">
      <script {...jsonLdScriptProps(docsBreadcrumbJsonLd('Visitor analytics', PATH))} />

      <DocsHeader eyebrow="Getting Started" title={TITLE}>
        <p>
          Entrify counts visits as it serves your pages, so nothing is added to your site. Open your project and
          choose <em>Analytics</em> to see visitors, views, sessions, top pages, where visitors came from, and their
          countries, browsers and devices. Bots are left out.
        </p>
      </DocsHeader>

      <QA question="What is stored, and what is not?">
        <ul className="list-disc pl-5 space-y-1">
          <li>Stored: the page path, the linking site&apos;s host name, utm_source, utm_medium and utm_campaign, browser, operating system, device type, country, the status code and how long the page took.</li>
          <li>Not stored: IP addresses, cookies, the full user agent, or any account. A path segment that looks like an email address is replaced with [email].</li>
          <li>
            To count visitors, Entrify hashes the IP address and browser with a random salt for the day. The salt is
            deleted after two days, so the same person counts as a new visitor each day and on each site.
          </li>
          <li>Views less than 30 minutes apart from the same visitor form one session.</li>
          <li>Each day&apos;s totals (views, visitors, sessions, single-view sessions) are kept for 13 months, for the 180 and 365 day ranges and the CSV export.</li>
        </ul>
      </QA>

      <QA question="Can I turn it off?">
        <p>
          Yes. In the project&apos;s <em>Settings</em>, set <em>Visitor analytics</em> to Off and nothing more is
          recorded for the site. Server only records what the server sees and never adds anything to your pages.
        </p>
      </QA>

      <QA question="What can I add to my own privacy notice?">
        <p>Copy this into your site&apos;s privacy notice and adjust it to your site:</p>
        <Pre>{NOTICE}</Pre>
      </QA>
    </div>
  );
}
