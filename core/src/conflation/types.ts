// The shapes conflation reads and writes. Everything here is plain data: no clocks, no randomness,
// no network, so the same input always gives the same output.
import type { Method } from "@opentown/contracts";
import type { Pt } from "./geom";

export type FeatureKind = "building" | "tree" | "furniture" | "linear";
export type IdStability = "stable" | "session" | "none";
export type LineageKind = "split_into" | "merged_into" | "replaced_by" | "part_of";

/** Geometry in metres on the town's working projection; snapped to centimetres before use. */
export type Geom =
  | { type: "point"; x: number; y: number }
  | { type: "polygon"; ring: Pt[] }
  | { type: "line"; pts: Pt[] };

export interface IncomingAttr {
  value: unknown;
  method: Method;
  precedence: number;
  as_of: string | null;
}

export interface Incoming {
  source_namespace: string;
  pack_version: string;
  external_id: string;
  /** Whether this pack's ids survive between runs. `none` (e.g. a renumbered OBJECTID) skips alias matching. */
  id_stability: IdStability;
  kind: FeatureKind;
  /** The class of a street-furniture or linear feature (bench, hydrant, fence, ...). */
  class?: string;
  geom: Geom;
  /** The declared accuracy of the position, in metres. */
  accuracy_m?: number;
  /** The day this record was true, when its source says; null when it does not (never the day it was loaded). */
  as_of: string | null;
  precedence: number;
  /** Who is credited for what this feature adds; defaults to the source namespace. */
  contributor?: string;
  attrs?: Record<string, IncomingAttr>;
  built_year?: number;
  permit_date?: string;
  road_id?: string;
  curb_side?: string;
  /** Distance along the road, in metres. */
  s_m?: number;
  /** Height or trunk diameter, for ranking tree matches. */
  size?: number;
  in_row?: boolean;
  /** `census` packs own existence inside the right-of-way; `refiner` packs (LiDAR, photos) only refine it. */
  tree_authority?: "census" | "refiner";
  /** An explicit community add_tree claim. */
  explicit_add?: boolean;
  coverage_area?: string;
}

export interface ExistingClaim {
  id: string;
  key: string;
  value: unknown;
  method: Method;
  precedence: number;
  as_of: string | null;
  /** Who the claim is credited to. */
  credit: string;
  pinned?: boolean;
}

/** One incarnation of a thing already in the town. */
export interface ExistingEntity {
  id: string;
  kind: FeatureKind;
  class?: string;
  geom: Geom;
  accuracy_m?: number;
  /** The day the footprint or position this entity stands on was true; null when unknown. */
  as_of: string | null;
  /** The method of the claim that draws it: the first term of the one order. */
  method?: Method;
  born_seq?: number;
  /** The day it stopped standing; null while it stands. */
  valid_to: string | null;
  /** The (namespace, pack version) that created it, for cannot-link. */
  origin?: { source_namespace: string; pack_version: string } | null;
  precedence?: number;
  road_id?: string;
  curb_side?: string;
  s_m?: number;
  size?: number;
  in_row?: boolean;
  coverage_area?: string;
  /** Hidden under another entity of the same spot: reached by its own source's alias, never by a spatial match. */
  suppressed?: boolean;
  claims?: ExistingClaim[];
}

export interface Alias {
  source_namespace: string;
  external_id: string;
  entity_id: string;
  pack_version?: string;
  detached?: boolean;
  /** Detached by a person (`opentown detach`): the record is never matched to this thing again. */
  detached_by_hand?: boolean;
}

export interface Lineage {
  from: string;
  to: string;
  kind: LineageKind;
}

export interface ConflateOptions {
  /** The pack that owns each linear class for a coverage area, keyed `class|area`. */
  linear_authority?: Record<string, string>;
  /** A pack quarantines when this many matched features tried and failed to outrank existing claims... */
  quarantine_min?: number;
  /** ...and they are at least this share of the pack's matched features. */
  quarantine_ratio?: number;
  /** The highest `born_seq` in use; new incarnations count up from it. */
  born_seq_floor?: number;
  /**
   * By kind, how much better the best thing must fit than the next one for a record to be matched to it:
   * overlap share for a building, metres of weighted distance for a tree or a street thing.
   */
  ambiguity_margin?: Partial<Record<FeatureKind, number>>;
}

export type MatchStage = "alias" | "rematch" | "exclusion" | "bipartite" | "hungarian";

export interface Match {
  source_namespace: string;
  external_id: string;
  entity_id: string;
  stage: MatchStage;
}

export interface Minted {
  entity_id: string;
  source_namespace: string;
  external_id: string;
  kind: FeatureKind;
  geom_hash: string;
  born_seq: number;
  /** The day it began to stand, or null when its source gives no date. */
  valid_from: string | null;
}

export interface Dropped {
  source_namespace: string;
  external_id: string;
  reason: "duplicate_key" | "row_no_mint" | "not_authoritative" | "ambiguous";
}

/** A record that fits two or more things nearly as well: listed, never matched and never added. */
export interface Ambiguous {
  source_namespace: string;
  external_id: string;
  /** The things it fits within the margin of the best one, best first. */
  candidates: string[];
}

export interface FieldDrop {
  entity_id: string;
  key: string;
  source_namespace: string;
  external_id: string;
  reason: "identical" | "lower_rank" | "equal_rank_conflict" | "pinned";
}

export interface Attribution {
  entity_id: string;
  key: string;
  value: unknown;
  method: Method | null;
  precedence: number;
  as_of: string | null;
  source_namespace: string;
  pack_version: string;
  external_id: string;
  contributor: string;
  kind: "net_new" | "refinement";
}

export interface PartGroup {
  whole: string;
  parts: string[];
  /** The members whose geometry draws the massing: the whole, or all of its parts. */
  massing: string[];
  /** The other members: attributes only, no shell of their own. */
  attributes_only: string[];
}

export interface PackMetrics {
  source_namespace: string;
  pack_version: string;
  duplicate_count: number;
  refinement_count: number;
  net_new_count: number;
  trample_attempt_count: number;
  dropped_count: number;
  cannot_link_count: number;
  quarantined: boolean;
}

export interface ConflationResult {
  matches: Match[];
  minted: Minted[];
  closed: { entity_id: string; valid_to: string }[];
  lineage: Lineage[];
  alias_upserts: {
    source_namespace: string;
    external_id: string;
    entity_id: string;
    pack_version: string;
    id_stability: IdStability;
  }[];
  alias_detaches: { source_namespace: string; external_id: string; entity_id: string; reason: string }[];
  dropped: Dropped[];
  /** Records that fit two things nearly as well; none of them was matched or added. */
  ambiguous: Ambiguous[];
  field_drops: FieldDrop[];
  suppressed_overlap: { entity_id: string; by: string }[];
  part_groups: PartGroup[];
  cannot_link: { source_namespace: string; external_id: string; blocked_entity: string }[];
  attribution: Attribution[];
  metrics: PackMetrics[];
}

export type { Pt };
