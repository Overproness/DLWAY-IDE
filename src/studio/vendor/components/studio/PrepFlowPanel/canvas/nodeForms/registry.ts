import { RelationalFeaturesForm } from "./RelationalFeaturesForm";
import type { ComponentType } from "react";
import { JoinNodeForm } from "./JoinNodeForm";
import { UnionNodeForm } from "./UnionNodeForm";
import { StandardizeNodeForm } from "./StandardizeNodeForm";
import { TypeCastNodeForm } from "./TypeCastNodeForm";
import { EditCellsForm } from "./EditCellsForm";
import { AddRowsForm } from "./AddRowsForm";
import { ImputeStatisticForm } from "./ImputeStatisticForm";
import { ImputeConstantForm } from "./ImputeConstantForm";
import type { NodeFormProps } from "./types";

/** Hand-built forms for the tools whose settings no generic field can express, or that are only choosable while looking at the data (the fill values of an imputation).
 *  PrepFlow's node panel uses all of them; every other transform gets the schema-driven ParamsForm. */
export const BESPOKE_FORMS: Record<string, ComponentType<NodeFormProps>> = {
  join: JoinNodeForm,
  union: UnionNodeForm,
  "standardize-values": StandardizeNodeForm,
  "cast-type": TypeCastNodeForm,
  "impute-statistic": ImputeStatisticForm,
  "impute-constant": ImputeConstantForm,
  "relational-features": RelationalFeaturesForm,
};

/** The ones the Transform window uses. Most read one table (the data going into the step) and nothing from the canvas; Join and Append read two: the
 *  table so far and the second one the window's own picker chose (StepInspector passes both). A bespoke form has no { } button to bind a setting to a
 *  recipe parameter; the second table's picker above the form is its own control either way. */
export const TRANSFORM_WINDOW_FORMS: Record<
  string,
  ComponentType<NodeFormProps>
> = {
  join: JoinNodeForm,
  union: UnionNodeForm,
  "standardize-values": StandardizeNodeForm,
  "cast-type": TypeCastNodeForm,
  "edit-cells": EditCellsForm,
  "add-rows": AddRowsForm,
};

/** Fields drawn by the tailored forms. Any future schema field not listed here is rendered by
 * the shared form below the tailored controls, so extending a transform cannot hide a setting. */
export const BESPOKE_FIELDS: Record<string, readonly string[]> = {
  join: [
    "matchMode",
    "keyPairs",
    "joinType",
    "rangeValue",
    "rangeLow",
    "rangeHigh",
    "rangeLowInclusive",
    "rangeHighInclusive",
    "rangeMultiple",
    "asofLeft",
    "asofRight",
    "asofDirection",
    "asofTolerance",
    "asofAllowExact",
    "spatialPredicate",
    "spatialLat",
    "spatialLon",
    "spatialGeometry",
    "spatialRightLat",
    "spatialRightLon",
    "spatialKm",
    "spatialDistanceColumn",
    "fuzzyMatch",
    "fuzzyMethod",
    "fuzzyThreshold",
    "columnConflictResolution",
    "manualRenames",
  ],
  union: [
    "columnAlignment",
    "schemaMismatchStrategy",
    "mixedTypes",
    "columnMappings",
    "sourceColumnName",
    "sourceLabels",
  ],
  "standardize-values": ["column", "mappings", "unmappedBehavior"],
  "cast-type": ["columns", "rules"],
  "impute-statistic": ["strategy", "columns", "columnStrategies"],
  "impute-constant": ["fillValue", "columns"],
  "relational-features": ["joinKey", "aggregations"],
};
