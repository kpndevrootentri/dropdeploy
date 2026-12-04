import { getConfig } from './config';

/** True in local development, where deployed sites are reached through localhost (server-side). */
export function isLocalDev(): boolean {
  const { NEXT_PUBLIC_APP_URL, NODE_ENV } = getConfig();
  return NODE_ENV !== 'production' && !!NEXT_PUBLIC_APP_URL?.includes('localhost');
}

/** Returns the public URL for a deployed project slug (server-side). */
export function getDeployedProjectUrl(slug: string): string {
  const { BASE_DOMAIN, NEXT_PUBLIC_APP_URL } = getConfig();
  return isLocalDev()
    ? `${NEXT_PUBLIC_APP_URL}/api/proxy/${slug}`
    : `${slug}.${BASE_DOMAIN}`;
}
