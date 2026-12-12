import { z } from "zod";
import { BadRequest } from "@mindcore/core";

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) throw new BadRequest(z.prettifyError(result.error));
  return result.data;
}

export const IdParam = z.object({ id: z.uuid() });
