// Portions © 2026 T3 Tools Inc., MIT License, from pingdotgg/t3code@452d8f0 packages/provider-acp/src/server/sessionConfig.ts
// ACP session config options (session/new, load and resume responses): the model option and its choices.

/** One select choice of an ACP SessionConfigOption. */
export interface AcpSelectOption { value: string; name: string; description?: string | null }
/** A named group of select choices. */
export interface AcpSelectGroup { group: string; name: string; options: AcpSelectOption[] }
/** An ACP SessionConfigOption as the agent sends it; only the fields read here. */
export type AcpConfigOption =
  | { id: string; name: string; description?: string | null; category?: string | null; type: "select"; currentValue: string; options: Array<AcpSelectOption | AcpSelectGroup> }
  | { id: string; name: string; description?: string | null; category?: string | null; type: "boolean"; currentValue: boolean };
/** The unstable ACP model state (`models` in a session response). */
export interface AcpModelState { currentModelId?: string; availableModels?: Array<{ modelId: string; name?: string; description?: string | null }> }
interface OptionChoice { id: string; label: string; description?: string }

/** Encodes a valid empty ACP choice as a non-empty ID; map back before applying. */
export const ACP_EMPTY_OPTION_VALUE = "_t3/empty";

const MAX_OPTION_CHOICES = 64;
const MAX_TEXT_LENGTH = 256;
const MAX_DESCRIPTION_LENGTH = 1_024;

const boundedText = (value: string | null | undefined, maximumLength: number): string =>
  (value ?? "").trim().slice(0, maximumLength);

const boundedOpaqueValue = (value: string, maximumLength: number): string | undefined =>
  value.length > 0 && value === value.trim() && value.length <= maximumLength ? value : undefined;

const choiceId = (value: string): string | undefined =>
  value === "" ? ACP_EMPTY_OPTION_VALUE : boundedOpaqueValue(value, MAX_TEXT_LENGTH);

export function flattenSelectChoices(options: Array<AcpSelectOption | AcpSelectGroup>): AcpSelectOption[] {
  return options.flatMap((candidate) => ("value" in candidate ? [candidate] : candidate.options));
}

function selectChoices(candidates: Array<{ value: string; name: string; description?: string | null }>): OptionChoice[] {
  const seen = new Set<string>();
  const choices: OptionChoice[] = [];
  for (const candidate of candidates) {
    const id = choiceId(candidate.value);
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    const description = boundedText(candidate.description, MAX_DESCRIPTION_LENGTH);
    choices.push({ id, label: boundedText(candidate.name, MAX_TEXT_LENGTH) || id, ...(description ? { description } : {}) });
    if (choices.length === MAX_OPTION_CHOICES) break;
  }
  return choices;
}

/** The select option that picks the model: category `model`, else the id `model` (Cursor's ACP_MODEL_CONFIG_ID). */
export function modelConfigOption(configOptions: AcpConfigOption[] | null | undefined): Extract<AcpConfigOption, { type: "select" }> | undefined {
  const selects = (configOptions ?? []).filter((o): o is Extract<AcpConfigOption, { type: "select" }> => o?.type === "select");
  return selects.find((o) => o.category === "model") ?? selects.find((o) => o.id === "model");
}

/** A session's selectable models and the current one. */
export interface SessionModels {
  current?: string;
  models: Array<{ id: string; label?: string }>;
}

/** The session's models as `{id, label}`: the model config option's choices, else the unstable `models` list. */
export function sessionModels(response: { configOptions?: AcpConfigOption[] | null; models?: AcpModelState | null } | null | undefined): SessionModels {
  const option = modelConfigOption(response?.configOptions);
  if (option) {
    const models = selectChoices(flattenSelectChoices(option.options)).map((c) => ({ id: c.id, label: c.label }));
    return { ...(option.currentValue ? { current: option.currentValue } : {}), models };
  }
  const state = response?.models;
  const models = (state?.availableModels ?? []).filter((m) => typeof m?.modelId === "string" && m.modelId)
    .map((m) => ({ id: m.modelId, ...(m.name ? { label: m.name } : {}) }));
  return { ...(state?.currentModelId ? { current: state.currentModelId } : {}), models };
}
