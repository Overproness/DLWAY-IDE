"use client";

// Fine-Tune — the Studio's entry point for the module. The screen itself is in ./finetune/.

import { memo } from "react";
import type { DataRegistry } from "@/lib/dataHub/types";
import { FineTuneScreen } from "./finetune/FineTuneScreen";

interface FineTuneViewProps {
  dataRegistry: DataRegistry;
}

export const FineTuneView = memo(function FineTuneView({ dataRegistry }: FineTuneViewProps) {
  return <FineTuneScreen dataRegistry={dataRegistry} />;
});
