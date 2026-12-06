import { z } from "zod";
import type { AttachmentInfo, RecordRow } from "./api-types";
import type { LinkLabels } from "./fields";

/**
 * Interfaces: a simple page a creator designs over one table — a list (or cards) of its records, a form for the
 * chosen fields, and which of those people may edit. Published interfaces are what clients see in the portal:
 * they only ever receive the fields the interface lists.
 */
export const INTERFACE_LAYOUTS = ["list", "cards"] as const;
export type InterfaceLayout = (typeof INTERFACE_LAYOUTS)[number];

export const interfaceConfigSchema = z.object({
  tableId: z.string().nullable().default(null),
  /** Show only the records of this view (its filters and sort). */
  viewId: z.string().nullable().default(null),
  layout: z.enum(INTERFACE_LAYOUTS).default("list"),
  /** The heading of each record; the table's primary field when empty. */
  titleFieldId: z.string().nullable().default(null),
  /** Fields shown under the heading in the list / on the card. */
  cardFieldIds: z.array(z.string()).max(8).default([]),
  /** Fields in the record form, in order, and whether people can change each. */
  fields: z.array(z.object({ fieldId: z.string(), editable: z.boolean().default(false) })).max(60).default([]),
  allowCreate: z.boolean().default(false),
  description: z.string().max(500).default(""),
});
export type InterfaceConfig = z.infer<typeof interfaceConfigSchema>;

export interface InterfacePage {
  id: string;
  baseId: string;
  name: string;
  published: boolean;
  position: number;
  config: InterfaceConfig;
  updatedAt: string;
}

export interface InterfaceData {
  fields: { id: string; name: string; type: string; options: Record<string, unknown> }[];
  /** Fields the viewer may change (empty when they can only look). */
  editableFieldIds: string[];
  canCreate: boolean;
  records: RecordRow[];
  labels: LinkLabels;
  files: Record<string, AttachmentInfo>;
}
