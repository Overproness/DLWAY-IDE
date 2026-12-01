import type { IAgentRepository } from '../../domain/agent/IAgentRepository';
import { agentRepository } from '../../infrastructure/agent/LegacyAgentEngine';

/** Use-case: tell the backend whether tools may run without asking. */
export async function setYoloMode(enabled: boolean, repo: IAgentRepository = agentRepository): Promise<void> {
    await repo.setYoloMode(enabled);
}
