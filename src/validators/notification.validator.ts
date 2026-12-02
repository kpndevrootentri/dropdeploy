import { z } from 'zod';
import { parseHookUrl } from '@/lib/outbound-webhook';
import { DEFAULT_NOTIFICATION_EVENTS, NOTIFICATION_EVENTS } from '@/lib/notification-events';

export { DEFAULT_NOTIFICATION_EVENTS, NOTIFICATION_EVENTS, type NotificationEvent } from '@/lib/notification-events';

export const createNotificationHookSchema = z.object({
  url: z
    .string()
    .trim()
    .max(2048, 'The URL is too long')
    .superRefine((value, ctx) => {
      try {
        parseHookUrl(value);
      } catch (err) {
        ctx.addIssue({ code: 'custom', message: (err as Error).message });
      }
    }),
  events: z.array(z.enum(NOTIFICATION_EVENTS)).min(1, 'Pick at least one event').default(DEFAULT_NOTIFICATION_EVENTS),
});

export type CreateNotificationHookDto = z.infer<typeof createNotificationHookSchema>;
