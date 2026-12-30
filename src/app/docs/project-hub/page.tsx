import type { Metadata } from 'next';
import { docsBreadcrumbJsonLd, jsonLdScriptProps } from '@/lib/json-ld';
import { tutorialVideo } from '@/lib/tutorial-videos';
import { DocsHeader, DocsNext, QA, TextLink } from '@/components/docs/docs-ui';
import { DocVideo } from '@/components/docs/doc-video';

const PATH = '/docs/project-hub';
const TITLE = 'What is the Project Hub?';

export const metadata: Metadata = {
  title: 'Project Hub — Entrify Docs',
  description:
    'The Project Hub shows mentor-verified projects built by learners. Add your project, get it reviewed, share your portfolio, and choose what the public can see.',
  alternates: { canonical: PATH },
};

export default function ProjectHubDocsPage(): React.ReactElement {
  return (
    <div className="space-y-10">
      <script {...jsonLdScriptProps(docsBreadcrumbJsonLd('Project Hub', PATH))} />

      <DocsHeader eyebrow="Project Hub" title={TITLE}>
        <p>
          It is the public <TextLink href="/explore">Explore</TextLink> page: projects built by learners in a batch, each
          checked by a mentor. A project goes from draft, to submitted, to verified. It shows on Explore once it is
          verified, its listing is published and its owner has turned on their public profile. Anyone can search it by
          project or learner name, or pick a course.
        </p>
      </DocsHeader>

      <DocVideo video={tutorialVideo('What is the Project Hub?')} />

      <QA id="add-your-project" question="How do I add my project?">
        <DocVideo video={tutorialVideo('Add your project to the hub')} />
        <ol className="list-decimal pl-5 space-y-1">
          <li>Open your project&apos;s <em>Publish</em> tab, write a short description, pick one to three skills it shows and click <em>Publish to Explore</em>. <em>How you built it</em> is optional: say in up to 1,500 characters what problem you solved and what was hard. It shows on your project&apos;s public page and to your mentor.</li>
          <li>In <em>Settings</em>, under <em>Public profile</em>, choose a portfolio address and turn on <em>Show my portfolio and verified projects publicly</em>.</li>
          <li>Back on the <em>Publish</em> tab, click <em>Submit for review</em>. The project must be in your batch and public.</li>
          <li>If your mentor asks for a change, their note shows on the same tab. Fix it and click <em>Submit again</em>.</li>
          <li>Once it is verified, the tab says <em>Listed on Explore</em>.</li>
        </ol>
        <p>Entrify doesn&apos;t email you about reviews, so check the tab. Changing a link on a waiting or verified project sends it back to draft. Changing the wording or skills keeps its status.</p>
      </QA>

      <QA id="portfolio" question="What can the public see about me?">
        <DocVideo video={tutorialVideo('Your portfolio and privacy')} />
        <p>
          Nothing until you turn on your public profile. Then your portfolio at <code>/u/your-address</code> shows your
          display name, what you wrote about yourself and your verified projects. Your course shows, on your
          portfolio and your projects, only if you turn on <em>Show my course</em>. Until then your projects are also left
          out of the course&apos;s page and filter. Your batch name and email are never shown. Turn the profile off again and your portfolio and
          projects leave the hub, usually within half a minute.
        </p>
      </QA>

      <QA id="review" question="How do I review a project as a mentor?">
        <DocVideo video={tutorialVideo('Review a project')} />
        <p>
          Open your batch: projects waiting for you are at the top. On the review page, click <em>Open live project</em>{' '}
          and go through the four checks: live and public, works on a phone, the learner&apos;s own content, and SEO basics
          in place. Tick all four to <em>Verify project</em>, or write a note and click <em>Request changes</em>.
        </p>
      </QA>

      <QA id="courses" question="How do I manage courses and badges as an admin?">
        <DocVideo video={tutorialVideo('Courses and badges')} />
        <p>
          Create a course under <em>Courses</em>, then choose it as the <em>Course page</em> on the batch&apos;s admin
          page. The course&apos;s public page lists the verified projects of its batches, from learners who
          turned on <em>Show my course</em>. Under <em>Showcase</em>,{' '}
          <em>Feature</em> puts a project first on Explore, and <em>Remove badge</em> takes it off the hub until a mentor
          verifies it again. The most recently published featured project is the <em>Project of the month</em>: to choose
          one, unfeature the others.
        </p>
      </QA>

      <DocsNext href="/docs/mentors" label="For mentors" />
    </div>
  );
}
