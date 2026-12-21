/**
 * @jest-environment jsdom
 */
import { existsSync } from 'fs';
import { join } from 'path';
import { render, screen } from '@testing-library/react';
import DocsOverviewPage from '@/app/docs/page';
import McpPage from '@/app/docs/mcp/page';

/** Every /docs link on the page, so a renamed or missing page fails here instead of 404ing. */
function docsLinks(container: HTMLElement): string[] {
  return [...container.querySelectorAll('a[href^="/docs"]')].map((a) => a.getAttribute('href')!.split('#')[0]);
}

const pageExists = (href: string) => existsSync(join(process.cwd(), 'src/app', href, 'page.tsx'));

describe('docs overview', () => {
  it('links the four ways to deploy and the CLI and MCP guides to pages that exist', () => {
    const { container } = render(<DocsOverviewPage />);

    const links = docsLinks(container);
    for (const href of ['/docs/getting-started', '/docs/deploy-html', '/docs/cli', '/docs/mcp', '/docs/claude-desktop', '/docs/claude-code', '/docs/wordpress']) {
      expect(links).toContain(href);
    }
    expect(links.filter((href) => !pageExists(href))).toEqual([]);
    screen.getByText(/claude mcp add entrify -e ENTRIFY_TOKEN=ent_your_token -- npx -y entrify-deploy mcp/);
    screen.getByText(/npm install -g entrify-deploy/);
  });
});

describe('MCP server docs', () => {
  it('gives the Claude Code command and links only to pages that exist', () => {
    const { container } = render(<McpPage />);

    expect(screen.getAllByText('claude mcp add entrify -e ENTRIFY_TOKEN=ent_your_token -- npx -y entrify-deploy mcp').length).toBeGreaterThan(0);
    // The shared setup keeps a reference in .mcp.json, never the token itself.
    screen.getByText(/-s project entrify -e 'ENTRIFY_TOKEN=\$\{ENTRIFY_TOKEN\}'/);
    expect(docsLinks(container).filter((href) => !pageExists(href))).toEqual([]);
  });
});
