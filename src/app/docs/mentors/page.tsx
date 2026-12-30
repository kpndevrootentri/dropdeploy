import type { Metadata } from 'next';
import { docsBreadcrumbJsonLd, jsonLdScriptProps } from '@/lib/json-ld';
import { DocsHeader, QA } from '@/components/docs/docs-ui';
import { VideoSection } from '@/components/docs/doc-video';

const PATH = '/docs/mentors';
const TITLE = 'How do I run my batch as a mentor?';

export const metadata: Metadata = {
  title: 'For mentors — Entrify Docs',
  description:
    'Mentors on Entrify can invite students to a batch with a join link or by email, see every student and project, read build logs and open their sites, without changing anything.',
  alternates: { canonical: PATH },
};

export default function MentorsDocsPage(): React.ReactElement {
  return (
    <div className="space-y-10">
      <script {...jsonLdScriptProps(docsBreadcrumbJsonLd('For mentors', PATH))} />

      <DocsHeader eyebrow="For mentors" title={TITLE}>
        <p>
          Click your email at the top right, choose <em>Batches</em>, and open your batch. From there you invite
          students and follow their projects.
        </p>
      </DocsHeader>

      <VideoSection titles={['Invite students', 'Track your batch', 'Review a project']} />

      <QA question="How do students join?">
        <ul className="list-disc pl-5 space-y-1">
          <li>
            Share the <em>Join link</em> from your batch page. Students sign up and join with it. Share it only with your
            class: anyone with the link can join.
          </li>
          <li>
            Or click <em>Add students</em> and type up to 100 emails, one per line. People without an Entrify account
            get an invite by email to choose a password, valid for 7 days. Students who already have an account should
            use the join link.
          </li>
        </ul>
      </QA>

      <QA question="What can I see?">
        <p>
          The <em>Students</em> list shows who joined and when, and how many projects each one has.{' '}
          <em>Students&apos; projects</em> shows every project in the batch with its latest deploy. Click{' '}
          <em>Build logs</em> to read a project&apos;s last deployments, or open its site.
        </p>
      </QA>

      <QA question="Can I change a student's project?">
        <p>
          No. Mentor access is read-only: you can&apos;t edit, redeploy or delete a student&apos;s project, and their
          environment variables and terminal stay private to them.
        </p>
      </QA>
    </div>
  );
}
