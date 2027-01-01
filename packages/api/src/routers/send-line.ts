/**
 * Send a line — a PERSON types a line into the conversation of a goal, a
 * record, a document or a session: `preview` (a read, writes nothing, mints no
 * room), then `send` on their click. A thin door over `services/send-line`,
 * where every rule lives.
 */
import { z } from "zod";
import { router, podProcedure } from "../trpc.js";
import {
  SEND_LINE_KINDS,
  previewSendLine,
  sendLineWords,
  type SendLinePreview,
  type SendLineSent,
} from "../services/send-line/send-line.js";

const targetSchema = z.object({
  kind: z.enum(SEND_LINE_KINDS),
  id: z.string().uuid(),
});

/** The framed view asking, as pod admin's frame host stamps it (`capture.submit`). */
const viewContextSchema = z
  .object({
    viewId: z.string().uuid().optional(),
    typeKey: z.string().max(200).optional(),
  })
  .optional();

export const sendLineRouter = router({
  preview: podProcedure
    .input(z.object({ target: targetSchema, viewContext: viewContextSchema }))
    .query(async ({ ctx, input }): Promise<SendLinePreview> =>
      previewSendLine({
        ctx,
        target: input.target,
        viewContext: input.viewContext,
      })
    ),
  send: podProcedure
    .input(
      z.object({
        target: targetSchema,
        text: z.string().trim().min(1).max(50_000),
        clientRequestId: z.string().uuid(),
        /** The open question's id, or null for "send beside it". */
        answering: z.string().uuid().nullable(),
        viewContext: viewContextSchema,
      })
    )
    .mutation(async ({ ctx, input }): Promise<SendLineSent> =>
      sendLineWords({
        ctx,
        target: input.target,
        text: input.text,
        clientRequestId: input.clientRequestId,
        answering: input.answering,
        viewContext: input.viewContext,
      })
    ),
});
