import type { IncomingMessage } from "node:http";
import { createAiProviders } from "../../src/server/features/ai/providers.js";
import { serve } from "./publisher.js";

export async function liveProviderEndpoint(
  responseFor: (
    body: Record<string, unknown>,
    request: IncomingMessage,
  ) => Record<string, unknown> | Promise<Record<string, unknown>>,
): Promise<{ baseUrl: string; requests: Array<Record<string, unknown>> }> {
  const requests: Array<Record<string, unknown>> = [];
  const baseUrl = await serve((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", async () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      requests.push(body);
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify(await responseFor(body, request)));
    });
  });
  return { baseUrl, requests };
}

export async function liveOpenAiProvider(onRequest?: () => Promise<void>): Promise<{
  providers: ReturnType<typeof createAiProviders>;
  requests: Array<Record<string, unknown>>;
}> {
  const { baseUrl, requests } = await liveProviderEndpoint(async (body) => {
    await onRequest?.();
    if (Array.isArray(body.tools)) {
      const text = "The product was released in July 2026.";
      return {
        status: "completed",
        output: [
          { type: "web_search_call", status: "completed" },
          {
            type: "message",
            role: "assistant",
            content: [
              {
                type: "output_text",
                text: `\n\n${text} `,
                annotations: [
                  {
                    type: "url_citation",
                    start_index: 2,
                    end_index: 2 + text.length,
                    url: "https://search.example.test/release",
                    title: "Release announcement",
                  },
                ],
              },
            ],
          },
        ],
        usage: { input_tokens: 40, output_tokens: 10 },
      };
    }
    const input = String(body.input);
    const language = input.includes("Target language: French") ? "Français" : "Polski";
    const ids = [...input.matchAll(/data-translation-id="(\d+)"/gu)].map((match) => match[1]);
    const text = ids.length
      ? JSON.stringify(Object.fromEntries(ids.map((id) => [id, `${language} fragment ${id}`])))
      : "The new issue is available.";
    return {
      status: "completed",
      output: [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text }],
        },
      ],
      usage: { input_tokens: 24, output_tokens: 8 },
    };
  });
  return { providers: createAiProviders({ openai: baseUrl }), requests };
}
