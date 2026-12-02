import { z } from 'zod';

/** Shared with the page's inputs. 214 is npm's limit on a name. */
export const PACKAGE_NAME_MAX = 214;
export const PACKAGE_REASON_MAX = 200;

// ponytail: one loose pattern for npm (optionally @scope/) and PyPI names, not
// each registry's full rules; it only has to keep junk off the list.
const PACKAGE_NAME = /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/i;

export const packageNameSchema = z
  .string()
  .trim()
  .min(1, 'Enter a package name')
  .max(PACKAGE_NAME_MAX, `Package names are at most ${PACKAGE_NAME_MAX} characters`)
  .regex(PACKAGE_NAME, 'Enter an npm or PyPI package name, such as left-pad or @scope/name');

export const addPackageRuleSchema = z.object({
  name: packageNameSchema,
  action: z.enum(['BLOCK', 'ALLOW']),
  // An empty reason is no reason.
  reason: z.string().trim().max(PACKAGE_REASON_MAX, `Keep the reason to ${PACKAGE_REASON_MAX} characters`).nullish().transform((v) => v || null),
});

export type AddPackageRuleDto = z.infer<typeof addPackageRuleSchema>;
