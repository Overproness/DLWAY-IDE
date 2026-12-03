// lib/plans.ts
export type PlanType = "free" | "pro" | "max";

export interface IPlan {
  type: PlanType;
  apiCallsLimit: number;
  storageGb: number;
  modelsLimit: number;
}

export const PLANS: Record<PlanType, IPlan> = {
  free: { type: "free", apiCallsLimit: 1000,   storageGb: 1,   modelsLimit: 3   },
  pro:  { type: "pro",  apiCallsLimit: 10000,  storageGb: 10,  modelsLimit: 50  },
  max:  { type: "max",  apiCallsLimit: 100000, storageGb: 100, modelsLimit: 500 },
};