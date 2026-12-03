"use client";

// Deployment: the Studio's entry point for the module. The screen itself is in ./deployment/.

import { memo } from "react";
import { DeploymentScreen } from "./deployment/DeploymentScreen";

// Memoized: takes zero props, so unrelated state changes in the always-mounted Studio shell do not re-render it.
export const DeploymentView = memo(function DeploymentView() {
  return <DeploymentScreen />;
});
