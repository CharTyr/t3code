import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const UnknownJson = Schema.fromJsonString(Schema.Unknown);
const encodeUnknownJson = Schema.encodeSync(UnknownJson);
const decodeUnknownJson = Schema.decodeUnknownOption(UnknownJson);

export function stringifyJsonSafe(value: unknown): string {
  return encodeUnknownJson(value);
}

export function parseJsonSafe(raw: string): unknown {
  return Option.getOrUndefined(decodeUnknownJson(raw));
}
