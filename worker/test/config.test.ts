import { describe, expect, it } from "vitest";
import wranglerText from "../wrangler.jsonc?raw";

// Strips // and /* */ comments so the JSONC config can be parsed as JSON.
function parseJsonc(text: string): any {
  const noComments = text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str) => str ?? "");
  return JSON.parse(noComments.replace(/,(\s*[}\]])/g, "$1"));
}

describe("wrangler.jsonc", () => {
  const config = parseJsonc(wranglerText);

  it("caps each person at 50 chats a day, to stay inside the free LLM quotas", () => {
    expect(config.vars.DAILY_LIMIT).toBe("50");
  });

  it("keeps the test app on its own database, with the same settings as the live app", () => {
    const test = config.env.test;
    expect(test.name).toBe("family-agent-test");
    expect(test.name).not.toBe(config.name);
    expect(test.d1_databases[0].database_id).not.toBe(config.d1_databases[0].database_id);
    expect(test.d1_databases[0].binding).toBe("DB");
    expect(test.vars).toEqual(config.vars);
    expect(test.triggers).toEqual(config.triggers);
    expect(config.triggers.crons).toEqual(["* * * * *"]);
    expect(test.ai).toEqual(config.ai);
  });

  it("serves the app from the Worker's own address, so no other website may call the API", () => {
    expect(config.assets.directory).toBe("../web");
    expect(config.env.test.assets).toBeUndefined(); // inherited
    expect(config.vars.ALLOWED_ORIGIN).toBe("");
  });

  it("binds Workers AI and sets its model, so the 4th fallback is always available", () => {
    expect(config.ai?.binding).toBe("AI");
    expect(config.vars.WORKERS_AI_MODEL).toBeTruthy();
  });
});
