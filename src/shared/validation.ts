import { z } from 'zod';

export const uuid = z.string().uuid();
export const coordinates = z.object({
  lat: z.number().finite().min(-85.05112878).max(85.05112878),
  lng: z.number().finite().min(-180).max(180)
});
export type Coordinates = z.infer<typeof coordinates>;
