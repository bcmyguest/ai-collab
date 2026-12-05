/**
 * The product's names on the wire, and their aliases from the old name ai-collab (docs/rename.md). Writers use the
 * temmo form; readers take both. No imports, so the browser bundle (web/lib through lib/agui.ts) can load it;
 * lib/names.ts re-exports it.
 */

/** The AG-UI metadata key for our fields; events recorded before the rename carry aiCollab. */
export const META_KEY = "temmo";
export const LEGACY_META_KEY = "aiCollab";

/** Our fields in an AG-UI metadata object: metadata.temmo, else the old metadata.aiCollab. */
// oxlint-disable-next-line typescript/no-explicit-any -- AG-UI metadata is untyped JSON
export function ourMetadata(metadata: any): any {
  return metadata?.[META_KEY] ?? metadata?.[LEGACY_META_KEY];
}
