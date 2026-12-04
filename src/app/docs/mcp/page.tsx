import type { Metadata } from 'next';
import { CopyValue } from '@/components/ui/copy-value';
import { docsBreadcrumbJsonLd, howToJsonLd, jsonLdScriptProps } from '@/lib/json-ld';
import {
  CLAUDE_MCP_ADD_COMMAND, Code, DEPLOY_TOKEN_STEP, DocsHeader, DocsNext, MCP_SERVER_COMMAND, McpToolsTable, Pre, QA, Steps,
  TextLink, stepsForJsonLd, type DocStep,
} from '@/components/docs/docs-ui';

const PATH = '/docs/mcp';
const TITLE = 'How do I add Entrify to an MCP client?';

export const metadata: Metadata = {
  title: 'MCP server — Entrify Docs',
  description:
    `Entrify's MCP server lets Claude Code and other MCP clients publish HTML pages and list your sites. Add it with claude mcp add, run it as ${MCP_SERVER_COMMAND}, and give it an API token in ENTRIFY_TOKEN.`,
  alternates: { canonical: PATH },
};

const STEPS: DocStep[] = [
  DEPLOY_TOKEN_STEP,
  {
    name: 'Add the server to Claude Code',
    text: 'Run this in a terminal, with your token in place of ent_your_token. It needs Node.js 18 or later; npx downloads the entrify-deploy package the first time.',
    command: CLAUDE_MCP_ADD_COMMAND,
  },
  {
    name: 'Check that it is connected',
    text: 'Start Claude Code and type /mcp. The entrify server should be listed as connected.',
  },
  {
    name: 'Ask Claude to deploy',
    text: 'Say "make a one-page site for my bakery and deploy it to Entrify". Claude publishes the page and replies with its live URL.',
  },
];

export default function McpPage(): React.ReactElement {
  return (
    <div className="space-y-10">
      <script {...jsonLdScriptProps([docsBreadcrumbJsonLd('MCP server', PATH), howToJsonLd(TITLE, stepsForJsonLd(STEPS))])} />

      <DocsHeader eyebrow="Deploy with AI & CLI" title={TITLE}>
        <p>
          Run Entrify&apos;s MCP server with <Code>{MCP_SERVER_COMMAND}</Code> and give it an Entrify API token in{' '}
          <Code>ENTRIFY_TOKEN</Code>. In Claude Code that is one <Code>claude mcp add</Code> command. Claude can then
          publish HTML pages to Entrify and list your sites.
        </p>
        <p>
          Using Claude Desktop? Install the <TextLink href="/docs/claude-desktop">Entrify extension</TextLink> instead:
          it runs the same server with nothing else to install.
        </p>
      </DocsHeader>

      <Steps steps={STEPS} />

      <QA question="What can the MCP server do?">
        <p>It gives the client two tools:</p>
        <McpToolsTable />
        <p>
          It publishes HTML pages, not repositories. To deploy a GitHub or GitLab repository, use the{' '}
          <TextLink href="/docs/cli">CLI</TextLink> or the <TextLink href="/docs/claude-code">Claude Code plugin</TextLink>.
        </p>
      </QA>

      <QA question="Should I use the MCP server or the Claude Code plugin?">
        <ul className="list-disc pl-5 space-y-1">
          <li>
            <strong className="text-foreground">The plugin</strong> deploys repositories and HTML pages with the{' '}
            <Code>entrify</Code> CLI, and when a build fails it reads the log, fixes the cause and deploys again.
          </li>
          <li>
            <strong className="text-foreground">The MCP server</strong> publishes the pages Claude writes and lists your
            sites. It cannot read files on your computer, and it works in any MCP client, not only Claude Code.
          </li>
        </ul>
        <p>You can add both.</p>
      </QA>

      <QA question="Where is the token saved, and how do I share the setup?">
        <p>
          <Code>claude mcp add</Code> saves the server and its token in your Claude Code settings on this computer, for
          the current project. Add <Code>-s user</Code> to use it in every project.
        </p>
        <p>
          To share the setup with a team, add it to the project&apos;s <Code>.mcp.json</Code> with a reference to the
          token instead of the token itself, so the token never lands in the repository:
        </p>
        <CopyValue label="Command" value={`claude mcp add -s project entrify -e 'ENTRIFY_TOKEN=\${ENTRIFY_TOKEN}' -- ${MCP_SERVER_COMMAND}`} />
        <p>
          Each person then sets <Code>ENTRIFY_TOKEN</Code> to their own token in their shell, and Claude Code asks them
          to approve the server the first time.
        </p>
      </QA>

      <QA question="How do I add it to another MCP client?">
        <p>
          Any client that runs local (stdio) MCP servers can start it. Most take a config like this; see your
          client&apos;s docs for where it goes:
        </p>
        <Pre>{`{
  "mcpServers": {
    "entrify": {
      "command": "npx",
      "args": ["-y", "entrify-deploy", "mcp"],
      "env": { "ENTRIFY_TOKEN": "ent_your_token" }
    }
  }
}`}</Pre>
        <p>
          It is listed in the MCP Registry as <Code>io.github.kpndevrootentri/entrify</Code>. <Code>ENTRIFY_URL</Code> is
          optional and defaults to <Code>https://entrify.site</Code>.
        </p>
      </QA>

      <QA question="Is it safe?">
        <ul className="list-disc pl-5 space-y-1">
          <li>The server cannot read files on your computer. It publishes only the page the client sends in the tool call.</li>
          <li>
            It never replaces a site on its own. If the name is taken, the tool refuses and Claude asks whether to update
            that site or use another name.
          </li>
          <li>
            A <TextLink href="/docs/api-tokens">Deploy only token</TextLink> can upload and deploy sites, but cannot read
            environment variables, change settings or delete anything. Revoke it in Settings at any time.
          </li>
        </ul>
      </QA>

      <QA question="What if it doesn't work?">
        <dl className="space-y-3">
          <div>
            <dt className="font-medium text-foreground">&ldquo;Entrify needs an API token&rdquo; or &ldquo;not valid or has expired&rdquo;</dt>
            <dd>
              The token is missing, expired or revoked. <TextLink href="/settings#api-tokens">Create a new one</TextLink>,
              run <Code>claude mcp remove entrify</Code>, then add the server again with the new token.
            </dd>
          </div>
          <div>
            <dt className="font-medium text-foreground">/mcp shows entrify as failed</dt>
            <dd>
              Check that <Code>node --version</Code> prints 18 or later. If the first start timed out while npx downloaded
              the package, restart Claude Code. A desktop app may not find <Code>npx</Code> when Node.js was installed with
              nvm: use the full paths, as in the{' '}
              <TextLink href="/docs/claude-desktop">Claude Desktop manual setup</TextLink>.
            </dd>
          </div>
          <div>
            <dt className="font-medium text-foreground">I already use the entrify CLI</dt>
            <dd>
              Use <Code>entrify mcp</Code> as the command instead of npx: it starts faster. Without{' '}
              <Code>ENTRIFY_TOKEN</Code> it uses your <Code>entrify auth login</Code>, which lasts 7 days.
            </dd>
          </div>
        </dl>
      </QA>

      <DocsNext href="/docs/cli" label="CLI reference" />
    </div>
  );
}
