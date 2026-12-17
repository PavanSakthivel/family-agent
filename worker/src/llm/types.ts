export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface Provider {
  name: string;
  /** Returns the reply text. Throws ProviderError (or anything) on failure. */
  complete(messages: ChatMessage[], signal: AbortSignal): Promise<string>;
}

export class ProviderError extends Error {
  constructor(
    public provider: string,
    public status: number | null,
    message: string,
  ) {
    super(message);
  }
}
