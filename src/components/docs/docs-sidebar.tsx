'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import { FaHtml5, FaNodeJs, FaReact, FaJava, FaRust } from 'react-icons/fa';
import { SiNextdotjs, SiDjango, SiFastapi, SiFlask, SiVuedotjs, SiSvelte, SiGo, SiWordpress } from 'react-icons/si';

/** `keywords`: what people may type for the page besides its label; the docs search (docs-search.tsx) looks only at these. */
export const NAV_SECTIONS = [
  {
    title: 'Getting Started',
    items: [
      { href: '/docs', label: 'Overview', keywords: 'start begin introduction deploy publish host ways' },
      { href: '/docs/videos', label: 'Video tutorials', keywords: 'watch tutorial walkthrough learn' },
      { href: '/docs/getting-started', label: 'Project Creation', keywords: 'create new add project site website start deploy github gitlab repository repo import connect sign in login account framework live' },
      { href: '/docs/wordpress', label: 'Create a WordPress site', keywords: 'wp blog cms theme themes plugin plugins elementor admin password private install site website app project' },
      { href: '/docs/git-setup', label: 'Git Setup', keywords: 'github gitlab repository repo connect private public branch token gitignore push' },
      { href: '/docs/notifications', label: 'Notifications', keywords: 'slack discord webhook alert alerts notify message deployment down recovered signature secret site website app project' },
      { href: '/docs/analytics', label: 'Visitor analytics', keywords: 'stats statistics visits visitors views traffic sessions tracking events goals privacy cookies script site website app project' },
      { href: '/docs/environment-variables', label: 'Environment variables', keywords: 'env dotenv secret secrets api key keys config configuration settings password database url site website app project' },
      { href: '/docs/custom-domains', label: 'Use your own domain', keywords: 'custom domain dns cname txt record records www https ssl certificate godaddy namecheap address site website app project' },
      { href: '/docs/delete-project', label: 'Delete a project', keywords: 'remove erase get rid deleting deleted undo recover danger zone wordpress posts site website app page hide private slot limit quota' },
      { href: '/docs/troubleshooting', label: 'When something goes wrong', keywords: 'error errors problem fix help broken not working failed fail failure build log logs redeploy rollback roll back status down 404 502 crash site website app project' },
      { href: '/docs/project-hub', label: 'Project Hub', keywords: 'publish portfolio showcase explore share public profile consent course courses badge badges review verified skills site website app project' },
      { href: '/docs/mentors', label: 'For mentors', keywords: 'mentor batch students student invite join code class teacher review progress' },
      { href: '/docs/local-dev', label: 'Local Development', keywords: 'docker dockerfile localhost run computer container port build errors test' },
    ],
  },
  {
    title: 'Deploy with AI & CLI',
    items: [
      { href: '/docs/deploy-html', label: 'Publish an HTML page', keywords: 'upload file files folder zip static update replace drag drop size limit package.json site website app project' },
      { href: '/docs/claude-desktop', label: 'Claude Desktop', keywords: 'ai extension mcpb install anthropic chat token' },
      { href: '/docs/claude-code', label: 'Claude Code', keywords: 'ai plugin terminal anthropic agent' },
      { href: '/docs/mcp', label: 'MCP server', keywords: 'ai model context protocol client cursor tools claude connect' },
      { href: '/docs/cli', label: 'CLI reference', keywords: 'command line commands terminal npm npx install entrify-deploy ci script json login upload' },
      { href: '/docs/api-tokens', label: 'API tokens', keywords: 'token key access revoke expire expires deploy only full security ci' },
      { href: '/docs/faq', label: 'FAQ', keywords: 'questions answers help free price pricing cost paid billing limit limits quota frameworks supported ai' },
    ],
  },
  {
    title: 'Frameworks',
    items: [
      { href: '/docs/frameworks/static',  label: 'Static HTML', keywords: 'css javascript js website page', Icon: () => <FaHtml5   size={12} className="text-orange-500 shrink-0" /> },
      { href: '/docs/frameworks/nodejs',  label: 'Node.js', keywords: 'node express javascript js npm server backend', Icon: () => <FaNodeJs  size={12} className="text-green-600 shrink-0" /> },
      { href: '/docs/frameworks/nextjs',  label: 'Next.js', keywords: 'next react javascript js typescript nextauth', Icon: () => <SiNextdotjs size={12} className="text-foreground shrink-0" /> },
      { href: '/docs/frameworks/react',   label: 'React', keywords: 'vite javascript js frontend spa', Icon: () => <FaReact   size={12} className="text-cyan-400 shrink-0" /> },
      { href: '/docs/frameworks/vue',     label: 'Vue', keywords: 'vite vuejs javascript js frontend', Icon: () => <SiVuedotjs size={12} className="text-emerald-500 shrink-0" /> },
      { href: '/docs/frameworks/svelte',  label: 'Svelte', keywords: 'vite javascript js frontend', Icon: () => <SiSvelte  size={12} className="text-orange-600 shrink-0" /> },
      { href: '/docs/frameworks/django',  label: 'Django', keywords: 'python backend allowed hosts secret key', Icon: () => <SiDjango  size={12} className="text-green-800 dark:text-green-500 shrink-0" /> },
      { href: '/docs/frameworks/fastapi', label: 'FastAPI', keywords: 'python backend api uvicorn', Icon: () => <SiFastapi size={12} className="text-teal-500 shrink-0" /> },
      { href: '/docs/frameworks/flask',   label: 'Flask', keywords: 'python backend gunicorn', Icon: () => <SiFlask   size={12} className="text-foreground shrink-0" /> },
      { href: '/docs/frameworks/go',      label: 'Go', keywords: 'golang backend', Icon: () => <SiGo      size={12} className="text-cyan-500 shrink-0" /> },
      { href: '/docs/frameworks/rust',    label: 'Rust', keywords: 'cargo backend', Icon: () => <FaRust    size={12} className="text-orange-700 shrink-0" /> },
      { href: '/docs/frameworks/java',    label: 'Java / Spring Boot', keywords: 'springboot maven gradle backend', Icon: () => <FaJava   size={12} className="text-red-600 shrink-0" /> },
      { href: '/docs/frameworks/wordpress', label: 'WordPress', keywords: 'wp php git repository theme plugin', Icon: () => <SiWordpress size={12} className="text-sky-700 shrink-0" /> },
    ],
  },
  {
    title: 'Policies',
    items: [{ href: '/acceptable-use', label: 'Acceptable Use', keywords: 'rules policy allowed not allowed abuse report spam phishing banned terms' }],
  },
];

export function DocsSidebar(): React.ReactElement {
  const pathname = usePathname();

  return (
    <nav className="space-y-6 text-sm" aria-label="Documentation navigation">
      {NAV_SECTIONS.map((section) => (
        <div key={section.title}>
          <p className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground mb-1.5 px-2">
            {section.title}
          </p>
          <ul className="space-y-0.5">
            {section.items.map((item) => {
              const isActive = pathname === item.href;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={isActive ? 'page' : undefined}
                    className={cn(
                      'flex items-center gap-2 px-2 py-1.5 rounded-md transition-colors',
                      isActive
                        ? 'bg-primary/10 text-primary font-medium'
                        : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
                    )}
                  >
                    {'Icon' in item && <item.Icon />}
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function DocsMobileNav(): React.ReactElement {
  const pathname = usePathname();

  // Keyed by path so the menu closes after a link is chosen; the docs layout stays mounted across pages.
  return (
    <details key={pathname} className="lg:hidden mb-8 rounded-md border">
      <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Docs menu</summary>
      <div className="px-1 pb-3 pt-1">
        <DocsSidebar />
      </div>
    </details>
  );
}
