import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, Bot, FileCode2, GitBranch, Terminal } from 'lucide-react';
import { CopyValue } from '@/components/ui/copy-value';
import { CLAUDE_MCP_ADD_COMMAND, Code, DocsHeader, Pre, QA, TextLink } from '@/components/docs/docs-ui';

// The title comes from the docs layout ("Docs"); this page adds only its own description.
export const metadata: Metadata = {
  description:
    'Deploy to Entrify from the dashboard with a Git repository, by uploading an HTML page, with the entrify CLI (npm install -g entrify-deploy), or from Claude and other MCP clients.',
  alternates: { canonical: '/docs' },
};

const WAYS = [
  {
    Icon: GitBranch,
    title: 'Dashboard and Git',
    text: 'Connect GitHub or GitLab, pick a repository and click Deploy. Entrify detects the framework and builds it.',
    href: '/docs/getting-started',
    link: 'Create a project',
  },
  {
    Icon: FileCode2,
    title: 'HTML upload',
    text: 'Drop an .html file, a folder with index.html or a .zip on the dashboard. No git and no build.',
    href: '/docs/deploy-html',
    link: 'Publish an HTML page',
  },
  {
    Icon: Terminal,
    title: 'CLI',
    text: 'Install entrify-deploy once, then run entrify deploy in a repository or entrify upload for a page.',
    href: '/docs/cli',
    link: 'CLI reference',
  },
  {
    Icon: Bot,
    title: 'Claude and MCP',
    text: 'Ask Claude Desktop, Claude Code or another MCP client to deploy, and get the live URL back.',
    href: '/docs/mcp',
    link: 'MCP server',
  },
] as const;

const AI_OPTIONS = [
  { href: '/docs/claude-desktop', title: 'Claude Desktop', text: 'Install the one-click extension and paste an API token.' },
  { href: '/docs/claude-code', title: 'Claude Code plugin', text: 'Deploys repositories and pages, and fixes failed builds.' },
  { href: '/docs/mcp', title: 'Any MCP client', text: 'Add the MCP server to Claude Code or another client.' },
] as const;

const WHICH_TO_USE: [string, React.ReactNode][] = [
  ['A repository on GitHub or GitLab', <>The dashboard, or <Code>entrify deploy</Code></>],
  ['No code, just want a WordPress website', <><TextLink href="/docs/wordpress">New WordPress site</TextLink></>],
  ['An HTML file, a folder or a .zip', <>The dashboard, or <Code>entrify upload</Code></>],
  ['A page Claude just made', <>The Claude Desktop extension or the MCP server</>],
  ['Deploys from CI or a script', <><Code>entrify deploy --json</Code> with an <TextLink href="/docs/api-tokens">API token</TextLink></>],
];

// Comments on their own lines keep the block narrow enough for a phone.
const CLI_QUICKSTART = `npm install -g entrify-deploy
entrify auth login

# deploy a git repository
entrify deploy

# or publish a page, folder or .zip
entrify upload ./site`;


export default function DocsOverviewPage(): React.ReactElement {
  return (
    <div className="space-y-12">
      <DocsHeader eyebrow="Documentation" title="How can I deploy to Entrify?">
        <p>
          Four ways, all ending at a live <Code>your-site.entrify.site</Code> URL: connect a Git repository in the
          dashboard, upload an HTML page, run the <Code>entrify</Code> CLI, or ask Claude or another MCP client to
          deploy for you.
        </p>
      </DocsHeader>

      <ul className="grid gap-4 sm:grid-cols-2">
        {WAYS.map(({ Icon, title, text, href, link }) => (
          <li key={href} className="rounded-xl border border-border bg-card p-5 flex flex-col gap-3">
            <div className="flex items-center gap-2.5">
              <Icon className="h-5 w-5 text-blue-500 shrink-0" aria-hidden="true" />
              <h2 className="font-semibold">{title}</h2>
            </div>
            <p className="text-sm text-muted-foreground leading-relaxed flex-1">{text}</p>
            <Link href={href} className="flex items-center gap-1.5 text-sm text-blue-500 font-medium hover:underline">
              {link}
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>

      <QA id="cli" question="How do I deploy from the terminal?">
        <p>
          Install the CLI with npm (Node.js 18 or later), log in once, and run one command. Add <Code>--json</Code> to
          any command for output a script or an AI agent can read.
        </p>
        <Pre>{CLI_QUICKSTART}</Pre>
        <p>
          Every command and flag is in the <TextLink href="/docs/cli">CLI reference</TextLink>.
        </p>
      </QA>

      <QA id="mcp" question="How do I deploy from Claude or another MCP client?">
        <ul className="grid gap-3 sm:grid-cols-3">
          {AI_OPTIONS.map(({ href, title, text }) => (
            <li key={href}>
              <Link
                href={href}
                className="block h-full rounded-lg border border-border p-4 hover:bg-muted/50 transition-colors"
              >
                <span className="block font-medium text-foreground">{title}</span>
                <span className="block mt-1 text-xs leading-relaxed">{text}</span>
              </Link>
            </li>
          ))}
        </ul>
        <p>
          The MCP server gives Claude two tools: <Code>deploy_to_entrify</Code> publishes a page and returns its URL,
          and <Code>list_my_sites</Code> lists your sites. To add it to Claude Code, create a Deploy only{' '}
          <TextLink href="/docs/api-tokens">API token</TextLink> and run:
        </p>
        <CopyValue label="Command" value={CLAUDE_MCP_ADD_COMMAND} />
      </QA>

      <QA question="Which should I use?">
        <div className="rounded-xl border border-border overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/40 border-b border-border">
                <th scope="col" className="text-left px-4 py-2.5 font-medium text-foreground">What you have</th>
                <th scope="col" className="text-left px-4 py-2.5 font-medium text-foreground">Use</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {WHICH_TO_USE.map(([have, use]) => (
                <tr key={have}>
                  <td className="px-4 py-3 align-top">{have}</td>
                  <td className="px-4 py-3 align-top">{use}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          New to Entrify? Start with <TextLink href="/docs/getting-started">Project Creation</TextLink>,{' '}
          <TextLink href="/docs/wordpress">Create a WordPress site</TextLink>, watch the{' '}
          <TextLink href="/docs/videos">video tutorials</TextLink>, or read the <TextLink href="/docs/faq">FAQ</TextLink>.
        </p>
      </QA>
    </div>
  );
}
