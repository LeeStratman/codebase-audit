import type { ArchitectureFacts, ContainerFact } from '../../model/index.ts';
import { exactString } from '../folded.ts';
import type { CallSiteFact } from '../types.ts';
import { ADMIN_PAGES, CAPABILITY_CHECKS } from './patterns.ts';
import { serverFor } from './scripts.ts';

/** The lowest default WordPress role that has each core capability */
const ROLE_OF_CAPABILITY: Readonly<Record<string, string>> = {
  manage_options: 'Administrator', activate_plugins: 'Administrator', install_plugins: 'Administrator', edit_plugins: 'Administrator',
  edit_theme_options: 'Administrator', switch_themes: 'Administrator', list_users: 'Administrator', edit_users: 'Administrator',
  create_users: 'Administrator', delete_users: 'Administrator', promote_users: 'Administrator', manage_network: 'Administrator',
  update_core: 'Administrator', export: 'Administrator', import: 'Administrator',
  edit_others_posts: 'Editor', edit_pages: 'Editor', publish_pages: 'Editor', edit_others_pages: 'Editor', manage_categories: 'Editor',
  moderate_comments: 'Editor', manage_links: 'Editor', unfiltered_html: 'Editor', delete_others_posts: 'Editor',
  publish_posts: 'Author', upload_files: 'Author', edit_published_posts: 'Author', delete_published_posts: 'Author',
  edit_posts: 'Contributor', delete_posts: 'Contributor',
  read: 'Subscriber',
};

const LOGGED_IN = 'Logged-in user';

/**
 * Who uses what: roles from capability checks and admin pages (on the server container where they are made),
 * people writing in the block editor, and site visitors (front-end scripts, public REST routes, or a theme)
 */
export function actors(
  calls: readonly CallSiteFact[], servers: readonly ContainerFact[], browsers: readonly ContainerFact[],
  publicRoutes: ArchitectureFacts['endpoints'],
): ArchitectureFacts['actors'] {
  const found: ArchitectureFacts['actors'] = [];
  for (const call of calls) {
    const page = ADMIN_PAGES.find((candidate) => candidate.pattern === call.pattern);
    const capability = exactString(page ? call.args[page.capability] : CAPABILITY_CHECKS.includes(call.pattern) ? call.args[call.pattern.args[0]!] : undefined);
    const server = serverFor(call.location.path, servers);
    if (capability === undefined || !server) continue;
    const reason = page ? `admin page '${exactString(call.args['0']) ?? '…'}' needs '${capability}'` : `checks '${capability}'`;
    found.push({ name: ROLE_OF_CAPABILITY[capability] ?? LOGGED_IN, containerKey: server.key, reason, location: call.location });
  }
  for (const browser of browsers) {
    const evidence = browser.evidence[0];
    if (!evidence) continue;
    if (browser.type === 'browser-editor') found.push({ name: 'Content author', containerKey: browser.key, reason: 'writes content in the block editor', location: evidence.location });
    if (browser.type === 'browser-frontend') found.push({ name: 'Site visitor', containerKey: browser.key, reason: 'loads front-end scripts', location: evidence.location });
  }
  for (const route of publicRoutes) {
    const server = serverFor(route.registeredAt.path, servers);
    if (route.public && server) found.push({ name: 'Site visitor', containerKey: server.key, reason: `can call public route /${route.route}`, location: route.registeredAt });
  }
  for (const theme of servers.filter((server) => server.technology.endsWith('theme'))) {
    found.push({ name: 'Site visitor', containerKey: theme.key, reason: "views the theme's pages", location: theme.evidence[0]!.location });
  }
  return found;
}
