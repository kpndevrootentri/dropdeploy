/** Events a hook can subscribe to. No server imports, so client components can use it. */
export const NOTIFICATION_EVENTS = ['deployment.succeeded', 'deployment.failed', 'site.down', 'site.recovered'] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];
/** What a hook added without a choice gets: the site events are opt-in. */
export const DEFAULT_NOTIFICATION_EVENTS: NotificationEvent[] = ['deployment.succeeded', 'deployment.failed'];
