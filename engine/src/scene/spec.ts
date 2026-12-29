import { House } from "@opentown/contracts";
import { z } from "zod";

export const SceneSpec = z.object({
  name: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  houses: z
    .array(
      z.object({
        id: z.string().min(1),
        /** A House file, relative to the scene's folder. */
        file: z.string().min(1),
        box: z.object({
          width_m: z.number().positive(),
          depth_m: z.number().positive(),
          height_m: z.number().positive(),
        }),
        at: z.tuple([z.number(), z.number()]).default([0, 0]),
        yaw_deg: z.number().default(0),
      }),
    )
    .min(1),
});
export type SceneSpec = z.infer<typeof SceneSpec>;
export { House };
