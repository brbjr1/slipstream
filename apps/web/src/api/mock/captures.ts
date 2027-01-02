import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { SlipstreamApi } from "@slipstream/api";
import { type MockContext, notInMock } from "./context.ts";

/** The mock's `captures` group: the web only lists the running ones. */
export const capturesGroup = ({ data }: MockContext) =>
  HttpApiBuilder.group(SlipstreamApi, "captures", (handlers) =>
    handlers
      .handle("list", () => Effect.sync(() => data.captures))
      .handle("get", () => notInMock)
      .handle("log", () => notInMock)
      .handle("stop", () => notInMock),
  );
