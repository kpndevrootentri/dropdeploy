import type { Metadata } from 'next';
import { docsBreadcrumbJsonLd, jsonLdScriptProps } from '@/lib/json-ld';
import { DocsHeader, Pre, QA } from '@/components/docs/docs-ui';
import { VideoSection } from '@/components/docs/doc-video';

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
country, and on pages with its script, time spent, scroll depth and clicks on outbound links, downloads and \
marked buttons. Entrify does not set cookies for this, does not store IP addresses, and does not keep any ID that \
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

      <VideoSection titles={["See your website's visitor stats"]} />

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

      <QA question="What does the page script add?">
        <p>
          With <em>Visitor analytics</em> set to Full, Entrify adds a small script to every HTML page of a static site
          when it deploys. It measures what the server cannot see: views when a single-page app changes route, active
          time (the tab is visible and the visitor did something in the last 30 seconds), how far visitors scroll,
          clicks on links to other sites, file downloads and your own events. It sets no cookies, stores no ID, and
          does nothing for visitors whose browser sends Global Privacy Control.
        </p>
        <p>
          The path <code>/_entrify/</code> is reserved on every site: Entrify serves the script at{' '}
          <code>/_entrify/a.js</code> and receives its data at <code>/_entrify/e</code>, so your app never sees
          requests to them.
        </p>
      </QA>

      <QA question="How do I add the script to an app that runs in a container?">
        <p>Only static sites get it automatically. For any other app, add this tag to the head of its pages:</p>
        <Pre>{'<script defer src="/_entrify/a.js"></script>'}</Pre>
      </QA>

      <QA question="How do I record my own events?">
        <p>Add a data-entrify-event attribute to anything visitors click, or call entrify.track from your code:</p>
        <Pre>{`<button data-entrify-event="Signup">Sign up</button>

<script>
  window.entrify && window.entrify.track('Plan chosen', { plan: 'pro' });
</script>`}</Pre>
        <p>
          Event names and property names are up to 50 letters, digits, spaces and <code>_ . : / -</code>; any other
          character is replaced with <code>_</code>. Up to 5 properties, each value up to 100 characters. Add an event
          name or a page path (without <code>?</code> or <code>#</code>) as a goal under <em>Analytics</em> to see how
          many sessions reach it. Calls made before the script loads can be queued in{' '}
          <code>{"window.entrify = { q: [['Signup']] }"}</code>; the script sends them when it starts.
        </p>
        <p>
          A site records up to 50,000 script events a day (UTC), and one visitor&apos;s IP address up to 1,000 of them,
          so a single sender cannot use up the site&apos;s share. Page loads counted by the server are not limited.
        </p>
      </QA>

      <QA question="How do I keep my own visits out?">
        <p>
          Open your site once with <code>?entrify_ignore=1</code> at the end of the address (or use <em>Exclude my
          visits</em> under Analytics). That browser is then ignored by the script on that site;{' '}
          <code>?entrify_ignore=0</code> undoes it. The server still counts page loads.
        </p>
      </QA>

      <QA question="What can I add to my own privacy notice?">
        <p>Copy this into your site&apos;s privacy notice and adjust it to your site:</p>
        <Pre>{NOTICE}</Pre>
      </QA>
    </div>
  );
}
