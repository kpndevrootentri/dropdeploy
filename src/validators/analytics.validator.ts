import { z } from 'zod';

/** The only analytics ranges offered, in days; anything else is rejected rather than run as an unbounded scan. */
export const analyticsDaysSchema = z.enum(['1', '7', '30', '90', '180', '365']).default('7').transform(Number);
