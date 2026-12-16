import { Rpc } from "@opencode/plugin/rpc";

const str = { type: "string" } as const;
const num = { type: "number" } as const;
const windows = { type: "array", items: { type: "object", properties: { window: str, used: num, resetAt: num }, required: ["window", "used", "resetAt"] } } as const;
export const trouter = Rpc.define({
  id: "trouter",
  methods: {
    last: {
      input: { type: "object", properties: { sessionID: str }, required: ["sessionID"] },
      output: { type: "object", properties: { model: str, account: str, windows, ttl: num, at: num } },
    },
    quota: {
      input: { type: "object", additionalProperties: false },
      output: { type: "object", properties: { accounts: { type: "array" }, google: { type: "object" }, available: { type: "boolean" } } },
    },
  },
  events: {},
});
