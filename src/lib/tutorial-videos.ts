/** Narrated tutorial videos, hosted on Google Drive (shared as "anyone with the link"). */

export interface TutorialVideo {
  /** Google Drive file id. */
  driveId: string;
  title: string;
  /** Length as shown to readers, m:ss. */
  duration: string;
  /** The docs page that covers the same task, if there is one. */
  docHref?: string;
}

export interface TutorialVideoGroup {
  title: string;
  videos: TutorialVideo[];
}

export const TUTORIAL_VIDEO_GROUPS: TutorialVideoGroup[] = [
  {
    title: 'Getting started',
    videos: [
      { driveId: '1mIl9Ph1CYi1UlcPCucJNh3WUtuRMcony', title: 'Join your batch', duration: '2:33' },
      { driveId: '1dwpS11ewhrd7QswJQ4e76r_-hEiWS66I', title: 'Share your website: private or public', duration: '2:34' },
      { driveId: '1qa2oOWDbFxSLALTXY8BYEIUBEdiQSLIW', title: "See your website's visitor stats", duration: '3:00', docHref: '/docs/analytics' },
      { driveId: '18hvpFzCbTMu6fyTW4pEqeuLmsv-5syCK', title: 'Delete a project', duration: '2:19', docHref: '/docs/delete-project' },
    ],
  },
  {
    title: 'Publish your website',
    videos: [
      { driveId: '11NavchlJsH1f4QYWVD7Ziu9fbW9vBkLG', title: 'Publish an HTML page', duration: '3:03', docHref: '/docs/deploy-html' },
      { driveId: '1SZr4AYj-8i8P8niTo3l8Mg3aw0a726MI', title: 'Deploy from GitHub', duration: '3:18', docHref: '/docs/getting-started' },
      { driveId: '12iawVie2Rp4_WxzJi7E6B6BYZKbtk_5n', title: 'Deploy with the CLI', duration: '2:35', docHref: '/docs/cli' },
      { driveId: '1UsYj17G5NRFVQgrlNML6ssOsVzxg4Y-8', title: 'When something goes wrong', duration: '2:52', docHref: '/docs/troubleshooting' },
    ],
  },
  {
    title: 'Deploy with Claude',
    videos: [
      { driveId: '1Hk7N-6ZyQbh_DY9kc5mkMMOdZq0sMC0T', title: 'Deploy with Claude Desktop', duration: '3:33', docHref: '/docs/claude-desktop' },
      { driveId: '1ZiFzdBJfN7_cqksXldGNoT4CyG54WvVk', title: 'Deploy with Claude Code', duration: '2:35', docHref: '/docs/claude-code' },
    ],
  },
  {
    title: 'WordPress',
    videos: [
      { driveId: '1Y3PMexUYRwzNYRO3qHQpuTCMXHLTCAHR', title: 'Create a WordPress site', duration: '5:31', docHref: '/docs/wordpress' },
      { driveId: '1wu5H1XrdzlqpM3BYqBuT9sRFvmkFYnr5', title: 'WordPress basics', duration: '3:08', docHref: '/docs/wordpress' },
    ],
  },
  {
    title: 'Grow your site',
    videos: [
      { driveId: '1E8xG5XWHtC_Nhukyfr8V20UcTUJgMjuf', title: 'Environment variables', duration: '3:08', docHref: '/docs/environment-variables' },
      { driveId: '118kqtsLgnJo8lpdzTw2tXyyAFnm17djK', title: 'Use your own domain', duration: '4:05', docHref: '/docs/custom-domains' },
    ],
  },
  {
    title: 'For mentors',
    videos: [
      { driveId: '1rfsWkeVZdgY3pVJPqZTThXFzle1eZeuN', title: 'Track your batch', duration: '2:58', docHref: '/docs/mentors' },
      { driveId: '1EeZpJpY-DMvBY3LYvtAETxYpbuFu1UyW', title: 'Invite students', duration: '2:53', docHref: '/docs/mentors' },
    ],
  },
  {
    title: 'Project Hub',
    videos: [
      { driveId: '1CJU7pM-iWqyARKB7qID0eaNYdfYmYQ3L', title: 'What is the Project Hub?', duration: '1:12', docHref: '/docs/project-hub' },
      { driveId: '1z35X15YmMUoVRipWheoJ4Eo_nyFIGeRx', title: 'Add your project to the hub', duration: '1:54', docHref: '/docs/project-hub#add-your-project' },
      { driveId: '1nGJwcRZFEfLArwNCv8Kz4YG6iYSF10Oo', title: 'Your portfolio and privacy', duration: '1:47', docHref: '/docs/project-hub#portfolio' },
      { driveId: '1BTrd2eEhyo6VXsMOYYQ8GRNM5yyOccTW', title: 'Review a project', duration: '1:57', docHref: '/docs/project-hub#review' },
      { driveId: '1vw8jC8UtOl7yaFUBL7kOrXntDdrATQgX', title: 'Courses and badges', duration: '1:56', docHref: '/docs/project-hub#courses' },
    ],
  },
];

const BY_TITLE = new Map(TUTORIAL_VIDEO_GROUPS.flatMap((group) => group.videos).map((video) => [video.title, video]));

/** Looks a video up by its title; throws at build time on a typo. */
export function tutorialVideo(title: string): TutorialVideo {
  const video = BY_TITLE.get(title);
  if (!video) throw new Error(`Unknown tutorial video: ${title}`);
  return video;
}
